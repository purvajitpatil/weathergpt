/**
 * WeatherGPT — client for the model service (ml/service.py).
 *
 * The service reads NOAA GFS itself and answers for a place. "unavailable" is a normal answer: outside a model's
 * coverage, without a fresh forecast run, or when no version is good enough to be active.
 */
import { logger } from "../logger";

export const ML_KINDS = ["rain-risk", "heavy-rain-risk", "temperature-correction", "wind-risk", "forecast-confidence", "anomaly-detection"] as const;
export type MlKind = (typeof ML_KINDS)[number];

export interface MlPrediction {
  kind: MlKind;
  status: "ok" | "unavailable";
  reason?: string;
  definition: string;
  model?: { name: string; version: string; stage: string; trained_through?: string };
  source?: { label: string; url: string; run?: string };
  generated_at: string;
  valid_until?: string;
  /** rain, heavy rain, wind: one entry for each forecast day */
  windows?: { start: string; end: string; lead_hours: number; probability: number; climatology?: number; forecast_amount?: number; unit?: string }[];
  /** temperature, confidence: one entry for each forecast hour */
  hours?: Record<string, number | string | null>[];
  anomaly?: Record<string, number | string | boolean | null>;
  skill?: Record<string, number | string | null>;
  drivers?: { feature: string; value: number | null; effect: "raises" | "lowers"; contribution: number }[];
  notes?: string[];
}

export interface MlOptions { url?: string; apiKey?: string; timeoutMs?: number }

async function call<T>(o: MlOptions, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${o.url!.replace(/\/$/, "")}${path}`, {
    method: body ? "POST" : "GET", signal: AbortSignal.timeout(o.timeoutMs ?? 20_000),
    headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(o.apiKey ? { "X-API-Key": o.apiKey } : {}) }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as T;
}

const unavailable = (kind: MlKind, reason: string): MlPrediction => ({ kind, status: "unavailable", reason, definition: "", generated_at: new Date().toISOString() });

/** Predictions for one place. Never throws: a service that is down gives "unavailable" for each kind. */
export async function predict(o: MlOptions, at: { latitude: number; longitude: number; elevationM?: number }, kinds: readonly MlKind[] = ML_KINDS): Promise<MlPrediction[]> {
  if (!o.url) return kinds.map((k) => unavailable(k, "No model service is configured on this server."));
  try {
    const r = await call<{ predictions: MlPrediction[] }>(o, "/v1/predict", { latitude: at.latitude, longitude: at.longitude, elevation_m: at.elevationM !== undefined && at.elevationM >= -450 && at.elevationM <= 9000 ? at.elevationM : null, kinds });
    return kinds.map((k) => r.predictions.find((p) => p.kind === k) ?? unavailable(k, "The model service gave no answer for this."));
  } catch (err) {
    logger.warn("Model service unavailable", { error: (err as Error).message });
    return kinds.map((k) => unavailable(k, "The model service did not answer. It may be starting up."));
  }
}

export const mlModels = (o: MlOptions) => call<{ models: Record<string, unknown>[] }>(o, "/v1/models");
export const mlModel = (o: MlOptions, id: string) => call<Record<string, unknown>>(o, `/v1/models/${encodeURIComponent(id)}`);
export const mlHealth = (o: MlOptions) => call<Record<string, unknown>>(o, "/health");
