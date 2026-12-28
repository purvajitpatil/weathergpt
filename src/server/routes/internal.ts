/**
 * WeatherGPT — routes for our own services, not for browsers.
 *
 * /internal/understand and /internal/tool are called by the AI service with the shared key and a run token.
 * /internal/tick is called by a schedule. It does the recurring work while the free server would otherwise be asleep.
 */
import { Router, type Request } from "express";
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from "jose";
import { z } from "zod";
import type { AppConfig } from "../config";
import { extractBearerToken } from "../middleware/auth";
import { handler, HttpError, rateLimit } from "../middleware/http";
import { sameSecret, verifyRunToken, type RunClaims } from "../agent/runToken";
import { RunError } from "../agent/runs";
import { ok, parse, type RouteDeps } from "./shared";

const GITHUB = "https://token.actions.githubusercontent.com";

/**
 * GitHub signs a token for each workflow run that says which repository and branch it belongs to. So the schedule
 * needs no stored secret, and a fork cannot use it.
 */
export async function isOurSchedule(token: string, cfg: Pick<AppConfig, "scheduleRepository" | "scheduleRef">, keys: JWTVerifyGetKey): Promise<boolean> {
  if (!cfg.scheduleRepository) return false;
  try {
    const { payload } = await jwtVerify(token, keys, { issuer: GITHUB, audience: "weathergpt-schedule", algorithms: ["RS256"] });
    return payload.repository === cfg.scheduleRepository && payload.ref === cfg.scheduleRef && ["schedule", "workflow_dispatch"].includes(String(payload.event_name));
  } catch {
    return false;
  }
}

export function internalRoutes({ cfg, cache, alerts, notifications, runs, worker, agents }: RouteDeps): Router {
  const r = Router();
  const keys = createRemoteJWKSet(new URL(`${GITHUB}/.well-known/jwks`), { timeoutDuration: 8_000 });
  const claims = (req: Request): RunClaims => {
    if (!cfg.aiServiceKey || !sameSecret(req.header("x-service-key"), cfg.aiServiceKey)) throw new HttpError(401, "unauthorized", "Missing or wrong service key.");
    const c = verifyRunToken(req.header("x-run-token"), cfg.aiServiceKey);
    if (!c) throw new HttpError(401, "invalid_run_token", "The run token is not valid.");
    return c;
  };
  const guarded = async <T>(work: Promise<T>): Promise<T> => {
    try {
      return await work;
    } catch (err) {
      if (err instanceof RunError) throw new HttpError(404, err.code, err.message);
      throw err;
    }
  };
  r.use("/internal", rateLimit(cache, "internal", 600, 60_000));
  r.post("/internal/understand", handler(async (req, res) => { res.json(ok(await guarded(runs.understand(claims(req))))); }));
  r.post("/internal/tool", handler(async (req, res) => {
    const c = claims(req);
    const body = parse(z.object({ name: z.string().max(60), arguments: z.unknown() }).strict(), req.body);
    res.json(ok(await guarded(runs.tool(c, body.name, body.arguments ?? {}))));
  }));

  r.post("/internal/tick", handler(async (req, res) => {
    const token = extractBearerToken(req) ?? "";
    if (!(cfg.scheduleKey && sameSecret(token, cfg.scheduleKey)) && !(await isOurSchedule(token, cfg, keys))) throw new HttpError(401, "unauthorized", "Only the schedule may call this.");
    const step = async <T>(name: string, work: () => Promise<T>) => {
      try {
        return { name, ok: true, result: await work() };
      } catch (err) {
        return { name, ok: false, error: (err as Error).name };
      }
    };
    // Warnings first: rules and tasks look at them.
    const steps = [await step("warnings", async () => void (await alerts.ingest())), await step("notifications", async () => void (await notifications.run())), await step("monitoring", () => worker.runDue()), await step("interrupted", () => agents.markInterrupted())];
    res.status(steps.every((s) => s.ok) ? 200 : 500).json(ok({ steps, persistent: agents.persistent }));
  }));
  return r;
}
