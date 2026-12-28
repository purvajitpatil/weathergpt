/**
 * WeatherGPT — runs due monitoring tasks.
 *
 * The queue is the agent_tasks table. Several workers may run at once: each takes tasks with a lease, and a
 * task whose worker died is taken again when the lease ends. A notice is written before it is delivered, under a key
 * that names the event, so a repeated run cannot tell the same thing twice.
 */
import type { WeatherGPTEngine } from "../engine";
import type { AlertService } from "../services/alertsService";
import { inQuietHours, type NotificationService } from "../services/notifications";
import type { CacheService } from "../cache";
import { logger } from "../logger";
import { metricsCollector } from "../metrics";
import { asLocation, describeSpec, evaluate, news, nextState, type CheckInput } from "./monitoring";
import type { AgentStore, Task, TaskStatus } from "./taskStore";

const LEASE_MS = 3 * 60_000;
const BATCH = 10;
/** About two days of failures in a row. */
const GIVE_UP = 48;

export class MonitoringWorker {
  private running: Promise<{ checked: number; told: number; failed: number }> | null = null;
  lastRunAt?: string;

  constructor(private d: { cache?: CacheService; engine: WeatherGPTEngine; alerts: AlertService; store: AgentStore; notifications: NotificationService }) {}

  /** One pass over everything that is due. Calls that overlap share the same pass. */
  runDue(now?: number, budgetMs = 45_000): Promise<{ checked: number; told: number; failed: number }> {
    return (this.running ??= this.pass(now, budgetMs).finally(() => { this.running = null; }));
  }

  private async pass(fixed: number | undefined, budgetMs: number) {
    const total = { checked: 0, told: 0, failed: 0 };
    const until = Date.now() + budgetMs;
    await this.deliverPending(fixed);
    while (Date.now() < until) {
      const tasks = await this.d.store.claimDue(BATCH, LEASE_MS, fixed ?? Date.now());
      if (tasks.length === 0) break;
      for (const r of await Promise.all(tasks.map((t) => this.check(t, fixed ?? Date.now())))) {
        total.checked += 1;
        if (r === "told") total.told += 1;
        if (r === "failed") total.failed += 1;
      }
    }
    this.lastRunAt = new Date().toISOString();
    // Kept outside the process, so that a server that just woke up can say when the last pass was.
    await this.d.cache?.set("monitoring:last-pass", this.lastRunAt, 7 * 86_400);
    if (total.checked > 0) logger.info("Monitoring pass", total);
    return total;
  }

  async check(task: Task, now: number): Promise<"told" | "quiet" | "failed"> {
    const { store } = this.d;
    const at = new Date(now).toISOString();
    const execution = await store.startExecution({ sessionId: task.sessionId, taskId: task.id, agent: "monitoring", trigger: "schedule", request: describeSpec(task.spec), detail: { plan: ["fetch", "evaluate", "compare", "notify"] } });
    if (Date.parse(task.expiresAt) <= now) {
      const status: TaskStatus = task.spec.window.type === "between" ? "completed" : "expired";
      await store.finishRun(task, { status, nextRunAt: task.nextRunAt, failures: 0, state: task.state, lastRunAt: at });
      await store.updateExecution(execution.id, { status: "completed", detail: { response: status === "completed" ? "The time you asked about has passed. Monitoring has ended." : "Monitoring reached its end date." } });
      return "quiet";
    }
    const tools: NonNullable<import("./taskStore").ExecutionDetail["tools"]> = [];
    try {
      const { input, sources } = await this.fetch(task, tools);
      const result = evaluate(task.spec, input, now);
      if (result.unknown.length === task.spec.conditions.length) throw new Error(result.unknown.map((u) => u.reason).join(". "));
      const found = news(task.spec, task.state, result, now);
      const fresh = found ? await store.recordEvent(task, found) : false;
      metricsCollector.incr("monitoring_checks");
      if (!(await store.finishRun(task, {
        status: "active", failures: 0, lastRunAt: at, state: nextState(task.state, result, found, sources.map((s) => s.label), now),
        nextRunAt: new Date(Math.min(now + task.spec.intervalMinutes * 60_000, Date.parse(task.expiresAt))).toISOString(),
      }))) logger.warn("A monitoring lease ended before the check did", { task: task.id });
      if (found && fresh) await this.deliver(task.sessionId, task.id, found, now);
      const seen = result.seen.map((s) => `${s.metric} ${s.value}`).join(", ");
      await store.updateExecution(execution.id, { status: "completed", detail: { tools, evidence: sources, response: found && fresh ? `${found.title}. ${found.body}` : `Nothing new. ${seen ? `Highest or lowest value seen: ${seen}.` : ""}`.trim(), errors: result.unknown.map((u) => ({ code: "data_unavailable", message: u.reason })) } });
      return found && fresh ? "told" : "quiet";
    } catch (err) {
      const failures = task.failures + 1;
      const message = (err as Error).message.slice(0, 300);
      const wait = Math.min(task.spec.intervalMinutes, 5 * 2 ** Math.min(failures - 1, 6));
      metricsCollector.incr("monitoring_failures");
      await store.finishRun(task, { status: failures >= GIVE_UP ? "failed" : "active", failures, lastRunAt: at, nextRunAt: new Date(now + wait * 60_000).toISOString(), state: { ...task.state, lastError: message } });
      await store.updateExecution(execution.id, { status: "failed", detail: { tools, errors: [{ code: "check_failed", message }] } });
      logger.warn("Monitoring check failed", { task: task.id, failures, error: message });
      return "failed";
    }
  }

