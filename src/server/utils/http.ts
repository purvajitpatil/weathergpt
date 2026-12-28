/**
 * WeatherGPT — Resilient outbound HTTP.
 *
 * One `fetch`-compatible function shared by every provider, adding per-host:
 *   - a circuit breaker (stop hammering a host that is down),
 *   - bounded retries with jittered backoff for 5xx / network errors,
 *   - 429 handling: never retried, the host is rested for Retry-After or a cooldown,
 *   - health counters that /providers/health and the UI can show.
 *
 * Timeouts stay with the caller through `init.signal`.
 */
import { providerError } from "../providers/types";
import { logger } from "../logger";

export type HostState = "closed" | "open" | "half-open";

export interface HostHealth {
  host: string;
  state: HostState;
  requests: number;
  failures: number;
  consecutiveFailures: number;
  avgLatencyMs?: number;
  lastSuccessAt?: string;
  lastFailureAt?: string;
  lastError?: string;
  retryAt?: string;
}

interface HostRecord extends Omit<HostHealth, "state" | "retryAt"> {
  openUntil: number;
}

const FAILURE_THRESHOLD = 5;
const OPEN_MS = 60_000;
const RATE_LIMIT_MS = 5 * 60_000;
const DAILY_LIMIT_MS = 30 * 60_000;
const MAX_RETRIES = 2;

const isTimeout = (e: Error) => e.name === "AbortError" || e.name === "TimeoutError";

const hosts = new Map<string, HostRecord>();

function record(host: string): HostRecord {
  let h = hosts.get(host);
  if (!h) {
    h = { host, requests: 0, failures: 0, consecutiveFailures: 0, openUntil: 0 };
    hosts.set(host, h);
  }
  return h;
}

function fail(h: HostRecord, error: string, openMs?: number): void {
  h.failures += 1;
  h.consecutiveFailures += 1;
  h.lastFailureAt = new Date().toISOString();
  h.lastError = error;
  const rest = openMs ?? (h.consecutiveFailures >= FAILURE_THRESHOLD ? OPEN_MS : 0);
  if (rest > 0) {
    h.openUntil = Date.now() + rest;
    logger.warn("Provider host rested", { host: h.host, error, restSeconds: Math.round(rest / 1000) });
  }
}

/** Identifying but impersonal. Operators should set OUTBOUND_USER_AGENT with a contact address. */
export function userAgent(): string {
  const site = process.env.RENDER_EXTERNAL_URL; // set by Render
  return process.env.OUTBOUND_USER_AGENT || (site ? `WeatherGPT/3.0 (+${site})` : "WeatherGPT/3.0 (global-weather-intelligence)");
}

const pause = (ms: number, signal?: AbortSignal | null) =>
  new Promise<void>((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(t);
      reject(Object.assign(new Error("Aborted"), { name: "AbortError" }));
    }, { once: true });
  });

async function rateLimitRest(res: Response): Promise<number> {
  const header = Number(res.headers.get("retry-after"));
  if (Number.isFinite(header) && header > 0) return Math.min(header * 1000, 60 * 60_000);
  const body = await res.clone().text().catch(() => "");
  return /daily/i.test(body) ? DAILY_LIMIT_MS : RATE_LIMIT_MS;
}

export const resilientFetch: typeof fetch = async (input, init) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  const host = new URL(url).host;
  const h = record(host);
  if (h.openUntil > Date.now()) {
    throw providerError(host, `${host} is resting after repeated failures (${h.lastError ?? "unavailable"})`, { retryable: true });
  }
  const headers = new Headers(init?.headers);
  headers.set("User-Agent", userAgent());
  const retryable = !init?.method || init.method === "GET";

  for (let attempt = 0; ; attempt++) {
    const started = Date.now();
    h.requests += 1;
    try {
      const res = await globalThis.fetch(input, { ...init, headers });
      if (res.status === 429) {
        fail(h, "HTTP 429 rate limited", await rateLimitRest(res));
        return res;
      }
      if (res.status >= 500) {
        fail(h, `HTTP ${res.status}`);
        if (retryable && attempt < MAX_RETRIES && h.openUntil <= Date.now()) {
          await pause(200 * 2 ** attempt + Math.random() * 100, init?.signal);
          continue;
        }
        return res;
      }
      // Any other answer means the host itself is healthy.
      const ms = Date.now() - started;
      h.avgLatencyMs = h.avgLatencyMs === undefined ? ms : Math.round(h.avgLatencyMs * 0.8 + ms * 0.2);
      h.consecutiveFailures = 0;
      h.openUntil = 0;
      h.lastSuccessAt = new Date().toISOString();
      return res;
    } catch (err) {
      const e = err as Error;
      fail(h, isTimeout(e) ? "timeout" : e.message);
      if (isTimeout(e) || !retryable || attempt >= MAX_RETRIES || h.openUntil > Date.now()) throw err;
      await pause(200 * 2 ** attempt + Math.random() * 100, init?.signal);
    }
  }
};

export function hostHealth(): HostHealth[] {
  const now = Date.now();
  return [...hosts.values()].map(({ openUntil, ...h }) => ({
    ...h,
    state: openUntil > now ? "open" : openUntil > 0 ? "half-open" : "closed",
    retryAt: openUntil > now ? new Date(openUntil).toISOString() : undefined,
  }));
}

/** @internal for tests */
export function resetHostHealth(): void {
  hosts.clear();
}

/** GET JSON with a timeout; every failure becomes a ProviderError. */
export async function getJson<T>(
  provider: string,
  url: string,
  opts: { timeoutMs?: number; headers?: Record<string, string>; fetchImpl?: typeof fetch } = {}
): Promise<T> {
  const res = await getResponse(provider, url, opts);
  try {
    return (await res.json()) as T;
  } catch (err) {
    throw providerError(provider, `${provider} returned malformed JSON`, { retryable: false, cause: err });
  }
}

export async function getResponse(
  provider: string,
  url: string,
  opts: { timeoutMs?: number; headers?: Record<string, string>; fetchImpl?: typeof fetch } = {}
): Promise<Response> {
  const timeoutMs = opts.timeoutMs ?? 10_000;
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    const res = await (opts.fetchImpl ?? resilientFetch)(url, { signal, headers: { Accept: "application/json", ...opts.headers } });
    if (!res.ok) {
      throw providerError(provider, `${provider} returned HTTP ${res.status}`, {
        status: res.status,
        retryable: res.status >= 500 || res.status === 429,
      });
    }
    return res;
  } catch (err) {
    const e = err as Error;
    if (e.name === "ProviderError") throw err;
    const timedOut = isTimeout(e);
    throw providerError(provider, timedOut ? `${provider} timed out after ${timeoutMs}ms` : `${provider} request failed: ${e.message}`, {
      retryable: true,
      cause: err,
    });
  }
}
