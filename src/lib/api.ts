/** WeatherGPT — API client. Errors are thrown with their code; nothing is ever filled in. */
import { settings } from "./store";

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public data?: unknown) {
    super(message);
  }
}
export interface Answer<T> {
  data: T;
  /** set when the service worker answered from its saved copy: when that copy was fetched */
  savedAt?: string;
}

const TOKEN = "weathergpt:session";
const read = (): { token: string; until: number } | null => {
  try {
    return JSON.parse(localStorage.getItem(TOKEN) ?? "null");
  } catch {
    return null;
  }
};
export const hasSession = () => (read()?.until ?? 0) > Date.now();
export const dropSession = () => localStorage.removeItem(TOKEN);

async function request<T>(method: string, path: string, body?: unknown, signal?: AbortSignal, token?: string): Promise<Answer<T>> {
  let res: Response;
  try {
    res = await fetch(`/api/v1${path}`, {
      method, signal,
      // Tells the service worker not to keep answers about places on this device.
      cache: settings().rememberPlaces ? "default" : "no-store",
      headers: { ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (err) {
    if ((err as Error).name === "AbortError") throw err;
    throw new ApiError(0, "offline", "You are offline, or the server cannot be reached.");
  }
  const json = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, json?.error?.code ?? "error", json?.error?.message ?? `The server answered with status ${res.status}.`, json?.data);
  return { data: json.data as T, savedAt: res.headers.get("X-Saved-At") ?? undefined };
}

export const get = <T>(path: string, signal?: AbortSignal) => request<T>("GET", path, undefined, signal);
export const post = async <T>(path: string, body: unknown) => (await request<T>("POST", path, body)).data;

let starting: Promise<string> | null = null;
/** An anonymous id from the server. It only exists once a private feature is used. */
async function session(): Promise<string> {
  const known = read();
  if (known && known.until - Date.now() > 7 * 86_400_000) return known.token;
  starting ??= request<{ token: string; expiresInSeconds: number }>("POST", "/auth/session", {}, undefined, known && known.until > Date.now() ? known.token : undefined)
    .then(({ data }) => {
      localStorage.setItem(TOKEN, JSON.stringify({ token: data.token, until: Date.now() + data.expiresInSeconds * 1000 }));
      return data.token;
    })
    .finally(() => { starting = null; });
  return starting;
}

/** A request on behalf of this browser's private session. */
export async function own<T>(method: "GET" | "POST" | "PUT" | "DELETE", path: string, body?: unknown): Promise<T> {
  try {
    return (await request<T>(method, path, body, undefined, await session())).data;
  } catch (err) {
    // The server's signing key changed: start again once.
    if (!(err instanceof ApiError) || err.status !== 401) throw err;
    dropSession();
    return (await request<T>(method, path, body, undefined, await session())).data;
  }
}

/** About 100 m: enough for weather, and it keeps the exact position on the device. */
export const at = (l: { latitude: number; longitude: number }) => `lat=${l.latitude.toFixed(3)}&lon=${l.longitude.toFixed(3)}`;
