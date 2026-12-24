/**
 * WeatherGPT — Explicit data-state derivation.
 *
 * Every payload must carry an honest state:
 *   LIVE        fresh provider/model data with all requested core fields
 *   STALE       provider data whose validity window has passed
 *   PARTIAL     data returned but at least one requested core field is missing
 *   UNAVAILABLE no data could be obtained (never zero-filled, never fabricated)
 *   DEMO        deterministic fixture data (never presented as real)
 */
import type {
  DataStatus,
  Provenance,
  WeatherObservation,
  WeatherForecast,
  AirQualityObservation,
} from "../core/models";

export type Mode = "live" | "demo";

export function isStale(provenance?: Provenance, now = Date.now()): boolean {
  if (!provenance?.validUntil) return false;
  const until = Date.parse(provenance.validUntil);
  return Number.isFinite(until) && until < now;
}

export function computeDataStatus(input: {
  mode: Mode;
  provenance?: Provenance;
  hasData: boolean;
  missingFields?: string[];
  now?: number;
}): DataStatus {
  const { mode, provenance, hasData, missingFields = [], now = Date.now() } = input;
  if (mode === "demo" || provenance?.isDemo) return "DEMO";
  if (!hasData) return "UNAVAILABLE";
  if (isStale(provenance, now)) return "STALE";
  if (missingFields.length > 0) return "PARTIAL";
  return "LIVE";
}

const CORE_OBSERVATION_FIELDS: Array<keyof WeatherObservation> = [
  "temperatureC",
  "humidityPercent",
  "windSpeedKmh",
  "precipitationMm",
  "weatherCode",
  "pressureHpa",
];

/** Names of requested core observation fields that are missing (undefined). */
export function missingObservationFields(obs?: WeatherObservation): string[] {
  if (!obs) return [...CORE_OBSERVATION_FIELDS];
  return CORE_OBSERVATION_FIELDS.filter((f) => obs[f] === undefined || obs[f] === null);
}

export function weatherStatus(mode: Mode, obs?: WeatherObservation, now = Date.now()): DataStatus {
  if (!obs) return mode === "demo" ? "DEMO" : "UNAVAILABLE";
  return computeDataStatus({
    mode,
    provenance: obs.provenance,
    hasData: true,
    missingFields: missingObservationFields(obs),
    now,
  });
}

export function forecastStatus(mode: Mode, fc?: WeatherForecast, now = Date.now()): DataStatus {
  if (!fc || fc.daily.length === 0) return mode === "demo" ? "DEMO" : "UNAVAILABLE";
  const missing: string[] = [];
  if (fc.hourly.length === 0) missing.push("hourly");
  if (mode === "live") {
    const first = fc.daily[0];
    if (first.tempMaxC === undefined) missing.push("tempMaxC");
    if (first.tempMinC === undefined) missing.push("tempMinC");
  }
  return computeDataStatus({
    mode,
    provenance: fc.provenance,
    hasData: true,
    missingFields: missing,
    now,
  });
}

export function aqiStatus(mode: Mode, aqi?: AirQualityObservation, now = Date.now()): DataStatus {
  if (!aqi) return mode === "demo" ? "DEMO" : "UNAVAILABLE";
  const missing: string[] = [];
  if (aqi.usAqi === undefined) missing.push("usAqi");
  return computeDataStatus({
    mode,
    provenance: aqi.provenance,
    hasData: true,
    missingFields: missing,
    now,
  });
}

/** Combine part-level statuses into one overall status for a payload. */
export function combineStatus(mode: Mode, statuses: DataStatus[]): DataStatus {
  if (mode === "demo") return "DEMO";
  const real = statuses.filter((s) => s !== "DEMO");
  if (real.length === 0) return "UNAVAILABLE";
  if (real.every((s) => s === "UNAVAILABLE")) return "UNAVAILABLE";
  if (real.includes("STALE")) return "STALE";
  if (real.includes("PARTIAL") || real.includes("UNAVAILABLE")) return "PARTIAL";
  return "LIVE";
}
