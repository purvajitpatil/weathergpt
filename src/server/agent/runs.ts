/**
 * WeatherGPT — one question to the AI agents, from the first word to the stored answer.
 *
 * Node keeps what must be trusted: who is asking, which tools may run, what they returned, what is stored, and
 * whether a sentence may be shown. The AI service (ai/) runs the graph and talks to the language model.
 */
import { randomUUID } from "node:crypto";
import type { AppConfig } from "../config";
import type { CacheService } from "../cache";
import type { QueryUnderstanding, ResolvedLocation } from "../core/models";
import type { WeatherGPTEngine } from "../engine";
import type { AlertService } from "../services/alertsService";
import type { ConversationStore } from "../services/conversationStore";
import type { Intelligence } from "../services/intelligence";
import type { SessionStore } from "../services/sessionStore";
import { settlePlace } from "../assistant/copilot";
import type { Units } from "../assistant/compose";
import { say } from "../assistant/phrases";
import { NeedsClarification, PlaceNotFound, type Citation } from "../assistant/tools";
import type { Embed } from "../rag/verifiedCorpus";
import { logger } from "../logger";
import { metricsCollector } from "../metrics";
import { inspectForPromptInjection } from "../safety/promptGuard";
import { understand } from "../services/queryUnderstanding";
import { addDays, toLocalIso } from "../utils/localTime";
import { AnswerGate, type Issue } from "./answerGate";
import { describeSpec, draftFrom, wantsMonitoring, type TaskSpec } from "./monitoring";
import { issueRunToken, type RunClaims } from "./runToken";
import { SPECIALISTS, specialistFor, type SpecialistId } from "./specialists";
import { TooManyTasks, type AgentStore, type Approval, type Execution, type ExecutionDetail, type Task } from "./taskStore";
import { runAgentTool, toolSchemas, type AgentToolRun, type Scope } from "./tools";

