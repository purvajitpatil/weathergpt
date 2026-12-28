/**
 * WeatherGPT — client for the hazard model service (ml/serve.py).
 * Missing inputs are sent as null; the model handles gaps itself and reports them back.
 */
import type { ResolvedLocation, WeatherObservation } from "../core/models";
import { logger } from "../logger";

export interface HazardPrediction {
  hazard: "rain_6h" | "heavy_rain_24h" | "strong_wind_24h";
  definition: string;
  /** null when the model does not beat climatology in unseen places */
  probability: number | null;
  flagged: boolean | null;
  skill: { brier_skill_unseen_cities: number; roc_auc_unseen_cities: number };
  drivers: { feature: string; value: number | null; effect: "raises" | "lowers"; contribution: number }[];
  note?: string;
}

export interface HazardModelResult {
  modelVersion: string;
  predictions: HazardPrediction[];
  missingInputs: string[];
  disclaimer: string;
}

export async function predictHazards(
  mlUrl: string | undefined,
  loc: ResolvedLocation,
  obs: WeatherObservation,
  opts: { apiKey?: string; timeoutMs?: number } = {}
): Promise<HazardModelResult | null> {
  if (!mlUrl || obs.provenance.isDemo) return null;
  const n = (v: number | undefined) => v ?? null;
  try {
    const res = await fetch(`${mlUrl.replace(/\/$/, "")}/predict`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(opts.apiKey ? { "X-API-Key": opts.apiKey } : {}) },
      signal: AbortSignal.timeout(opts.timeoutMs ?? 4_000),
      body: JSON.stringify({
        lat: loc.latitude, lon: loc.longitude,
        temp_c: n(obs.temperatureC), humidity_pct: n(obs.humidityPercent), dewpoint_c: n(obs.dewPointC),
        wind_kmh: n(obs.windSpeedKmh), pressure_msl_hpa: n(obs.pressureHpa), cloud_pct: n(obs.cloudCoverPercent),
      }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const d = (await res.json()) as { model_version: string; predictions: HazardPrediction[]; missing_inputs: string[]; disclaimer: string };
    return { modelVersion: d.model_version, predictions: d.predictions, missingInputs: d.missing_inputs, disclaimer: d.disclaimer };
  } catch (err) {
    logger.warn("Hazard model unavailable", { error: (err as Error).message });
    return null;
  }
}
