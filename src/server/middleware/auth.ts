/**
 * WeatherGPT — Lightweight HMAC-SHA256 Session & Admin Auth Middleware.
 *
 * Uses Node built-in crypto (zero extra dependencies).
 * - Public weather endpoints remain accessible without login.
 * - Session tokens track conversation history & preferences.
 * - Admin routes require either ADMIN_API_KEY (X-API-Key / Bearer) or an admin-role token.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Request, Response, NextFunction } from "express";
import { logger } from "../logger";

export type UserRole = "user" | "admin";

export interface SessionClaims {
  sub: string;
  role: UserRole;
  iat: number;
  exp: number;
}

const EPHEMERAL_DEV_SECRET = randomBytes(32).toString("hex");
let warnedEphemeral = false;

function getSecret(): string {
  const configured = process.env.SESSION_SECRET;
  if (configured && configured.length >= 16) return configured;
  if (!warnedEphemeral) {
    warnedEphemeral = true;
    logger.warn("SESSION_SECRET not set — using ephemeral per-process session secret");
  }
  return EPHEMERAL_DEV_SECRET;
}

function base64UrlEncode(input: string | Buffer): string {
  return Buffer.from(input).toString("base64url");
}

function base64UrlDecode(input: string): string {
  return Buffer.from(input, "base64url").toString("utf8");
}

export function issueSessionToken(sessionId: string, role: UserRole = "user", ttlSeconds = 86_400 * 7): string {
  const now = Math.floor(Date.now() / 1000);
  const claims: SessionClaims = {
    sub: sessionId,
    role,
    iat: now,
    exp: now + ttlSeconds,
  };
  const payload = base64UrlEncode(JSON.stringify(claims));
  const sig = createHmac("sha256", getSecret()).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

export function verifySessionToken(token: string): SessionClaims | null {
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  if (!payload || !sig) return null;

  const expectedSig = createHmac("sha256", getSecret()).update(payload).digest("base64url");
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }

  try {
    const claims = JSON.parse(base64UrlDecode(payload)) as SessionClaims;
    const now = Math.floor(Date.now() / 1000);
    if (typeof claims.exp !== "number" || claims.exp < now) return null;
    if (!claims.sub || (claims.role !== "user" && claims.role !== "admin")) return null;
    return claims;
  } catch {
    return null;
  }
}

export function extractBearerToken(req: Request): string | undefined {
  const auth = req.header("authorization");
  if (!auth) return undefined;
  const match = auth.match(/^Bearer\s+(.+)$/i);
  return match?.[1]?.trim();
}

export function attachOptionalSession(req: Request, _res: Response, next: NextFunction): void {
  const token = extractBearerToken(req);
  if (token) {
    const claims = verifySessionToken(token);
    if (claims) {
      (req as unknown as { session?: SessionClaims }).session = claims;
    }
  }
  next();
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const token = extractBearerToken(req);
  if (!token) {
    res.status(401).json({ error: { code: "unauthorized", message: "Missing Bearer session token." } });
    return;
  }
  const claims = verifySessionToken(token);
  if (!claims) {
    res.status(401).json({ error: { code: "invalid_token", message: "Session token is invalid or expired." } });
    return;
  }
  (req as unknown as { session?: SessionClaims }).session = claims;
  next();
}

export function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  const adminKey = process.env.ADMIN_API_KEY;
  const providedKey = req.header("x-api-key") || extractBearerToken(req);
  if (adminKey && providedKey) {
    const a = Buffer.from(adminKey);
    const b = Buffer.from(providedKey);
    if (a.length === b.length && timingSafeEqual(a, b)) {
      (req as unknown as { session?: SessionClaims }).session = {
        sub: "admin-api-key",
        role: "admin",
        iat: Math.floor(Date.now() / 1000),
        exp: Math.floor(Date.now() / 1000) + 3600,
      };
      next();
      return;
    }
  }

  const token = extractBearerToken(req);
  const claims = token ? verifySessionToken(token) : null;
  if (!claims) {
    res.status(401).json({ error: { code: "unauthorized", message: "Admin authentication required." } });
    return;
  }
  if (claims.role !== "admin") {
    res.status(403).json({ error: { code: "forbidden", message: "Admin role required." } });
    return;
  }
  (req as unknown as { session?: SessionClaims }).session = claims;
  next();
}
