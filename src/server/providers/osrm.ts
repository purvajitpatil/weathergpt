/**
 * WeatherGPT — OSRM routing provider.
 *
 * Public demo server: https://router.project-osrm.org (best-effort, no SLA).
 * Data © OpenStreetMap contributors (ODbL); routing engine OSRM (BSD).
 * Usage policy: https://github.com/Project-OSRM/osrm-backend/wiki/Demo-server
 *
 * Never fabricate a route when the service is unavailable — callers must
 * surface dataStatus "UNAVAILABLE".
 */
import type { Provenance } from "../core/models";
import { FetchLike, providerError } from "./types";

export interface RoutePoint {
  latitude: number;
  longitude: number;
}

export interface RouteResult {
  profile: "driving";
  distanceMeters: number;
  durationSeconds: number;
  geometry: { type: "LineString"; coordinates: [number, number][] };
  provenance: Provenance;
}

interface OsrmRouteResponse {
  code?: string;
  message?: string;
  routes?: Array<{
    distance?: number;
    duration?: number;
    geometry?: { type: string; coordinates?: [number, number][] };
  }>;
}

export class OsrmRoutingProvider {
  readonly id = "osrm";
  readonly label = "OSRM public demo server (OpenStreetMap road network)";
  private fetchImpl: FetchLike;
  private baseUrl: string;

  constructor(opts: { baseUrl?: string; fetchImpl?: FetchLike } = {}) {
    this.fetchImpl = opts.fetchImpl ?? fetch.bind(globalThis);
    this.baseUrl = opts.baseUrl ?? "https://router.project-osrm.org/route/v1/driving";
  }

  async route(from: RoutePoint, to: RoutePoint, opts: { timeoutMs?: number } = {}): Promise<RouteResult> {
    const timeout = opts.timeoutMs ?? 8_000;
    const url =
      `${this.baseUrl}/${from.longitude},${from.latitude};${to.longitude},${to.latitude}` +
      `?overview=full&geometries=geojson&steps=false&alternatives=false`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const res = await this.fetchImpl(url, {
        signal: controller.signal,
        headers: { Accept: "application/json", "User-Agent": "WeatherGPT/3.0 (global-weather-intelligence)" },
      });
      if (!res.ok) {
        throw providerError(this.id, `OSRM returned HTTP ${res.status}`, {
          status: res.status,
          retryable: res.status >= 500 || res.status === 429,
        });
      }
      const data = (await res.json()) as OsrmRouteResponse;
      if (data.code !== "Ok" || !data.routes?.length) {
        throw providerError(this.id, `OSRM could not find a route (${data.code ?? "unknown"})`, {
          retryable: false,
        });
      }
      const route = data.routes[0];
      const coords = (route.geometry?.coordinates ?? []).filter(
        (c): c is [number, number] => Array.isArray(c) && c.length === 2 && Number.isFinite(c[0]) && Number.isFinite(c[1])
      );
      if (coords.length === 0 || typeof route.distance !== "number" || typeof route.duration !== "number") {
        throw providerError(this.id, "OSRM response missing route geometry/distance/duration", { retryable: false });
      }
      const now = new Date();
      return {
        profile: "driving",
        distanceMeters: Math.round(route.distance),
        durationSeconds: Math.round(route.duration),
        geometry: { type: "LineString", coordinates: coords },
        provenance: {
          provider: this.id,
          sourceLabel: this.label,
          sourceUrl: "https://project-osrm.org/",
          retrievedAt: now.toISOString(),
          validFrom: now.toISOString(),
          validUntil: new Date(now.getTime() + 30 * 60_000).toISOString(),
          dataVersion: "osrm-v1",
          isDemo: false,
        },
      };
    } catch (err) {
      if ((err as Error).name === "AbortError") {
        throw providerError(this.id, `OSRM request timed out after ${timeout}ms`, { retryable: true, cause: err });
      }
      if ((err as { name?: string }).name === "ProviderError") throw err;
      throw providerError(this.id, `OSRM request failed: ${(err as Error).message}`, { retryable: true, cause: err });
    } finally {
      clearTimeout(timer);
    }
  }
}
