/**
 * WeatherGPT — OpenAQ v3 provider: real station measurements.
 *
 * Docs: https://docs.openaq.org/resources/latest (free API key required, header X-API-Key).
 * OpenAQ reports concentrations, never an index, so nothing here is called "AQI".
 * Without OPENAQ_API_KEY the provider reports itself as not configured.
 */
import type { Provenance, ResolvedLocation } from "../core/models";
import { getJson, resilientFetch } from "../utils/http";
import { haversineKm } from "../services/locationService";
import { providerError, type FetchLike } from "./types";

export interface StationReading {
  pollutant: string;
  value: number;
  unit: string;
  measuredAt: string;
  ageMinutes: number;
}

export interface AirQualityStation {
  id: number;
  name: string;
  operator?: string;
  latitude: number;
  longitude: number;
  distanceKm: number;
  readings: StationReading[];
}

export interface StationResult {
  stations: AirQualityStation[];
  provenance: Provenance;
}

interface OpenAqLocation {
  id: number;
  name?: string;
  coordinates?: { latitude?: number; longitude?: number };
  provider?: { name?: string };
  owner?: { name?: string };
  datetimeLast?: { utc?: string } | null;
  sensors?: { id: number; parameter?: { name?: string; units?: string } }[];
}
interface OpenAqLatest {
  datetime?: { utc?: string };
  value?: number;
  sensorsId?: number;
}

/** Readings older than this say nothing about the air now. */
const MAX_AGE_HOURS = 24;

export class OpenAqProvider {
  readonly id = "openaq";
  readonly label = "OpenAQ (monitoring stations)";
  readonly isDemo = false;
  private fetchImpl: FetchLike;
  private baseUrl: string;
  private apiKey?: string;

  constructor(opts: { baseUrl?: string; apiKey?: string; fetchImpl?: FetchLike } = {}) {
    this.fetchImpl = opts.fetchImpl ?? resilientFetch;
    this.baseUrl = opts.baseUrl ?? "https://api.openaq.org/v3";
    this.apiKey = opts.apiKey;
  }

  isConfigured(): boolean {
    return !!this.apiKey;
  }

  private get<T>(path: string, timeoutMs: number): Promise<{ results?: T[] }> {
    if (!this.apiKey) return Promise.reject(providerError(this.id, "OPENAQ_API_KEY is not configured", { retryable: false }));
    return getJson(this.id, `${this.baseUrl}${path}`, { timeoutMs, headers: { "X-API-Key": this.apiKey }, fetchImpl: this.fetchImpl });
  }

  /** Latest readings from up to `limit` active stations within 25 km (the API's maximum radius). */
  async getStations(location: ResolvedLocation, opts: { limit?: number; timeoutMs?: number } = {}): Promise<StationResult> {
    const timeoutMs = opts.timeoutMs ?? 8_000;
    const now = Date.now();
    const found = await this.get<OpenAqLocation>(
      `/locations?coordinates=${location.latitude.toFixed(4)},${location.longitude.toFixed(4)}&radius=25000&limit=50`, timeoutMs);
    const nearby = (found.results ?? [])
      .filter((s) => now - Date.parse(s.datetimeLast?.utc ?? "") < MAX_AGE_HOURS * 3_600_000)
      .flatMap((s) => {
        const { latitude, longitude } = s.coordinates ?? {};
        if (typeof latitude !== "number" || typeof longitude !== "number") return [];
        return [{ s, latitude, longitude, distanceKm: Math.round(haversineKm(location.latitude, location.longitude, latitude, longitude) * 10) / 10 }];
      })
      .sort((a, b) => a.distanceKm - b.distanceKm)
      .slice(0, opts.limit ?? 4);

    const settled = await Promise.allSettled(nearby.map(async ({ s, ...at }): Promise<AirQualityStation> => {
      const sensors = new Map((s.sensors ?? []).map((x) => [x.id, x.parameter]));
      const latest = await this.get<OpenAqLatest>(`/locations/${s.id}/latest`, timeoutMs);
      const readings = (latest.results ?? []).flatMap((r): StationReading[] => {
        const parameter = sensors.get(r.sensorsId ?? -1);
        const measured = Date.parse(r.datetime?.utc ?? "");
        if (!parameter?.name || !parameter.units || typeof r.value !== "number" || r.value < 0) return [];
        if (!(now - measured < MAX_AGE_HOURS * 3_600_000)) return [];
        return [{ pollutant: parameter.name, value: r.value, unit: parameter.units, measuredAt: new Date(measured).toISOString(), ageMinutes: Math.max(0, Math.round((now - measured) / 60_000)) }];
      });
      return { id: s.id, name: s.name ?? `Station ${s.id}`, operator: s.owner?.name ?? s.provider?.name, ...at, readings };
    }));
    const failed = settled.find((r) => r.status === "rejected");
    const stations = settled.flatMap((r) => (r.status === "fulfilled" && r.value.readings.length > 0 ? [r.value] : []));
    if (failed && stations.length === 0) throw (failed as PromiseRejectedResult).reason;
    const retrievedAt = new Date(now).toISOString();
    return {
      stations,
      provenance: {
        provider: this.id, sourceLabel: this.label, sourceUrl: "https://openaq.org/", retrievedAt, validFrom: retrievedAt,
        validUntil: new Date(now + 60 * 60_000).toISOString(), dataVersion: "openaq-v3", isDemo: false,
      },
    };
  }
}
