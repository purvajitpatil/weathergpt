/** WeatherGPT — the trained models: predictions for a place, and what is known about each model. */
import { Router } from "express";
import { z } from "zod";
import { handler, HttpError } from "../middleware/http";
import { ML_KINDS, mlHealth, mlModel, mlModels } from "../services/mlClient";
import { ok, parse, placeInput, resolvePlaceInput, type RouteDeps } from "./shared";

export function mlRoutes({ cfg, engine, intel, cache }: RouteDeps): Router {
  const r = Router();
  const service = { url: cfg.mlInferenceUrl, apiKey: cfg.mlApiKey, timeoutMs: 8_000 };
  const read = async <T>(key: string, load: () => Promise<T>): Promise<T> => {
    if (!service.url) throw new HttpError(503, "ml_not_configured", "No model service is configured on this server.");
    try {
      const known = await cache.get<T>(`ml:${key}`);
      if (known) return known;
      const value = await load();
      await cache.set(`ml:${key}`, value, 300);
      return value;
    } catch (err) {
      if ((err as Error).message === "HTTP 404") throw new HttpError(404, "model_not_found", "No model with this id.");
      throw new HttpError(503, "ml_unavailable", "The model service did not answer. On the free host it may be starting up.");
    }
  };
  for (const kind of ML_KINDS) {
    r.post(`/ml/${kind}`, handler(async (req, res) => {
      const { location } = parse(z.object({ location: placeInput }).strict(), req.body);
      const place = await resolvePlaceInput(engine, location);
      // "unavailable" is an answer too: it says why there is no prediction for this place.
      res.json(ok({ location: place, prediction: (await intel.ml(place, [kind]))[0] }));
    }));
  }
  r.get("/ml/models", handler(async (_req, res) => { res.json(ok(await read("models", () => mlModels(service)))); }));
  r.get("/ml/models/:id", handler(async (req, res) => {
    const id = parse(z.string().regex(/^[a-z0-9@._-]{1,80}$/i), req.params.id, "invalid_id");
    res.json(ok(await read(`model:${id}`, () => mlModel(service, id))));
  }));
  r.get("/ml/health", handler(async (_req, res) => {
    if (!service.url) return void res.json(ok({ configured: false, reachable: false }));
    try {
      res.json(ok({ configured: true, reachable: true, ...(await mlHealth(service)) }));
    } catch {
      res.status(503).json(ok({ configured: true, reachable: false }));
    }
  }));
  return r;
}
