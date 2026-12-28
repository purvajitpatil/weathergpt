/** WeatherGPT — recurring work: warning checks, notifications and data retention. */
import { db } from "./db";
import { logger } from "./logger";
import type { AlertService } from "./services/alertsService";
import type { NotificationService } from "./services/notifications";
import { applyRetention } from "./services/sessionStore";

const LOCK = { notifications: 730_001, retention: 730_002 };

export function startJobs(d: { alerts: AlertService; notifications: NotificationService; retentionDays: number; onAlertsChanged: () => void }): () => void {
  let known = "";
  const every = (minutes: number, name: string, job: () => Promise<unknown>) => {
    const run = () => job().catch((err) => logger.warn("Job failed", { name, error: (err as Error).message }));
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
      // Notices about warnings should not wait for the next notification run.
      await db.exclusive(LOCK.notifications, async () => void (await d.notifications.run()));
    }),
    every(6 * 60, "retention", () => db.exclusive(LOCK.retention, () => applyRetention(d.retentionDays))),
  ];
  return () => timers.forEach(clearInterval);
}
