/** WeatherGPT — what the route files share: dependencies, place input and response shape. */
import type { Request } from "express";
import { z } from "zod";
import type { AppConfig } from "../config";
import type { CacheService } from "../cache";
import type { WeatherGPTEngine } from "../engine";
import type { LLMGateway } from "../gateway/llmGateway";
import type { AlertService } from "../services/alertsService";
import type { Intelligence } from "../services/intelligence";
import type { ConversationStore } from "../services/conversationStore";
import type { SessionStore } from "../services/sessionStore";
import type { NotificationService } from "../services/notifications";
import type { AgentStore } from "../agent/taskStore";
import type { AgentRuns } from "../agent/runs";
import type { MonitoringWorker } from "../agent/worker";
import type { SessionClaims } from "../middleware/auth";
import type { ResolvedLocation } from "../core/models";
import { UnavailableError } from "../services/intelligence";
import { getRegistry } from "../providers";
import { ambiguous, HttpError } from "../middleware/http";

export interface RouteDeps {
  cfg: AppConfig;
  engine: WeatherGPTEngine;
  alerts: AlertService;
  cache: CacheService;
  llm: LLMGateway | null;
  intel: Intelligence;
  conversations: ConversationStore;
  store: SessionStore;
  notifications: NotificationService;
  agents: AgentStore;
  runs: AgentRuns;
  worker: MonitoringWorker;
}

export const meta = () => ({ mode: getRegistry().mode, retrievedAt: new Date().toISOString() });
export const ok = <T>(data: T) => ({ data, meta: meta() });

export function parse<S extends z.ZodType>(schema: S, input: unknown, code = "invalid_request"): z.infer<S> {
  const r = schema.safeParse(input);
  if (r.success) return r.data;
  const issue = r.error.issues[0];
  throw new HttpError(400, code, issue?.path.length ? `${issue.path.join(".")}: ${issue.message}` : issue?.message ?? "Invalid request.");
}

export const latitude = z.coerce.number().min(-90).max(90);
export const longitude = z.coerce.number().min(-180).max(180);
/** A place name, or the coordinates of a place the person already chose. */
export const placeInput = z.union([
  z.string().trim().min(1).max(200),
  z.object({ latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180), name: z.string().max(200).optional() }),
]);
export type PlaceInput = z.infer<typeof placeInput>;

export async function resolvePlaceInput(engine: WeatherGPTEngine, input: PlaceInput): Promise<ResolvedLocation> {
  if (typeof input !== "string") {
    const found = await engine.locationService.describe(input.latitude, input.longitude);
    // Keep the name the person chose: the nearest address may be a part of that city.
    if (!input.name || input.name === found.name) return found;
    return { ...found, name: input.name, fullLabel: [...new Set([input.name, found.state, found.country])].filter(Boolean).join(", ") };
  }
  const r = await engine.locationService.resolveDetailed(input);
  if (r.status === "resolved") return r.location;
  if (r.status === "ambiguous") throw ambiguous(input, r.candidates);
  if (r.status === "unavailable") throw new HttpError(503, "geocoding_unavailable", "Place search is not available right now. Try again, or use coordinates.");
  throw new HttpError(400, "location_unresolved", "No place with that name was found.");
}

/** Reads `?lat=&lon=` or `?location=`. There is no default place. */
export async function placeFromQuery(engine: WeatherGPTEngine, req: Request): Promise<ResolvedLocation> {
  const { lat, lon, location } = req.query;
  if (lat !== undefined || lon !== undefined) {
    const p = parse(z.object({ lat: latitude, lon: longitude }), lat === "" || lon === "" ? {} : { lat, lon }, "invalid_coordinates");
    return engine.locationService.describe(p.lat, p.lon);
  }
  if (typeof location === "string" && location.trim()) return resolvePlaceInput(engine, location.trim().slice(0, 200));
  throw new HttpError(400, "missing_location", "Provide ?location= or ?lat= and ?lon=.");
}

export const sessionOf = (req: Request): string | undefined => (req as unknown as { session?: SessionClaims }).session?.sub;

export function needSession(req: Request): string {
  const id = sessionOf(req);
  if (!id) throw new HttpError(401, "unauthorized", "Start a session with POST /auth/session and send its token.");
  return id;
}

/** Turns "this source is down" into 503 with the UNAVAILABLE state, never an empty success. */
export async function orUnavailable<T>(load: Promise<T>, extra: Record<string, unknown> = {}): Promise<T> {
  try {
    return await load;
  } catch (err) {
    const body = { dataStatus: "UNAVAILABLE", ...extra };
    if (err instanceof UnavailableError) throw new HttpError(503, err.code, err.message, body);
    if ((err as Error).name === "ProviderError") throw new HttpError(503, "provider_unavailable", "The data source did not answer. Nothing was made up in its place.", body);
    throw err;
  }
}
