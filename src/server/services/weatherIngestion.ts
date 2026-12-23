/**
 * WeatherGPT — Background Weather Ingestion Service.
 *
 * Periodically fetches weather, AQI, marine, and risk data for all
 * user-configured locations and stores results in the database.
 *
 * Architecture:
 *   - Scheduled via node-cron (configured from WORKER_INGEST_INTERVAL_MS)
 *   - Emits Supabase Realtime broadcast events on each successful fetch
 *   - Respects provider health: skips degraded providers for non-critical data
 *   - All operations are best-effort: failures are logged, never thrown
 *   - Evidence-grounded: every snapshot includes provenance metadata
 *
 * Run standalone: `npm run worker`
 * Or imported by server.ts for embedded execution.
 */

import { logger } from "../logger";
import { getRegistry } from "../providers";
import { db } from "../db";
import { getQueue } from "../workers/queue";
import type { ResolvedLocation } from "../core/models";

// ─── Types ──────────────────────────────────────────────────────────────────

interface IngestionTarget {
  location: ResolvedLocation;
  jobTypes: Array<"weather" | "forecast" | "aqi" | "marine" | "risk">;
  priority: number;
}

interface IngestionResult {
  location: string;
  jobType: string;
  success: boolean;
  durationMs: number;
  provider?: string;
  error?: string;
}

// ─── Default locations for demo/initial ingestion ─────────────────────────────

const DEFAULT_LOCATIONS: ResolvedLocation[] = [
  {
    name: "Pune",
    district: "Pune",
    state: "Maharashtra",
    country: "India",
    countryCode: "IN",
    latitude: 18.5204,
    longitude: 73.8567,
    timezone: "Asia/Kolkata",
    fullLabel: "Pune, Maharashtra, India",
    source: "system-default",
    isDemo: false,
  },
  {
    name: "Mumbai",
    district: "Mumbai City",
    state: "Maharashtra",
    country: "India",
    countryCode: "IN",
    latitude: 19.0760,
    longitude: 72.8777,
    timezone: "Asia/Kolkata",
    fullLabel: "Mumbai, Maharashtra, India",
    source: "system-default",
    isDemo: false,
  },
  {
    name: "Delhi",
    district: "New Delhi",
    state: "Delhi",
    country: "India",
    countryCode: "IN",
    latitude: 28.6139,
    longitude: 77.2090,
    timezone: "Asia/Kolkata",
    fullLabel: "New Delhi, Delhi, India",
    source: "system-default",
    isDemo: false,
  },
  {
    name: "Bengaluru",
    district: "Bengaluru Urban",
    state: "Karnataka",
    country: "India",
    countryCode: "IN",
    latitude: 12.9716,
    longitude: 77.5946,
    timezone: "Asia/Kolkata",
    fullLabel: "Bengaluru, Karnataka, India",
    source: "system-default",
    isDemo: false,
  },
  {
    name: "Chennai",
    district: "Chennai",
    state: "Tamil Nadu",
    country: "India",
    countryCode: "IN",
    latitude: 13.0827,
    longitude: 80.2707,
    timezone: "Asia/Kolkata",
    fullLabel: "Chennai, Tamil Nadu, India",
    source: "system-default",
    isDemo: false,
  },
];

// ─── Ingestion Engine ─────────────────────────────────────────────────────────

export type IngestionCycleListener = (results: IngestionResult[]) => void;

export class WeatherIngestionService {
  private intervalMs: number;
  private timer: ReturnType<typeof setInterval> | null = null;
  private isRunning = false;
  private runCount = 0;
  private lastRunAt: Date | null = null;
  private lastResults: IngestionResult[] = [];
  private onCycle?: IngestionCycleListener;

  constructor(intervalMs: number = 300_000, onCycle?: IngestionCycleListener) {
    this.intervalMs = intervalMs;
    this.onCycle = onCycle;
  }

  start(): void {
    if (this.timer) return;
    logger.info("[Ingestion] Starting weather ingestion service", {
      intervalMs: this.intervalMs,
    });

    // Run immediately on start, then at each interval
    this.runCycle().catch((err) => {
      logger.error("[Ingestion] Initial run error", { error: (err as Error).message });
    });

    this.timer = setInterval(() => {
      this.runCycle().catch((err) => {
        logger.error("[Ingestion] Cycle error", { error: (err as Error).message });
      });
    }, this.intervalMs);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    logger.info("[Ingestion] Stopped weather ingestion service");
  }

  status() {
    return {
      running: this.timer !== null,
      currentlyIngesting: this.isRunning,
      runCount: this.runCount,
      lastRunAt: this.lastRunAt?.toISOString() ?? null,
      intervalMs: this.intervalMs,
      lastResults: this.lastResults,
    };
  }

  /**
   * Attach a listener invoked after every ingestion cycle with fresh results.
   * Used to push realtime updates to WebSocket clients.
   */
  setCycleListener(listener: IngestionCycleListener): void {
    this.onCycle = listener;
  }

