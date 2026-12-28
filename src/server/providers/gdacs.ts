/**
 * WeatherGPT — GDACS (Global Disaster Alert and Coordination System, UN/EC).
 * Feed: https://www.gdacs.org/gdacsapi/api/events/geteventlist/EVENTS4APP
 *
 * These are disaster *events* with an estimated humanitarian impact. They are not
 * warnings from a local authority and are never stored or shown as such.
 */
import type { Provenance } from "../core/models";
import { getJson, resilientFetch } from "../utils/http";
import type { FetchLike } from "./types";

export type HazardEventType = "earthquake" | "cyclone" | "flood" | "volcano" | "drought" | "wildfire" | "tsunami" | "other";

export interface HazardEvent {
  id: string;
  type: HazardEventType;
  title: string;
  /** GDACS impact estimate, not a warning level */
  impactLevel: "green" | "orange" | "red" | "unknown";
  severityText?: string;
  country?: string;
  latitude: number;
  longitude: number;
  startedAt?: string;
  endedAt?: string;
  updatedAt?: string;
  isCurrent: boolean;
  url?: string;
  kind: "disaster_event";
}

interface Feature {
  geometry?: { type?: string; coordinates?: number[] };
  properties?: Record<string, any>;
}

const TYPES: Record<string, HazardEventType> = { EQ: "earthquake", TC: "cyclone", FL: "flood", VO: "volcano", DR: "drought", WF: "wildfire", TS: "tsunami" };
const iso = (v: unknown) => {
  const t = Date.parse(typeof v === "string" && !/(Z|[+-]\d\d:?\d\d)$/.test(v) ? `${v}Z` : String(v));
  return Number.isFinite(t) ? new Date(t).toISOString() : undefined;
};

export class GdacsProvider {
  readonly id = "gdacs";
  readonly label = "GDACS (UN and European Commission)";
  private fetchImpl: FetchLike;
  private url: string;

  constructor(opts: { url?: string; fetchImpl?: FetchLike } = {}) {
    this.fetchImpl = opts.fetchImpl ?? resilientFetch;
    this.url = opts.url ?? "https://www.gdacs.org/gdacsapi/api/events/geteventlist/EVENTS4APP";
  }

  async getEvents(opts: { timeoutMs?: number } = {}): Promise<{ events: HazardEvent[]; provenance: Provenance }> {
    const data = await getJson<{ features?: Feature[] }>(this.id, this.url, { timeoutMs: opts.timeoutMs ?? 12_000, fetchImpl: this.fetchImpl });
    if (!Array.isArray(data.features)) throw new Error("GDACS response has no features");
    const events = data.features.flatMap((f): HazardEvent[] => {
      const p = f.properties ?? {};
      const [lon, lat] = f.geometry?.coordinates ?? [];
      if (f.geometry?.type !== "Point" || !Number.isFinite(lat) || !Number.isFinite(lon)) return [];
      const level = String(p.alertlevel ?? "").toLowerCase();
      return [{
        id: `${p.eventtype}-${p.eventid}`,
        type: TYPES[p.eventtype] ?? "other",
        title: String(p.name || p.description || "Disaster event"),
        impactLevel: level === "green" || level === "orange" || level === "red" ? level : "unknown",
        severityText: p.severitydata?.severitytext || undefined,
        country: p.country || undefined,
        latitude: lat,
        longitude: lon,
        startedAt: iso(p.fromdate),
        endedAt: iso(p.todate),
        updatedAt: iso(p.datemodified),
        isCurrent: String(p.iscurrent) === "true",
        url: typeof p.url?.report === "string" && p.url.report.startsWith("https://") ? p.url.report : undefined,
        kind: "disaster_event",
      }];
    });
    const now = Date.now();
    return {
      events: [...new Map(events.map((e) => [e.id, e])).values()],
      provenance: {
        provider: this.id, sourceLabel: this.label, sourceUrl: "https://www.gdacs.org/", retrievedAt: new Date(now).toISOString(),
        validFrom: new Date(now).toISOString(), validUntil: new Date(now + 30 * 60_000).toISOString(), isDemo: false,
      },
    };
  }
}
