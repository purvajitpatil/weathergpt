/**
 * WeatherGPT — Realtime WebSocket Service.
 *
 * Provides live push updates to connected frontend clients over WebSocket.
 *
 * Architecture:
 *   - A WebSocket server is attached to the same HTTP server (no extra port).
 *   - Clients send `{ type: "subscribe", location: "Pune" }` to follow a location.
 *   - Alerts are pushed independently via `{ type: "alerts_update", ... }`.
 *   - Heartbeats keep idle connections alive; stale connections are reaped.
 */

import { WebSocketServer, WebSocket } from "ws";
import type { Server as HttpServer } from "http";
import { logger } from "../logger";
import { CacheService } from "../cache";
import { WeatherGPTEngine } from "../engine";
import { AlertService } from "./alertsService";
import { getRegistry } from "../providers";
import type { ResolvedLocation } from "../core/models";
import type { DataMode } from "../providers";

// ─── Event types the client can subscribe to ──────────────────────────────────

export type RealtimeEventType =
  | "weather_update"
  | "aqi_update"
  | "alerts_update"
  | "mode_change"
  | "heartbeat"
  | "error";

export interface RealtimeEvent {
  type: RealtimeEventType;
  ts: string;
  location?: string;
  data?: unknown;
  mode?: DataMode;
  message?: string;
}

// ─── Per-client subscription state ────────────────────────────────────────────

interface Client {
  ws: WebSocket;
  locations: Set<string>;   // subscribed location labels (e.g. "Pune")
  lastPong: number;
}

const MAX_CLIENTS = 1000;
const MAX_LOCATIONS = 20;

function nowIso(): string {
  return new Date().toISOString();
}

/** Best-effort fetch of the current data mode; undefined if registry isn't up. */
function currentMode(): DataMode | undefined {
  try {
    return getRegistry().mode;
  } catch {
    return undefined;
  }
}

function send(ws: WebSocket, event: RealtimeEvent): boolean {
  if (ws.readyState !== WebSocket.OPEN) return false;
  try {
    ws.send(JSON.stringify(event));
    return true;
  } catch {
    return false;
  }
}

export class RealtimeServer {
  private wss: WebSocketServer | null = null;
  private clients = new Set<Client>();
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private reapTimer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private httpServer: HttpServer,
    private opts: {
      cache: CacheService;
      engine: WeatherGPTEngine;
      alerts: AlertService;
    },
    private options: {
      /** ms between heartbeats */
      heartbeatMs?: number;
      /** ms after which a silent client is reaped */
      reapMs?: number;
    } = {}
  ) {}

  start(): void {
    this.wss = new WebSocketServer({ server: this.httpServer, path: "/api/v1/realtime", maxPayload: 4096 });

    this.wss.on("connection", (ws) => {
      if (this.clients.size >= MAX_CLIENTS) {
        ws.close(1013, "Too many connections");
        return;
      }
      const client: Client = { ws, locations: new Set(), lastPong: Date.now() };

      ws.on("pong", () => {
        client.lastPong = Date.now();
      });

      ws.on("message", (raw: Buffer | string) => {
        try {
          const msg = JSON.parse(String(raw));
          this.handleMessage(client, msg);
        } catch {
          send(ws, { type: "error", ts: nowIso(), message: "Invalid JSON message." });
        }
      });

      ws.on("close", () => {
        this.clients.delete(client);
      });

      ws.on("error", () => {
        this.clients.delete(client);
      });

      this.clients.add(client);

      // Welcome + current mode so the client can label honestly
      send(ws, {
        type: "mode_change",
        ts: nowIso(),
        mode: currentMode(),
      });

      logger.info("realtime_client_connected", { totalClients: this.clients.size });
    });

    // Heartbeat every 30s
    const hbMs = this.options.heartbeatMs ?? 30_000;
    this.heartbeatTimer = setInterval(() => {
      for (const client of this.clients) {
        if (client.ws.readyState === WebSocket.OPEN) {
          client.ws.ping();
        }
      }
    }, hbMs).unref();

    // Reap silent clients every 60s
    const reapMs = this.options.reapMs ?? 60_000;
    this.reapTimer = setInterval(() => {
      const stale = Date.now() - reapMs;
      for (const client of this.clients) {
        if (client.lastPong < stale) {
          try { client.ws.terminate(); } catch { /* ignore */ }
          this.clients.delete(client);
        }
      }
    }, reapMs).unref();

    logger.info("Realtime WebSocket server started", { path: "/api/v1/realtime" });
  }

  stop(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    if (this.reapTimer) clearInterval(this.reapTimer);
    for (const client of this.clients) {
      try { client.ws.close(); } catch { /* ignore */ }
    }
    this.clients.clear();
    if (this.wss) {
      try { this.wss.close(); } catch { /* ignore */ }
      this.wss = null;
    }
    logger.info("Realtime WebSocket server stopped");
  }

  // ─── Incoming client messages ──────────────────────────────────────────────

  private handleMessage(client: Client, msg: unknown): void {
    const m = msg as { type?: string; location?: string };
    if (m.type === "subscribe" && typeof m.location === "string" && m.location.trim()) {
      if (m.location.length > 200 || client.locations.size >= MAX_LOCATIONS) {
        send(client.ws, { type: "error", ts: nowIso(), message: "Too many or too long subscriptions." });
        return;
      }
      client.locations.add(m.location.trim());
      send(client.ws, {
        type: "weather_update",
        ts: nowIso(),
        location: m.location.trim(),
        data: { subscribed: true },
      } as RealtimeEvent);
      logger.debug("realtime_subscribe", { location: m.location.trim(), totalClients: this.clients.size });
      return;
    }
    if (m.type === "unsubscribe" && typeof m.location === "string") {
      client.locations.delete(m.location.trim());
      return;
    }
    send(client.ws, { type: "error", ts: nowIso(), message: "Unknown message type." });
  }

  // ─── Broadcasting ──────────────────────────────────────────────────────────

  private broadcastToLocation(location: string, event: RealtimeEvent): number {
    let count = 0;
    for (const client of this.clients) {
      if (client.locations.has(location)) {
        if (send(client.ws, event)) count++;
      }
    }
    return count;
  }

  private broadcastAll(event: RealtimeEvent): number {
    let count = 0;
    for (const client of this.clients) {
      if (send(client.ws, event)) count++;
    }
    return count;
  }

  /** Tell every client that warnings changed. They load their own list, so this carries no content. */
  broadcastAlertsChanged(): number {
    return this.broadcastAll({ type: "alerts_update", ts: nowIso(), data: { changed: true, mode: currentMode() } });
  }

  /** Push an alerts snapshot/update to subscribers of a location (or all if none given). */
  broadcastAlerts(location?: string, alerts: unknown[] = []): number {
    const event: RealtimeEvent = {
      type: "alerts_update",
      ts: nowIso(),
      location,
      data: { alerts, count: alerts.length, mode: currentMode() },
    };
    return location ? this.broadcastToLocation(location, event) : this.broadcastAll(event);
  }

  /** Notify all clients of a live/demo mode change. */
  broadcastModeChange(): number {
    return this.broadcastAll({ type: "mode_change", ts: nowIso(), mode: currentMode() });
  }

  status() {
    return {
      enabled: this.wss !== null,
      connectedClients: this.clients.size,
    };
  }
}
