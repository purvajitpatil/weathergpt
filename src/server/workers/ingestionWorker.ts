/**
 * WeatherGPT — BullMQ ingestion job processor.
 *
 * Each job either fetches+persists (weather/aqi) or persists an already-fetched
 * payload (persist-weather / persist-aqi enqueued by the producer). Persistence
 * is best-effort: failures are logged, never thrown.
 */
import { getRegistry } from "../providers";
import { persistence, db } from "../db";
import { logger } from "../logger";
import { CircuitBreaker } from "../utils/circuitBreaker";
import { withRetry, defaultRetryable } from "../utils/retry";
import type { ResolvedLocation } from "../core/models";
import type { Job } from "bullmq";

/** Per-location circuit breakers keyed by provider id. */
const breakerByProvider = new Map<string, CircuitBreaker>();

function getBreaker(providerId: string): CircuitBreaker {
  let b = breakerByProvider.get(providerId);
  if (!b) {
    b = new CircuitBreaker(providerId, {
      failureThreshold: 3,
      resetTimeoutMs: 5 * 60 * 1000, // 5 min
      successThreshold: 2,
    });
    breakerByProvider.set(providerId, b);
  }
  return b;
}

interface PersistWeatherPayload {
  tempC?: number;
  humidity?: number;
  windKmh?: number;
  source: string;
  retrievedAt: string;
  validUntil?: string;
}

interface PersistAQIPayload {
  aqi?: number;
  pm25?: number;
  pm10?: number;
  source: string;
  retrievedAt: string;
  validUntil?: string;
}

/** Process a single ingestion job. */
export async function processIngestionJob(job: Job): Promise<void> {
  const { name: jobName, data } = job;
  const location = data.location as ResolvedLocation | undefined;
  const jobType = data.jobType as string | undefined;

  if (jobName === "persist-weather" || jobType === "persist-weather") {
    const payload = (data.payload ?? {}) as PersistWeatherPayload;
    await persistence.saveWeatherSnapshot({
      location: location?.name ?? "unknown",
      tempC: payload.tempC,
      humidity: payload.humidity,
      windKmh: payload.windKmh,
      source: payload.source,
      raw: { retrievedAt: payload.retrievedAt, validUntil: payload.validUntil },
    });
    logger.info("[BullMQ] persisted weather snapshot", { location: location?.name });
    return;
  }

  if (jobName === "persist-aqi" || jobType === "persist-aqi") {
    const payload = (data.payload ?? {}) as PersistAQIPayload;
    await persistence.saveWeatherSnapshot({
      location: location?.name ?? "unknown",
      aqi: payload.aqi,
      source: payload.source,
      raw: {
        pm25: payload.pm25,
        pm10: payload.pm10,
        retrievedAt: payload.retrievedAt,
        validUntil: payload.validUntil,
      },
    });
    logger.info("[BullMQ] persisted AQI snapshot", { location: location?.name });
    return;
  }

  // Legacy fetch+persist path (weather/forecast/aqi/risk) — kept for compatibility.
  if (!location) {
    throw new Error(`Job ${jobName} missing location data`);
  }
  const registry = getRegistry();
  const results: Array<{ jobType: string; success: boolean }> = [];

  for (const jt of (data.jobTypes as Array<string>) ?? [jobType ?? "weather"]) {
    const provider = registry.weather;
    const breaker = getBreaker(provider.id);

    const run = async (): Promise<{ provider: string }> => {
      switch (jt) {
        case "weather": {
          const obs = await breaker.execute(() =>
            provider.getCurrent(location, { timeoutMs: 10_000 })
          );
          await persistence.saveWeatherSnapshot({
            location: location.name,
            tempC: obs.temperatureC,
            humidity: obs.humidityPercent,
            windKmh: obs.windSpeedKmh,
            source: obs.provenance.provider,
            raw: obs,
          });
          return { provider: provider.id };
        }
        case "forecast": {
          await breaker.execute(() =>
            provider.getForecast(location, { days: 7, timeoutMs: 12_000 })
          );
          return { provider: provider.id };
        }
        case "aqi": {
          const aqi = await breaker.execute(() =>
            provider.getAirQuality(location, { timeoutMs: 10_000 })
          );
          await persistence.saveWeatherSnapshot({
            location: location.name,
            aqi: aqi.usAqi,
            source: aqi.provenance.provider,
            raw: aqi,
          });
          return { provider: "open-meteo-aqi" };
        }
        case "risk": {
          logger.debug("[BullMQ] Risk evaluation scheduled", { location: location.name });
          return { provider: "risk-engine" };
        }
        default:
          throw new Error(`Unknown job type: ${jt}`);
      }
    };

    try {
      await withRetry(run, {
        retries: 2,
        baseDelayMs: 500,
        maxDelayMs: 5000,
        backoffMultiplier: 2,
        retryable: defaultRetryable,
      });
      results.push({ jobType: jt, success: true });
    } catch (err) {
      logger.warn("[BullMQ] Job failed", { location: location.name, jobType: jt, error: (err as Error).message });
      results.push({ jobType: jt, success: false });
    }
  }

  logger.info("[BullMQ] fetch+persist complete", { location: location.name, results });
}
