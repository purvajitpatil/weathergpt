/**
 * WeatherGPT — what an agent run may do.
 *
 * Node signs a short-lived token for each run. The AI service passes it back with every tool call. It names the
 * session, the execution and the scopes, so neither the model nor the AI service can act for somebody else.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import type { Scope } from "./tools";

export interface RunClaims { run: string; sub: string; scopes: Scope[]; exp: number }
const TTL_S = 10 * 60;

const sign = (payload: string, key: string) => createHmac("sha256", key).update(`run:${payload}`).digest();

export function issueRunToken(c: Omit<RunClaims, "exp">, key: string, now = Date.now()): string {
  const payload = Buffer.from(JSON.stringify({ ...c, exp: Math.floor(now / 1000) + TTL_S })).toString("base64url");
  return `${payload}.${sign(payload, key).toString("base64url")}`;
}

export function verifyRunToken(token: string | undefined, key: string, now = Date.now()): RunClaims | null {
  const [payload, mac, extra] = (token ?? "").split(".");
  if (!payload || !mac || extra !== undefined || !key) return null;
  const [a, b] = [Buffer.from(mac, "base64url"), sign(payload, key)];
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const c = JSON.parse(Buffer.from(payload, "base64url").toString()) as RunClaims;
    return c.run && c.sub && Array.isArray(c.scopes) && c.exp > now / 1000 ? c : null;
  } catch {
    return null;
  }
}
/** Compares two secrets without telling how much of them matches. */
export const sameSecret = (a: string | undefined, b: string | undefined): boolean => {
  if (!a || !b) return false;
  const [x, y] = [Buffer.from(a), Buffer.from(b)];
  return x.length === y.length && timingSafeEqual(x, y);
};
