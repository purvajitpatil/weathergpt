/**
 * WeatherGPT — Realtime WebSocket client hook.
 *
 * Connects to the backend WebSocket (`/api/v1/realtime`), subscribes to
 * locations, and emits live weather/aqi/alerts updates so the UI stays current
 * without manual refresh.
 *
 * Usage:
 *   const rt = useRealtime("Pune");
 *   // rt.connected → connection state
 *   // rt.dataByLocation["Pune"] → latest pushed payload
 *   // rt.subscribe("Mumbai") → follow another location
 *   // rt.unsubscribe("Pune") → stop following
 */

import { useEffect, useState, useCallback, useRef } from "react";
import type { RealtimeEvent } from "../server/services/realtimeService";

const WS_PATH = (() => {
  const { protocol, host } = window.location;
  const wsProto = protocol === "https:" ? "wss:" : "ws:";
  return `${wsProto}//${host}/api/v1/realtime`;
})();

export interface RealtimePayload {
  type: string;
  ts: string;
  location?: string;
  data?: { connected?: boolean; [key: string]: unknown } | unknown;
  mode?: "live" | "demo";
  message?: string;
}

export interface RealtimeState {
  connected: boolean;
  connecting: boolean;
  lastEvent: RealtimePayload | null;
  dataByLocation: Record<string, RealtimePayload>;
  error: string | null;
  subscribe: (location: string) => void;
  unsubscribe: (location: string) => void;
  send: (payload: unknown) => void;
  disconnect: () => void;
  reconnect: () => void;
}

/** Shared singleton socket so multiple components share one WS connection. */
let sharedSocket: WebSocket | null = null;
let sharedListeners = new Set<(payload: RealtimePayload) => void>();
let sharedSubscriptions = new Set<string>();
let sharedConnecting = false;
let sharedResolve: ((v: boolean) => void) | null = null;

function ensureSocket(): WebSocket {
  if (sharedSocket && sharedSocket.readyState === WebSocket.OPEN) return sharedSocket;
  if (sharedSocket && sharedSocket.readyState === WebSocket.CONNECTING) return sharedSocket;

  sharedSocket = new WebSocket(WS_PATH);
  sharedSocket.binaryType = "arraybuffer";

  sharedSocket.onopen = () => {
    sharedConnecting = false;
    // Re-subscribe to all known locations on reconnect
    for (const loc of sharedSubscriptions) {
      sharedSocket?.send(JSON.stringify({ type: "subscribe", location: loc }));
    }
    if (sharedResolve) { sharedResolve(true); sharedResolve = null; }
    for (const cb of sharedListeners) {
      cb({ type: "mode_change", ts: new Date().toISOString(), mode: undefined, data: { connected: true } });
    }
  };

  sharedSocket.onclose = () => {
    sharedConnecting = false;
    if (sharedResolve) { sharedResolve(false); sharedResolve = null; }
  };

  sharedSocket.onerror = () => {
    sharedConnecting = false;
    if (sharedResolve) { sharedResolve(false); sharedResolve = null; }
  };

  sharedSocket.onmessage = (event: MessageEvent) => {
    try {
      const payload = JSON.parse(event.data) as RealtimePayload;
      for (const cb of sharedListeners) cb(payload);
    } catch {
      /* ignore malformed messages */
    }
  };

  return sharedSocket;
}

function broadcast(payload: RealtimePayload) {
  for (const cb of sharedListeners) cb(payload);
}

export function useRealtime(initialLocation?: string): RealtimeState {
  const [connected, setConnected] = useState(false);
  const [connecting, setConnecting] = useState(!!sharedSocket && sharedSocket.readyState === WebSocket.CONNECTING);
  const [lastEvent, setLastEvent] = useState<RealtimePayload | null>(null);
  const [dataByLocation, setDataByLocation] = useState<Record<string, RealtimePayload>>({});
  const [error, setError] = useState<string | null>(null);
  const listenersRef = useRef<Set<(payload: RealtimePayload) => void>>(new Set());

  // Register this component's listener
  useEffect(() => {
    const cb = (payload: RealtimePayload) => {
      setLastEvent(payload);
      if (payload.location && payload.data) {
        setDataByLocation((prev) => ({ ...prev, [payload.location]: payload }));
      }
      if (payload.type === "mode_change") {
        const data = payload.data as { connected?: boolean } | undefined;
        setConnected(!!data?.connected || !!payload.mode || connected);
      }
      if (payload.type === "error") setError((payload.message as string | undefined) ?? null);
    };
    sharedListeners.add(cb);
    listenersRef.current.add(cb);
    return () => {
      sharedListeners.delete(cb);
      listenersRef.current.delete(cb);
    };
  }, []);

  // Connection state polling
  useEffect(() => {
    let timer: ReturnType<typeof setInterval>;
    const check = () => {
      const s = sharedSocket;
      setConnected(!!s && s.readyState === WebSocket.OPEN);
      setConnecting(!!s && s.readyState === WebSocket.CONNECTING);
    };
    check();
    timer = setInterval(check, 1000);
    return () => clearInterval(timer);
  }, []);

  const subscribe = useCallback((location: string) => {
    sharedSubscriptions.add(location);
    const s = ensureSocket();
    if (s.readyState === WebSocket.OPEN) {
      s.send(JSON.stringify({ type: "subscribe", location }));
    }
  }, []);

  const unsubscribe = useCallback((location: string) => {
    sharedSubscriptions.delete(location);
    const s = sharedSocket;
    if (s && s.readyState === WebSocket.OPEN) {
      s.send(JSON.stringify({ type: "unsubscribe", location }));
    }
  }, []);

  const send = useCallback((payload: unknown) => {
    const s = sharedSocket;
    if (s && s.readyState === WebSocket.OPEN) {
      s.send(JSON.stringify(payload));
    } else {
      setError("WebSocket not connected.");
    }
  }, []);

  const disconnect = useCallback(() => {
    const s = sharedSocket;
    if (s) { s.close(); sharedSocket = null; }
    setConnected(false);
    setConnecting(false);
  }, []);

  const reconnect = useCallback(() => {
    sharedSocket = null;
    sharedConnecting = true;
    ensureSocket();
    setConnecting(true);
  }, []);

  // Subscribe to initial location on mount
  useEffect(() => {
    if (initialLocation) subscribe(initialLocation);
    return () => { if (initialLocation) unsubscribe(initialLocation); };
  }, [initialLocation, subscribe, unsubscribe]);

  return {
    connected,
    connecting,
    lastEvent,
    dataByLocation,
    error,
    subscribe,
    unsubscribe,
    send,
    disconnect,
    reconnect,
  };
}