  private async fetch(task: Task, tools: { name: string; args: unknown; status: string; message?: string; durationMs: number; at: string }[]) {
    const loc = asLocation(task.spec.place);
    const metrics = new Set(task.spec.conditions.map((c) => c.metric));
    const sources: { kind: string; label: string; url?: string; retrievedAt?: string }[] = [];
    const input: CheckInput = {};
    const step = async (name: string, load: () => Promise<void>) => {
      const t = Date.now();
      const entry = { name, args: { place: loc.name }, durationMs: 0, at: new Date(t).toISOString() };
      try {
        await load();
        tools.push({ ...entry, status: "ok", durationMs: Date.now() - t });
      } catch (err) {
        tools.push({ ...entry, status: "unavailable", message: (err as Error).message.slice(0, 200), durationMs: Date.now() - t });
      }
    };
    const cite = (kind: string, p: { sourceLabel: string; sourceUrl?: string; retrievedAt: string }) => sources.push({ kind, label: p.sourceLabel, url: p.sourceUrl, retrievedAt: p.retrievedAt });
    await Promise.all([
      [...metrics].some((m) => m !== "us_aqi" && m !== "official_warning") && step("get_hourly_forecast", async () => { input.forecast = await this.d.engine.fetcher.getForecast(loc); cite("forecast", input.forecast.provenance); }),
      metrics.has("us_aqi") && step("get_air_quality", async () => { input.aqi = await this.d.engine.fetcher.getAqi(loc); cite("forecast", input.aqi.provenance); }),
      metrics.has("official_warning") && step("get_weather_warnings", async () => {
        const alerts = await this.d.alerts.getActiveForLocation(loc);
        const info = this.d.alerts.getWarningsInfo(loc);
        // An empty list counts only when the authorities' feeds were really read and cover this place.
        if (alerts.length > 0 || (info.status === "checked" && info.coversLocation !== false)) input.alerts = alerts;
        else throw new Error(info.message);
        for (const a of alerts) cite("official_warning", { sourceLabel: a.authority ?? a.source, sourceUrl: a.originalUrl, retrievedAt: a.provenance.retrievedAt });
      }),
    ]);
    return { input, sources };
  }

  private async deliver(sessionId: string, taskId: string, f: { key: string; title: string; body: string; urgent?: boolean }, now: number): Promise<void> {
    try {
      // During quiet hours the notice stays undelivered and goes out with the first pass afterwards.
      if (!f.urgent && inQuietHours(await this.d.notifications.settings(sessionId), now)) return;
      await this.d.notifications.deliver(sessionId, { title: f.title, body: f.body, type: "monitoring", url: "/#/agents", read: false, ruleId: taskId }, f.urgent);
      await this.d.store.markDelivered(taskId, f.key);
    } catch (err) {
      logger.warn("A monitoring notice waits for the next pass", { task: taskId, error: (err as Error).message });
    }
  }

  private async deliverPending(now = Date.now()): Promise<void> {
    for (const e of await this.d.store.undelivered()) await this.deliver(e.sessionId, e.taskId, { ...e, urgent: false }, now);
  }
}
