/**
 * The assistant's and the models' services sleep after 15 quiet minutes on the free host. Requests from our own server
 * do not start them again: the host answers those with 502 at once. A request from outside does, so the website sends
 * one through its own address (/wake in vercel.json), and only when somebody needs the service.
 */
export type Service = "ai" | "models";

const PATIENCE_MS = 100_000;
const AGAIN_MS = 5 * 60_000;
const calls = new Map<Service, { at: number; done: Promise<boolean> }>();
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function knock(service: Service): Promise<boolean> {
  const end = Date.now() + PATIENCE_MS;
  while (Date.now() < end) {
    try {
      const res = await fetch(`/wake/${service}`, { cache: "no-store", signal: AbortSignal.timeout(PATIENCE_MS) });
      // Where nothing sleeps, such as a server of one's own, the address does not exist.
      if (res.ok) return !!res.headers.get("content-type")?.includes("json");
      if (res.status === 404) return false;
    } catch { /* offline, or still starting */ }
    await pause(5_000);
  }
  return false;
}

/** Starts a sleeping service. True once it answers. Shared, and tried at most once in five minutes. */
export function wake(service: Service): Promise<boolean> {
  const known = calls.get(service);
  if (known && Date.now() - known.at < AGAIN_MS) return known.done;
  const done = knock(service);
  calls.set(service, { at: Date.now(), done });
  return done;
}

/** Which service an answer from our server was missing, if any. */
export function asleep(data: unknown, code?: string): Service | null {
  if (code === "ml_unavailable") return "models";
  if (code === "ai_service_unavailable") return "ai";
  const d = data as { modelStatus?: string; ai?: { configured?: boolean; reachable?: boolean } } | null | undefined;
  if (d?.modelStatus === "UNAVAILABLE") return "models";
  return d?.ai?.configured && d.ai.reachable === false ? "ai" : null;
}