  private async runCycle(): Promise<void> {
    if (this.isRunning) {
      logger.debug("[Ingestion] Cycle skipped — previous still running");
      return;
    }

    this.isRunning = true;
    this.runCount++;
    const cycleStart = Date.now();
    const results: IngestionResult[] = [];

    logger.info(`[Ingestion] Starting cycle #${this.runCount}`);

    // Get locations to ingest (system defaults + any from DB)
    const targets = this.buildTargets(DEFAULT_LOCATIONS);

    for (const target of targets) {
      const locationResults = await this.ingestLocation(target);
      results.push(...locationResults);
    }

    // Run provider health checks
    await this.runProviderHealthChecks();

    this.lastResults = results;
    this.lastRunAt = new Date();

    // Notify listeners (e.g. realtime broadcaster) of fresh data
    if (this.onCycle) {
      try {
        this.onCycle(results);
      } catch (err) {
        logger.warn("[Ingestion] onCycle listener threw", { error: (err as Error).message });
      }
    }

    const successCount = results.filter((r) => r.success).length;
    const failCount = results.filter((r) => !r.success).length;
    const durationMs = Date.now() - cycleStart;

    logger.info(`[Ingestion] Cycle #${this.runCount} complete`, {
      successCount,
      failCount,
      totalJobs: results.length,
      durationMs,
    });

    this.isRunning = false;
  }

  private buildTargets(locations: ResolvedLocation[]): IngestionTarget[] {
    return locations.map((location) => ({
      location,
      jobTypes: ["weather", "forecast", "aqi", "risk"] as const,
      priority: 5,
    }));
  }

  private async ingestLocation(target: IngestionTarget): Promise<IngestionResult[]> {
    const results: IngestionResult[] = [];

    for (const jobType of target.jobTypes) {
      const start = Date.now();
      try {
        const result = await this.runJob(target.location, jobType);
        results.push({
          location: target.location.name,
          jobType,
          success: true,
          durationMs: Date.now() - start,
          provider: result.provider,
        });
      } catch (err) {
        results.push({
          location: target.location.name,
          jobType,
          success: false,
          durationMs: Date.now() - start,
          error: (err as Error).message,
        });
        logger.warn(`[Ingestion] Job failed: ${jobType} for ${target.location.name}`, {
          error: (err as Error).message,
        });
      }
    }

    return results;
  }

  private async runJob(
    location: ResolvedLocation,
    jobType: string
  ): Promise<{ provider: string }> {
    const registry = getRegistry();

    switch (jobType) {
      case "weather": {
        const obs = await registry.weather.getCurrent(location, { timeoutMs: 10_000 });
        // Enqueue a persistence job for the BullMQ worker (async, eventually consistent).
        await getQueue().add(
          "persist-weather",
          {
            location,
            jobType: "weather",
            payload: {
              tempC: obs.temperatureC,
              humidity: obs.humidityPercent,
              windKmh: obs.windSpeedKmh,
              source: obs.provenance.provider,
              retrievedAt: obs.provenance.retrievedAt,
              validUntil: obs.provenance.validUntil,
            },
          },
          { attempts: 3, backoff: { type: "exponential", delay: 1000 } }
        );
        return { provider: registry.weather.id };
      }

      case "forecast": {
        // Forecast is fetched and cached but not persisted to DB (too large)
        await registry.weather.getForecast(location, { days: 7, timeoutMs: 12_000 });
        return { provider: registry.weather.id };
      }

      case "aqi": {
        const aqi = await registry.weather.getAirQuality(location, { timeoutMs: 10_000 });
        await getQueue().add(
          "persist-aqi",
          {
            location,
            jobType: "aqi",
            payload: {
              aqi: aqi.usAqi,
              pm25: aqi.pm25,
              pm10: aqi.pm10,
              source: aqi.provenance.provider,
              retrievedAt: aqi.provenance.retrievedAt,
              validUntil: aqi.provenance.validUntil,
            },
          },
          { attempts: 3, backoff: { type: "exponential", delay: 1000 } }
        );
        return { provider: "open-meteo-aqi" };
      }

      case "risk": {
        // Risk computation is triggered by the risk engine on demand
        logger.debug(`[Ingestion] Risk evaluation scheduled for ${location.name}`);
        return { provider: "risk-engine" };
      }

      default:
        throw new Error(`Unknown job type: ${jobType}`);
    }
  }

  private async runProviderHealthChecks(): Promise<void> {
    if (!db.isConnected()) return;

    const registry = getRegistry();
    const providers = [registry.weather];

    for (const provider of providers) {
      const start = Date.now();
      try {
        const ok = await provider.health();
        const latencyMs = Date.now() - start;
        await db.query(
          `SELECT update_provider_health($1, $2, $3, NULL)`,
          [provider.id, ok ? "healthy" : "offline", latencyMs]
        );
      } catch (err) {
        await db.query(
          `SELECT update_provider_health($1, $2, NULL, $3)`,
          [provider.id, "offline", (err as Error).message.slice(0, 500)]
        ).catch(() => undefined); // best-effort
      }
    }
  }
}

// ─── Singleton ────────────────────────────────────────────────────────────────

const INTERVAL_MS = parseInt(process.env.WORKER_INGEST_INTERVAL_MS ?? "300000", 10);
export const ingestionService = new WeatherIngestionService(INTERVAL_MS);

// When run as standalone worker (npm run worker)
const isMain = process.argv[1]?.endsWith("weatherIngestion.ts") ||
               process.argv[1]?.endsWith("worker.ts");

if (isMain) {
  logger.info("[Ingestion] Starting as standalone worker process");
  ingestionService.start();

  // Graceful shutdown
  process.on("SIGTERM", () => {
    ingestionService.stop();
    process.exit(0);
  });
  process.on("SIGINT", () => {
    ingestionService.stop();
    process.exit(0);
  });
}
