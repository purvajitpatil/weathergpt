/** WeatherGPT — request id, logging, CORS, rate limits, headers and error output for the API. */
import type { NextFunction, Request, Response } from "express";
import type { AppConfig } from "../config";
import type { CacheService } from "../cache";
import { logger, newRequestId } from "../logger";
import { metricsCollector } from "../metrics";
import type { ResolvedLocation } from "../core/models";

export class HttpError extends Error {
  constructor(public status: number, public code: string, message: string, public data?: unknown) {
    super(message);
  }
}
export const ambiguous = (place: string, candidates: ResolvedLocation[]) =>
  new HttpError(409, "location_ambiguous", `Several places are called "${place}". Choose one and send its coordinates.`, { candidates });

/** When somebody last used the API. Health checks and our own services do not count. */
export let lastVisitAt = Date.now();

export function requestContext(req: Request, res: Response, next: NextFunction): void {
  const given = req.header("x-request-id");
  const id = given && /^[\w-]{1,64}$/.test(given) ? given : newRequestId();
  res.locals.requestId = id;
  res.setHeader("X-Request-Id", id);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Cache-Control", "no-store");
  res.removeHeader("X-Powered-By");
  const start = Date.now();
  if (!/^\/(health|ready|metrics|internal)/.test(req.path)) lastVisitAt = start;
  // How many addresses the proxies in front reported. TRUST_PROXY must match it; the addresses are not logged.
  const forwards = (req.header("x-forwarded-for") ?? "").split(",").filter(Boolean).length;
  res.on("finish", () => {
    const durationMs = Date.now() - start;
    metricsCollector.recordRequest(res.statusCode, durationMs);
    // The path only: query strings hold places and coordinates.
    logger.info("http", { requestId: id, endpoint: `${req.method} ${req.path}`, status: res.statusCode, durationMs, forwards });
  });
  next();
}

/** Only listed origins may read responses. With none listed, only the app's own origin can. */
export function cors(cfg: AppConfig) {
  return (req: Request, res: Response, next: NextFunction) => {
    const origin = req.header("origin");
    res.setHeader("Vary", "Origin");
    if (origin && cfg.corsOrigins.includes(origin)) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Access-Control-Allow-Headers", "Content-Type, X-Request-Id, Authorization");
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
    }
    if (req.method === "OPTIONS") {
      res.sendStatus(204);
      return;
    }
    next();
  };
}

/** `req.ip` honours Express's trust-proxy setting, so a client cannot pick its own identity with a header. */
export function rateLimit(cache: CacheService, scope: string, max: number, windowMs: number, who: (req: Request) => string | undefined = (req) => req.ip) {
  const seconds = Math.ceil(windowMs / 1000);
  return async (req: Request, res: Response, next: NextFunction) => {
    const count = await cache.incr(cache.key.rate(scope, who(req) ?? "unknown"), seconds);
    res.setHeader("X-RateLimit-Limit", String(max));
    res.setHeader("X-RateLimit-Remaining", String(Math.max(0, max - count)));
    if (count > max) {
      res.setHeader("Retry-After", String(seconds));
      next(new HttpError(429, "rate_limited", "Too many requests. Try again shortly."));
      return;
    }
    next();
  };
}

/**
 * With the website on another host, visitors arrive through one proxy more than somebody who calls this server
 * directly, and that person could put an invented address in the extra place. This is the address that connected to
 * our own host's proxy, which cannot be invented. It gets a second, wider limit, as the website's visitors share it.
 */
export const connectingAddress = (trustProxy: number) => (req: Request): string | undefined =>
  (req.header("x-forwarded-for") ?? "").split(",").map((s) => s.trim()).filter(Boolean).at(-Math.max(1, trustProxy - 1)) ?? req.ip;

export const handler = (fn: (req: Request, res: Response) => Promise<unknown>) => (req: Request, res: Response, next: NextFunction) => {
  fn(req, res).catch(next);
};

export function errorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction): void {
  const requestId = res.locals.requestId as string | undefined;
  if (res.headersSent) {
    res.end();
    return;
  }
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: { code: err.code, message: err.message, requestId }, ...(err.data !== undefined ? { data: err.data } : {}) });
    return;
  }
  const status = (err as { status?: number }).status;
  if (status === 400 || status === 413) {
    res.status(status).json({ error: { code: "invalid_body", message: status === 413 ? "The request is too large." : "The request body is not valid JSON.", requestId } });
    return;
  }
  logger.error("api_error", { requestId, error: err instanceof Error ? err.message : String(err) });
  res.status(500).json({ error: { code: "internal", message: "Internal server error", requestId } });
}
