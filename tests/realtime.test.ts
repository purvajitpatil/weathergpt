/**
 * WeatherGPT — Realtime WebSocket Service Unit Tests.
 *
 * Boots a real HTTP+WS server, connects clients, verifies:
 * 1. Welcome/mode event on connect
 * 2. Subscribe ack with weather_update
 * 3. Broadcast only to subscribers of a location
 * 4. Alerts broadcast to subscribers
 * 5. Unknown message type → error event
 */
import { describe, it, expect, afterEach } from "vitest";
import { createServer } from "http";
import { WebSocket } from "ws";
import type { AddressInfo } from "net";
import { RealtimeServer } from "../src/server/services/realtimeService";
import { CacheService } from "../src/server/cache";

interface Harness {
  port: number;
  realtime: RealtimeServer;
  close: () => Promise<void>;
}

let harness: Harness | null = null;
const clients: WebSocket[] = [];

function track(ws: WebSocket) { clients.push(ws); return ws; }

afterEach(async () => {
  for (const c of clients) if (c.readyState === WebSocket.OPEN) c.close();
  clients.length = 0;
  if (harness) { await harness.close(); harness = null; }
});

async function boot(): Promise<Harness> {
  const cache = new CacheService();
  const httpServer = createServer();
  const realtime = new RealtimeServer(httpServer, {
    cache,
    engine: {} as any,
    alerts: {} as any,
  });
  await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
  realtime.start();
  const port = (httpServer.address() as AddressInfo).port;
  harness = {
    port,
    realtime,
    close: () => new Promise<void>((r) => { realtime.stop(); httpServer.close(() => r()); }),
  };
  return harness;
}

function waitForOpen(ws: WebSocket, timeoutMs = 3000): Promise<void> {
  return new Promise((resolve, reject) => {
    if (ws.readyState === WebSocket.OPEN) return resolve();
    const t = setTimeout(() => reject(new Error("WS connect timeout")), timeoutMs);
    ws.once("open", () => { clearTimeout(t); resolve(); });
    ws.once("error", (e) => { clearTimeout(t); reject(e); });
  });
}

/** Collects all messages from a WS. Call before waitForOpen so no welcome msg is missed. */
function collectMessages(ws: WebSocket): any[] {
  const msgs: any[] = [];
  ws.on("message", (raw: Buffer) => {
    try { msgs.push(JSON.parse(String(raw))); } catch { /* ignore */ }
  });
  return msgs;
}

function findMessage(msgs: any[], predicate: (p: any) => boolean): any | undefined {
  return msgs.find(predicate);
}

function waitForNewMessage(ws: WebSocket, predicate: (p: any) => boolean, timeoutMs = 3000): Promise<any> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("WS message timeout")), timeoutMs);
    const onMessage = (raw: Buffer) => {
      try { const p = JSON.parse(String(raw)); if (predicate(p)) { clearTimeout(timer); ws.off("message", onMessage); resolve(p); } }
      catch { /* ignore malformed */ }
    };
    ws.on("message", onMessage);
  });
}

describe("RealtimeServer", () => {
  it("connects and receives a mode event", async () => {
    const h = await boot();
    const ws = track(new WebSocket(`ws://127.0.0.1:${h.port}/api/v1/realtime`));
    const msgs = collectMessages(ws);
    await waitForOpen(ws);

    const welcome = findMessage(msgs, (p) => p.type === "mode_change") ||
      await waitForNewMessage(ws, (p) => p.type === "mode_change");
    expect(welcome.type).toBe("mode_change");
  });

  it("acknowledges a subscription with weather_update", async () => {
    const h = await boot();
    const ws = track(new WebSocket(`ws://127.0.0.1:${h.port}/api/v1/realtime`));
    const msgs = collectMessages(ws);
    await waitForOpen(ws);

    // Consume welcome
    findMessage(msgs, (p) => p.type === "mode_change");

    ws.send(JSON.stringify({ type: "subscribe", location: "Pune" }));
    const ack = findMessage(msgs, (p) => p.type === "weather_update" && p.location === "Pune") ||
      await waitForNewMessage(ws, (p) => p.type === "weather_update" && p.location === "Pune");
    expect(ack.data.subscribed).toBe(true);
  });

  it("broadcasts weather_update only to subscribers", async () => {
    const h = await boot();
    const a = track(new WebSocket(`ws://127.0.0.1:${h.port}/api/v1/realtime`));
    const b = track(new WebSocket(`ws://127.0.0.1:${h.port}/api/v1/realtime`));
    const aMsgs = collectMessages(a);
    const bMsgs = collectMessages(b);
    await waitForOpen(a); await waitForOpen(b);

    findMessage(aMsgs, (p) => p.type === "mode_change");
    findMessage(bMsgs, (p) => p.type === "mode_change");

    a.send(JSON.stringify({ type: "subscribe", location: "Pune" }));
    b.send(JSON.stringify({ type: "subscribe", location: "Mumbai" }));
    await waitForNewMessage(a, (p) => p.type === "weather_update" && p.location === "Pune");
    await waitForNewMessage(b, (p) => p.type === "weather_update" && p.location === "Mumbai");

    await h.realtime.broadcastCycle([{ location: "Pune", jobType: "weather", success: true }]);

    const received = await waitForNewMessage(a, (p) => p.type === "weather_update" && p.location === "Pune");
    expect(received.location).toBe("Pune");

    const bSeen: string[] = [];
    const listener = (raw: Buffer) => bSeen.push(String(raw));
    b.on("message", listener);
    await new Promise((r) => setTimeout(r, 400));
    b.off("message", listener);
    expect(bSeen.some((m) => m.includes('"location":"Pune"'))).toBe(false);
  });

  it("broadcasts alerts_update to subscribers", async () => {
    const h = await boot();
    const ws = track(new WebSocket(`ws://127.0.0.1:${h.port}/api/v1/realtime`));
    const msgs = collectMessages(ws);
    await waitForOpen(ws);

    findMessage(msgs, (p) => p.type === "mode_change");

    ws.send(JSON.stringify({ type: "subscribe", location: "Delhi" }));
    await waitForNewMessage(ws, (p) => p.type === "weather_update" && p.location === "Delhi");

    await h.realtime.broadcastAlerts("Delhi", [{ id: "x", title: "Test flood alert" }]);
    const msg = await waitForNewMessage(ws, (p) => p.type === "alerts_update");
    expect(msg.data.alerts).toEqual([{ id: "x", title: "Test flood alert" }]);
    expect(msg.data.count).toBe(1);
  });

  it("returns error for unknown message type", async () => {
    const h = await boot();
    const ws = track(new WebSocket(`ws://127.0.0.1:${h.port}/api/v1/realtime`));
    const msgs = collectMessages(ws);
    await waitForOpen(ws);

    findMessage(msgs, (p) => p.type === "mode_change");

    ws.send(JSON.stringify({ type: "does_not_exist" }));
    const err = await waitForNewMessage(ws, (p) => p.type === "error");
    expect(err.message).toBeDefined();
  });
});