interface Profile { activities?: string[]; places?: { label?: string; name: string; latitude: number; longitude: number; timezone?: string; countryCode?: string; state?: string; district?: string }[] }
/** The label as a whole word. Indian languages add endings to a word, so there only its start has to match. */
const mentions = (query: string, label: string) => new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])${label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}${/^[\x20-\x7e]+$/.test(label) ? "(?![\\p{L}\\p{N}])" : ""}`, "iu").test(query);

export type RunEvent =
  | { type: "run"; executionId: string }
  | { type: "step"; node: string; detail?: string }
  | { type: "tool"; name: string; status: string; durationMs?: number; message?: string }
  | { type: "token"; text: string }
  | { type: "reset" }
  | { type: "approval"; approval: { id: string; action: string; summary: string; spec: TaskSpec; expiresAt: string } }
  | { type: "done"; result: RunResult }
  | { type: "error"; code: string; message: string; retryAfterSeconds?: number; executionId?: string };

export interface RunResult {
  executionId: string;
  conversationId?: string;
  messageId?: string;
  status: "answered" | "needs_location" | "needs_clarification" | "waiting_approval" | "rejected";
  answer: string;
  language: string;
  agent: SpecialistId;
  location?: ResolvedLocation;
  candidates?: ResolvedLocation[];
  citations: Citation[];
  tools: { name: string; status: string; message?: string; durationMs: number }[];
  followUps: string[];
  validationIssues: Issue[];
  model?: string;
  usage?: ExecutionDetail["usage"];
}

export interface StartInput {
  sessionId: string;
  query: string;
  language?: string;
  place?: ResolvedLocation;
  units?: Partial<Units>;
  conversationId?: string;
  history?: { role: "user" | "assistant"; content: string }[];
}

/** What a run needs besides its checkpoint. Kept in the execution row, so a restart does not lose it. */
interface RunInfo { query: string; language: string; place?: ResolvedLocation; units?: Partial<Units>; conversationId?: string; answerSoFar?: string }
interface Active extends RunInfo { id: string; sessionId: string; scopes: Scope[]; runs: AgentToolRun[]; understanding: QueryUnderstanding; specialist: SpecialistId; started: number; candidates?: ResolvedLocation[]; status?: RunResult["status"] }

export class RunError extends Error {
  constructor(public code: string, message: string, public retryAfterSeconds?: number) { super(message); }
}

export interface AiStatus { reachable: boolean; configured: boolean; provider?: string; model?: string; durable?: boolean; reason?: string }

const DAY_S = 86_400;
/** "tomorrow (2026-12-30)": after midnight a model takes the first day in a forecast for tomorrow. */
export function datedRange(range: QueryUnderstanding["timeRange"], now: number, tz?: string): string | undefined {
  if (!range) return undefined;
  const today = toLocalIso(now, tz).slice(0, 10);
  const day = ["tomorrow", "tomorrow_evening"].includes(range.bucket) ? addDays(today, 1) : ["today", "tonight", "evening"].includes(range.bucket) ? today : undefined;
  return day ? `${range.label} (${day})` : range.label;
}
const utcDay = () => new Date().toISOString().slice(0, 10);
const untilMidnight = () => Math.ceil((Date.parse(`${utcDay()}T00:00:00Z`) + DAY_S * 1000 - Date.now()) / 1000);

export class AgentRuns {
  private active = new Map<string, Active>();
  private status_?: { at: number; value: AiStatus };

  constructor(private d: {
    cfg: AppConfig; cache: CacheService; engine: WeatherGPTEngine; intel: Intelligence; alerts: AlertService; store: AgentStore; sessions: SessionStore; conversations: ConversationStore; embed?: Embed | null;
    fetch?: typeof fetch;
  }) {}

  private get key(): string { return this.d.cfg.aiServiceKey ?? ""; }
  private call(path: string, init: RequestInit = {}): Promise<Response> {
    return (this.d.fetch ?? fetch)(`${this.d.cfg.aiServiceUrl!.replace(/\/$/, "")}${path}`, { ...init, headers: { "Content-Type": "application/json", "X-Service-Key": this.key, ...init.headers } });
  }

  /** Is a real model there? Remembered for a minute. */
  async status(): Promise<AiStatus> {
    if (!this.d.cfg.aiServiceUrl || !this.key) return { reachable: false, configured: false, reason: "The AI service is not set up on this server (AI_SERVICE_URL and AI_SERVICE_KEY)." };
    if (this.status_ && Date.now() - this.status_.at < (this.status_.value.reachable ? 60_000 : 5_000)) return this.status_.value;
    let value: AiStatus;
    try {
      const res = await this.call("/health", { signal: AbortSignal.timeout(4_000) });
      const h = (await res.json()) as { llm: { configured: boolean; provider?: string; model?: string; reason?: string }; checkpoints: string };
      value = { reachable: true, configured: h.llm.configured, provider: h.llm.provider, model: h.llm.model, reason: h.llm.reason, durable: h.checkpoints === "postgres" };
    } catch {
      value = { reachable: false, configured: true, reason: "The AI service is not answering yet. On the free host it needs about a minute to wake up." };
    }
    this.status_ = { at: Date.now(), value };
    return value;
  }

  private async spend(sessionId: string): Promise<void> {
    const { llmDailyRequests, llmSessionDailyQuestions } = this.d.cfg;
    const used = (await this.d.cache.get<number>(`llm:requests:${utcDay()}`)) ?? 0;
    if (used >= llmDailyRequests) throw new RunError("llm_daily_limit", "The free AI model has reached its limit for today.", untilMidnight());
    if ((await this.d.cache.incr(`llm:questions:${utcDay()}:${sessionId}`, DAY_S)) > llmSessionDailyQuestions) throw new RunError("llm_session_limit", `You have asked ${llmSessionDailyQuestions} AI questions today, which is the limit for one person.`, untilMidnight());
  }

  // ── start and continue ───────────────────────────────────────────────────
  async start(input: StartInput, emit: (e: RunEvent) => void, signal?: AbortSignal): Promise<RunResult> {
    if (!this.d.cfg.aiServiceUrl || !this.key) throw new RunError("llm_not_configured", (await this.status()).reason!);
    const guard = inspectForPromptInjection(input.query);
    const query = guard.sanitizedText;
    const u = understand(query);
    const run: Active = {
      id: randomUUID(), sessionId: input.sessionId, query, language: input.language ?? u.language, place: input.place, units: input.units, conversationId: input.conversationId,
      // A question that tries to give instructions still gets weather, but may not touch anything of the person's.
      scopes: guard.safe ? ["weather:read", "tasks:read", "tasks:write"] : ["weather:read"], runs: [], understanding: { ...u, language: input.language ?? u.language }, specialist: "weather", started: Date.now(),
    };
    await this.spend(input.sessionId);
    this.remember(run);
    await this.d.store.startExecution({ id: run.id, sessionId: run.sessionId, agent: run.specialist, trigger: "chat", request: query, detail: { run: this.info(run) } });
    emit({ type: "run", executionId: run.id });
    return this.stream(run, "/v1/runs", {
      run_id: run.id, run_token: this.token(run), query, language: run.language, history: (input.history ?? []).slice(-6).map((m) => ({ role: m.role, content: m.content.slice(0, 1200) })),
    }, emit, signal);
  }

  /** Continues a run whose process went away, from its last checkpoint. */
  async resume(sessionId: string, id: string, emit: (e: RunEvent) => void, signal?: AbortSignal): Promise<RunResult> {
    const e = await this.d.store.getExecution(sessionId, id);
    if (!e || e.trigger !== "chat") throw new RunError("execution_not_found", "This question was not found.");
    if (e.status !== "interrupted" && e.status !== "failed") throw new RunError("not_resumable", "This question is not interrupted.");
    const run = this.restore(e);
    await this.d.store.updateExecution(id, { status: "running" });
    emit({ type: "run", executionId: id });
    return this.stream(run, `/v1/runs/${id}/resume`, { run_token: this.token(run) }, emit, signal);
  }

  private token(run: Active) { return issueRunToken({ run: run.id, sub: run.sessionId, scopes: run.scopes }, this.key); }
  private info(run: Active): Record<string, unknown> {
    const { query, language, place, units, conversationId, scopes } = run;
    return { query, language, place, units, conversationId, scopes };
  }
  private remember(run: Active) {
    if (this.active.size > 500) this.active.delete(this.active.keys().next().value!);
    this.active.set(run.id, run);
  }
  private restore(e: Execution): Active {
    const known = this.active.get(e.id);
    if (known) return known;
    const info = (e.detail.run ?? {}) as unknown as RunInfo & { scopes?: Scope[] };
    const u = understand(info.query ?? e.request);
    const run: Active = {
      ...info, id: e.id, sessionId: e.sessionId, query: info.query ?? e.request, language: info.language ?? u.language, scopes: info.scopes ?? ["weather:read"], understanding: u, specialist: (e.agent as SpecialistId) in SPECIALISTS ? (e.agent as SpecialistId) : "weather", started: Date.now(),
      runs: (e.detail.tools ?? []).map((t) => ({ ...t, args: (t.args ?? {}) as Record<string, unknown>, status: t.status as AgentToolRun["status"], data: (t as { data?: unknown }).data, citations: (t as { citations?: Citation[] }).citations ?? [] })),
    };
    this.remember(run);
    return run;
  }

  private async stream(run: Active, path: string, body: unknown, emit: (e: RunEvent) => void, signal?: AbortSignal): Promise<RunResult> {
    const gate = new AnswerGate(() => run.runs, run.query);
    let usage: ExecutionDetail["usage"];
    let waiting: AgentToolRun["approval"];
    let finished = false;
    const fail = async (code: string, message: string, retryAfterSeconds?: number): Promise<never> => {
      metricsCollector.incr(`agent_run_${code}`);
      await this.d.store.updateExecution(run.id, { status: "failed", detail: { errors: [{ code, message }], usage } });
      throw new RunError(code, message, retryAfterSeconds);
    };
    // The answer may stop being read (a closed tab), but a run that has begun is finished and stored.
    const limit = AbortSignal.timeout(170_000);
    emit({ type: "step", node: "connecting" });
    let res: Response;
    try {
      res = await this.call(path, { method: "POST", body: JSON.stringify(body), signal: signal ? AbortSignal.any([signal, limit]) : limit });
    } catch (err) {
      logger.warn("AI service unreachable", { error: (err as Error).message });
      return fail("ai_service_unavailable", "The AI service did not answer. On the free host it may need a minute to wake up. Please try again.");
    }
    if (!res.ok || !res.body) {
      const e = ((await res.json().catch(() => ({}))) as { detail?: { code?: string; message?: string } }).detail;
      // The free host itself answers 502 or 503 for a service that sleeps. Our service always says why.
      if (!e && [502, 503, 504].includes(res.status)) return fail("ai_service_unavailable", "The AI service is asleep and has to be started first. Please try again in a minute.");
      return fail(e?.code ?? "ai_service_error", e?.message ?? "The AI service refused the request.");
    }
    try {
      for await (const e of readEvents(res.body)) {
        switch (e.type) {
          case "step": emit({ type: "step", node: String(e.node), detail: e.detail }); break;
          case "token": { const text = gate.push(String(e.text)); if (text) emit({ type: "token", text }); break; }
          case "reset": gate.reset(); emit({ type: "reset" }); break;
          case "tool_start": emit({ type: "tool", name: String(e.name), status: "running" }); break;
          case "tool": emit({ type: "tool", name: String(e.name), status: String(e.status), durationMs: e.duration_ms, message: e.message }); break;
          case "waiting": waiting = run.runs.find((r) => r.approval?.id === e.approval_id)?.approval; finished = true; break;
          case "error": {
            usage = toUsage(e.usage) ?? usage;
            await this.count(usage);
            return await fail(String(e.code), String(e.message), e.retry_after);
          }
          case "done": usage = toUsage(e.usage); finished = true; break;
        }
      }
    } catch (err) {
      if (err instanceof RunError) throw err;
      logger.warn("AI stream broke off", { execution: run.id, error: (err as Error).message });
    }
    if (!finished) {
      await this.d.store.updateExecution(run.id, { status: "interrupted", detail: { errors: [{ code: "interrupted", message: "The connection to the AI service broke off." }] } });
      throw new RunError("interrupted", "The answer was interrupted. You can continue it from where it stopped.");
    }
    await this.count(usage);
    const tail = gate.finish();
    if (tail) emit({ type: "token", text: tail });
    const issues = gate.issues;
    if (!gate.text && !waiting && (!run.status || run.status === "answered")) return fail("answer_rejected", "The AI model's answer did not match the retrieved data, so it is not shown.");
    return this.close(run, waiting, gate.text, issues, usage, emit);
  }

  private async count(usage: ExecutionDetail["usage"]) {
    for (let i = 0; i < (usage?.requests ?? 0); i++) await this.d.cache.incr(`llm:requests:${utcDay()}`, 2 * DAY_S);
    if (!usage) return;
    metricsCollector.incr("llm_requests", usage.requests);
    metricsCollector.incr("llm_input_tokens", usage.inputTokens);
    metricsCollector.incr("llm_output_tokens", usage.outputTokens);
  }

  private async close(run: Active, waiting: AgentToolRun["approval"], text: string, issues: Issue[], usage: ExecutionDetail["usage"], emit: (e: RunEvent) => void): Promise<RunResult> {
    const citations = [...new Map(run.runs.flatMap((r) => r.citations).map((c) => [`${c.kind}|${c.label}`, c])).values()];
    const place = run.place?.name;
    const answer = waiting ? `${waiting.summary}` : text;
    const result: RunResult = {
      executionId: run.id, status: waiting ? "waiting_approval" : run.status ?? "answered", answer, language: run.language, agent: run.specialist, location: run.place, candidates: run.candidates, citations,
      tools: run.runs.map(({ name, status, message, durationMs }) => ({ name, status, message, durationMs })), validationIssues: issues, model: usage?.model, usage,
      followUps: place && !waiting ? (["askTomorrow", "askAir", "askWarnings"] as const).map((k) => say(run.language, k, { place })) : [],
    };
    const saved = await this.d.conversations.recordExchange({
      conversationId: run.conversationId, sessionId: run.sessionId, location: run.place?.fullLabel, language: run.language, userQuery: run.query, assistantAnswer: answer,
      structuredData: { executionId: run.id, citations, tools: result.tools, agent: run.specialist, status: result.status, approvalId: waiting?.id } as never, safetyIssues: issues as never, modelUsed: usage?.model ?? "rules", latencyMs: Date.now() - run.started,
    });
    Object.assign(result, saved);
    run.conversationId = saved.conversationId;
    await this.d.store.updateExecution(run.id, {
      status: waiting ? "waiting_approval" : "completed", agent: run.specialist,
      detail: { response: answer, usage, evidence: citations.map(({ kind, label, url, retrievedAt }) => ({ kind, label, url, retrievedAt })), errors: run.runs.filter((r) => ["unavailable", "invalid", "forbidden"].includes(r.status)).map((r) => ({ code: `${r.name}:${r.status}`, message: r.message ?? "" })), run: this.info(run) },
    });
    if (waiting) emit({ type: "approval", approval: waiting });
    emit({ type: "done", result });
    metricsCollector.incr("agent_runs_completed");
    return result;
  }

  // ── called back by the graph ─────────────────────────────────────────────
  private async owned(c: RunClaims): Promise<Active> {
    const known = this.active.get(c.run);
    if (known && known.sessionId === c.sub) return known;
    const e = await this.d.store.getExecution(c.sub, c.run);
    if (!e) throw new RunError("execution_not_found", "Unknown run");
    return this.restore(e);
  }
  private toolContext(run: Active) {
    return { engine: this.d.engine, intel: this.d.intel, alerts: this.d.alerts, cache: this.d.cache, embed: this.d.embed, current: run.place, sessionId: run.sessionId, executionId: run.id, scopes: run.scopes, store: this.d.store };
  }

  /** Language, topic, place, time and the tools that fit. Fixed rules, so it costs no model request. */
  async understand(c: RunClaims) {
    const run = await this.owned(c);
    const u = run.understanding;
    const lang = run.language;
    const monitoring = wantsMonitoring(run.query) && run.scopes.includes("tasks:write");
    const specialist = specialistFor(u, run.query, monitoring);
    run.specialist = specialist;
    const stop = (status: NonNullable<Active["status"]>, message: string, candidates?: ResolvedLocation[]) => {
      Object.assign(run, { status, candidates });
      return { status, message, language: lang, specialist, candidates: candidates?.map((x) => x.fullLabel) };
    };
    if (u.intent === "greeting") return stop("answered", run.place ? say(lang, "hello", { place: run.place.name }) : say(lang, "helloNoPlace"));
    const spec = SPECIALISTS[specialist];
    const profile = (await this.d.sessions.list<Profile>("profile", run.sessionId, 1))[0]?.data;
    // A place the person named themselves ("home") comes before any town with that name.
    const mine = profile?.places?.find((p) => p.label && mentions(run.query, p.label));
    const ownPlaces = u.intent === "travel" || u.intent === "comparison";
    try {
      const named = mine ? { ...mine, fullLabel: mine.name, source: "saved place", isDemo: false } : u.intent === "explanation" || ownPlaces ? undefined : await settlePlace(this.d.engine, u, run.place);
      run.place = named ?? run.place;
    } catch (err) {
      if (err instanceof NeedsClarification) return stop("needs_clarification", say(lang, "ambiguous", { place: err.place }), err.candidates);
      if (err instanceof PlaceNotFound) return stop("needs_location", err.place ? say(lang, err.down ? "placesDown" : "notFound", { place: err.place }) : say(lang, "askPlace"));
      throw err;
    }
    const needsPlace = u.intent !== "explanation" && !(ownPlaces && u.placePhrases.length > 0) && !(specialist === "personal" && !monitoring);
    if (needsPlace && !run.place) return stop("needs_location", say(lang, "askPlace"));

    const tz = run.place?.timezone;
    const now = Date.now();
    const draft = monitoring ? draftFrom(run.query, tz, now) : undefined;
    const names = spec.tools.filter((t) => run.scopes.includes("tasks:write") || !t.includes("monitoring"));
    return {
      status: "ok", language: lang, specialist, specialist_label: spec.label, instructions: spec.instructions, intent: u.intent, time_range: datedRange(u.timeRange, now, tz),
      place: run.place && { name: run.place.name, state: run.place.state, country: run.place.country, timezone: tz }, local_time: toLocalIso(now, tz), utc_time: new Date(now).toISOString(),
      units: { temperature: run.units?.temperature ?? "C", wind: run.units?.wind ?? "kmh" }, interests: profile?.activities?.slice(0, 5) ?? [],
      tools: toolSchemas(names), plan: monitoring ? [] : spec.plan(u, run.query),
      monitoring: draft && { complete: draft.missing.length === 0, missing: draft.missing, arguments: { conditions: draft.conditions, window: draft.window ?? null } },
      messages: { ask_when: "For which time should I watch this? For example: tomorrow evening, the next 24 hours, or every morning.", ask_condition: "What should I watch for? For example: rain above 60%, wind above 40 km/h, or an official warning." },
    };
  }

  /** Runs one tool for a graph. The token decides whose data and which kinds of tools. */
  async tool(c: RunClaims, name: string, args: unknown): Promise<Omit<AgentToolRun, "approval" | "at"> & { approval_id?: string }> {
    const run = await this.owned(c);
    const same = run.runs.find((r) => r.name === name && r.status === "ok" && JSON.stringify(r.args) === JSON.stringify(args ?? {}));
    // The same question asked twice, or a step repeated after a restart.
    const r = same ?? (await runAgentTool(name, args, { ...this.toolContext(run), scopes: c.scopes.filter((s) => run.scopes.includes(s)) }));
    if (!same) {
      run.runs.push(r);
      await this.d.store.updateExecution(run.id, { agent: run.specialist, detail: { tools: run.runs as never } });
    }
    const { approval, at: _at, ...rest } = r;
    return { ...rest, approval_id: approval?.id };
  }

  // ── approvals ────────────────────────────────────────────────────────────
  /**
   * The person's decision. The change is made here, from the stored proposal, so it needs no model and cannot
   * differ from what was shown. The graph is told afterwards.
   */
  async decide(sessionId: string, approvalId: string, approved: boolean): Promise<{ approval: Approval; task?: Task }> {
    const before = await this.d.store.getApproval(sessionId, approvalId);
    if (!before) throw new RunError("approval_not_found", "This proposal was not found.");
    const approval = (await this.d.store.decide(sessionId, approvalId, approved)) ?? (await this.d.store.getApproval(sessionId, approvalId))!;
    if (approval.status === "expired") throw new RunError("approval_expired", "This proposal has expired. Please ask again.");
    // A second click gives the same result as the first.
    if (approval.status !== (approved ? "approved" : "rejected")) throw new RunError("already_decided", "This proposal was already decided.");
    let task: Task | undefined;
    if (approved) {
      const p = approval.payload as { title: string; spec: TaskSpec; taskId?: string };
      try {
        task = p.taskId ? (await this.d.store.updateTask(sessionId, p.taskId, { spec: p.spec, title: p.title, status: "active" })) ?? undefined : await this.d.store.createTask(sessionId, p.title, p.spec, approval.id);
      } catch (err) {
        if (err instanceof TooManyTasks) throw new RunError("too_many_tasks", "You have reached the number of tasks one person can have. Delete one first.");
        throw err;
      }
      if (!task) throw new RunError("task_not_found", "The task no longer exists.");
    }
    if (before.status === "pending") {
      await this.d.store.audit(sessionId, "person", `${approval.action}.${approval.status}`, task?.id ?? approval.id);
      if (approval.executionId) {
        await this.d.store.updateExecution(approval.executionId, { status: "completed", detail: { response: approved ? `Approved. ${describeSpec((approval.payload as { spec: TaskSpec }).spec)}` : "Not approved. Nothing was set up." } });
        void this.tellGraph(sessionId, approval.executionId, approved);
      }
    }
    return { approval, task };
  }

  private async tellGraph(sessionId: string, executionId: string, approved: boolean): Promise<void> {
    if (!this.d.cfg.aiServiceUrl) return;
    try {
      const token = issueRunToken({ run: executionId, sub: sessionId, scopes: ["weather:read", "tasks:read"] }, this.key);
      const res = await this.call(`/v1/runs/${executionId}/resume`, { method: "POST", body: JSON.stringify({ run_token: token, approved }), signal: AbortSignal.timeout(30_000) });
      await res.body?.cancel();
    } catch (err) {
      logger.info("The graph was not told about a decision", { execution: executionId, error: (err as Error).message });
    }
  }
}

const toUsage = (u?: { requests: number; input_tokens: number; output_tokens: number; cost_usd: number | null; model?: string }): ExecutionDetail["usage"] =>
  u && { requests: u.requests, inputTokens: u.input_tokens, outputTokens: u.output_tokens, costUsd: u.cost_usd, model: u.model };

/** Reads server-sent events that each hold one JSON object. */
export async function* readEvents(body: ReadableStream<Uint8Array>): AsyncGenerator<any> {
  const decoder = new TextDecoder();
  let rest = "";
  for await (const chunk of body as unknown as AsyncIterable<Uint8Array>) {
    rest += decoder.decode(chunk, { stream: true });
    for (let i = rest.indexOf("\n\n"); i >= 0; i = rest.indexOf("\n\n")) {
      const data = rest.slice(0, i).split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trim()).join("\n");
      rest = rest.slice(i + 2);
      if (data) yield JSON.parse(data);
    }
  }
}
