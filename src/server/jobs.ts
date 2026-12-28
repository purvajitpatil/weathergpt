/** WeatherGPT — recurring work: warning checks, notifications, monitoring tasks and data retention. */
import { db } from "./db";
import { logger } from "./logger";
import type { AlertService } from "./services/alertsService";
import type { AppConfig } from "./config";
import type { AgentStore } from "./agent/taskStore";
import type { MonitoringWorker } from "./agent/worker";
import { lastVisitAt } from "./middleware/http";
import type { NotificationService } from "./services/notifications";
import { applyRetention } from "./services/sessionStore";

const LOCK = { notifications: 730_001, retention: 730_002 };

const VISIT_MS = 10 * 60_000;

export interface JobDeps {
  cfg: Pick<AppConfig, "retentionDays" | "embeddedWorker" | "idleJobs">;
  alerts: AlertService;
  notifications: NotificationService;
  worker: MonitoringWorker;
  agents: AgentStore;
  onAlertsChanged: () => void;
}

export function startJobs(d: JobDeps): () => void {
  let known = "";
  const every = (minutes: number, name: string, job: () => Promise<unknown>) => {
    const quiet = () => !d.cfg.idleJobs && Date.now() - lastVisitAt > VISIT_MS;
    const run = async () => quiet() || job().catch((err) => logger.warn("Job failed", { name, error: (err as Error).message }));
    const timer = setInterval(run, minutes * 60_000);
    timer.unref();
    void run();
    return timer;
  };
  const timers = [
    // Every server process keeps its own copy of the active warnings.
    every(5, "warnings", async () => {
      await d.alerts.ingest();
      const ids = (await d.alerts.getAllActive()).map((a) => `${a.id}:${a.severity}`).sort().join("|");
      if (ids !== known) {
        known = ids;
        d.onAlertsChanged();
      }
      if (!d.cfg.embeddedWorker) return;
      // Notices about warnings should not wait for the next notification run.
      await db.exclusive(LOCK.notifications, async () => void (await d.notifications.run()));
    }),
    every(1, "monitoring", async () => (d.cfg.embeddedWorker ? void (await d.worker.runDue()) : undefined)),
    every(5, "interrupted runs", () => d.agents.markInterrupted()),
    every(6 * 60, "retention", () => db.exclusive(LOCK.retention, async () => {
      await applyRetention(d.cfg.retentionDays);
      await d.agents.applyRetention(d.cfg.retentionDays);
    })),
  ];
  return () => timers.forEach(clearInterval);
}
