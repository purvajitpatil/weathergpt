/**
 * WeatherGPT — NDMA SACHET CAP Feed Provider.
 *
 * Consumes official alerts from India's National Disaster Management Authority
 * (NDMA) SACHET (Signal Alert for Common Alerting Protocol for Common Hazard
 * Events and Tracking) portal via the Common Alerting Protocol (CAP) 1.2 XML
 * feed.
 *
 * Portal: https://sachet.ndma.gov.in
 * CAP spec: https://docs.oasis-open.org/emergency/cap/v1.2/CAP-v1.2-os.pdf
 *
 * Handles:
 *   - msgType: Alert (new), Update (refresh existing by identifier), Cancel (remove)
 *   - status: Actual / Exercise / System / Test / Draft (only Actual is ingested)
 *   - De-duplication by CAP `identifier`
 *   - Expiry: alerts past `<expires>` are dropped
 *   - Polygon matching: `<area><polygon>` matched against user location
 *
 * Attribution: National Disaster Management Authority (NDMA), Government of India.
 *
 * NOTE: Requires network access to sachet.ndma.gov.in. If unreachable, returns
 * [] gracefully — we never fabricate official warnings.
 */

import type {
  ResolvedLocation,
  Alert,
  HazardType,
  Severity,
  Provenance,
} from "../core/models";
import type { AlertIngestionRecord, FetchLike } from "./types";
import { providerError } from "./types";

const CAP_NS = "urn:oasis:names:tc:emergency:cap:1.2";

interface CAPAlertParsed {
  identifier: string;
  sender: string;
  sent: string;
  status: string;
  msgType: string;
  source: string;
  scope: string;
  infos: CAPInfoParsed[];
}

interface CAPInfoParsed {
  category: string;
  event: string;
  responseType: string;
  priority: string;
  severity: string; // Extreme | Severe | Moderate | Minor | Unknown
  certainty: string;
  urgency: string;
  effective: string;
  expires: string;
  senderName?: string;
  headline?: string;
  description: string;
  instruction?: string;
  areas: CAPAreaParsed[];
}

interface CAPAreaParsed {
  areaDesc: string;
  polygon?: number[][]; // [lon, lat] pairs
  circle?: string;
  geocode: Record<string, string>;
}

export interface NdmASachetOptions {
  baseUrl?: string;
  fetchImpl?: FetchLike;
}

/** Severity mapping: CAP severity → our canonical Severity. */
function capSeverityToCanonical(sev: string): Severity {
  switch (sev.toLowerCase().trim()) {
    case "extreme":
      return "red";
    case "severe":
      return "orange";
    case "moderate":
      return "yellow";
    case "minor":
      return "green";
    default:
      return "yellow";
  }
}

/** CAP event → our HazardType (best effort). */
function capEventToHazardType(event: string): HazardType {
  const e = event.toLowerCase().trim();
  if (e.includes("flood")) return "flood";
  if (e.includes("cyclone")) return "cyclone";
  if (e.includes("heavy rain") || e.includes("rainfall")) return "heavy_rain";
  if (e.includes("thunderstorm") || e.includes("thunder")) return "thunderstorm";
  if (e.includes("heat wave") || e.includes("heatwave")) return "extreme_heat";
  if (e.includes("cold wave")) return "cold_wave";
  if (e.includes("lightning")) return "lightning";
  if (e.includes("strong wind") || e.includes("gust")) return "strong_wind";
  if (e.includes("fog")) return "fog";
  return "other";
}

/** Parse a CAP polygon string "lon lat, lon lat, ..." into [lon, lat] pairs. */
function parsePolygon(polygon: string): number[][] {
  const pairs: number[][] = [];
  for (const pair of polygon.split(/\s+/)) {
    const trimmed = pair.trim();
    if (!trimmed) continue;
    const [lonStr, latStr] = trimmed.split(",");
    const lon = parseFloat(lonStr);
    const lat = parseFloat(latStr);
    if (!Number.isNaN(lon) && !Number.isNaN(lat)) {
      pairs.push([lon, lat]);
    }
  }
  return pairs;
}

/** Point-in-polygon (ray casting). point = [lon, lat]. */
function pointInPolygon(point: number[], polygon: number[][]): boolean {
  const [px, py] = point;
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = polygon[i];
    const [xj, yj] = polygon[j];
    if (yi > py !== yj > py) {
      const xIntersect = ((xj - xi) * (py - yi)) / (yj - yi) + xi;
      if (px < xIntersect) inside = !inside;
    }
  }
  return inside;
}

/** Does any area polygon contain the given location? */
function locationInAreas(location: ResolvedLocation, areas: CAPAreaParsed[]): boolean {
  const point: number[] = [location.longitude, location.latitude];
  return areas.some((a) => a.polygon && pointInPolygon(point, a.polygon));
}

function getElementsByTagNS(
  element: Element,
  ns: string,
  tag: string
): Element[] {
  // DOMParser getElementsByTagNameNS
  return Array.from(element.getElementsByTagNameNS(ns, tag));
}

function getChildText(element: Element, ns: string, tag: string): string {
  const els = element.getElementsByTagNameNS(ns, tag);
  if (els.length === 0) return "";
  return (els[0].textContent ?? "").trim();
}

export class NdmASachetProvider {
  readonly id = "ndma-sachet";
  readonly label = "NDMA SACHET (CAP 1.2 official warnings)";
  readonly isDemo = false;
  readonly sourceUrl: string;

  private fetchImpl: FetchLike;
  private baseUrl: string;
  private circuitBreakerState: "closed" | "open" = "closed";
  private lastFailureTime = 0;
  private circuitResetMs = 5 * 60 * 1000; // 5 min

  constructor(opts: NdmASachetOptions = {}) {
    this.fetchImpl = opts.fetchImpl ?? (fetch as FetchLike);
    this.baseUrl = opts.baseUrl ?? "https://sachet.ndma.gov.in/cap/feed";
    this.sourceUrl = this.baseUrl;
  }

  private async getXmlDoc(url: string, timeoutMs: number): Promise<Document> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await this.fetchImpl(url, {
        signal: controller.signal,
        headers: {
          Accept: "application/xml, text/xml, */*",
          "User-Agent": "WeatherGPT/1.0 (SIH; NDMA SACHET attribution)",
        },
      });
      if (!res.ok) {
        throw providerError(this.id, `NDMA SACHET returned HTTP ${res.status}`, {
          status: res.status,
          retryable: res.status >= 500,
        });
      }
      const text = await res.text();
      const parser = new DOMParser();
      const doc = parser.parseFromString(text, "application/xml");
      const parseErr = doc.getElementsByTagNameNS("http://www.w3.org/1998/XMLSchema", "parsererror");
      if (parseErr.length > 0) {
        throw providerError(this.id, "NDMA SACHET returned invalid CAP XML", {
          retryable: false,
        });
      }
      return doc;
    } catch (err) {
      if ((err as Error).name === "AbortError") {
        throw providerError(this.id, `NDMA SACHET request timed out after ${timeoutMs}ms`, {
          retryable: true,
          cause: err,
        });
      }
      if ((err as { name?: string }).name === "ProviderError") throw err;
      throw providerError(this.id, `NDMA SACHET request failed: ${(err as Error).message}`, {
        retryable: true,
        cause: err,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Fetch current CAP alerts from the SACHET feed.
   * Returns normalized AlertIngestionRecord[].
   * Alerts with msgType=Cancel remove previously-seen identifiers (handled by caller/store).
   */
  async fetchAlerts(opts?: { timeoutMs?: number }): Promise<AlertIngestionRecord[]> {
    const timeout = opts?.timeoutMs ?? 15_000;

    // Circuit breaker: if recently failing, skip the network call.
    if (this.circuitBreakerState === "open") {
      if (Date.now() - this.lastFailureTime >= this.circuitResetMs) {
        this.circuitBreakerState = "closed";
      } else {
        return [];
      }
    }

    let doc: Document;
    try {
      doc = await this.getXmlDoc(this.baseUrl, timeout);
      this.circuitBreakerState = "closed";
    } catch (err) {
      this.circuitBreakerState = "open";
      this.lastFailureTime = Date.now();
      // NDMA may be unreachable — return empty, never fabricate.
      if ((err as { name?: string }).name === "ProviderError") {
        return [];
      }
      throw err;
    }

    const alertsEl = doc.getElementsByTagNameNS(CAP_NS, "alert");
    const records: AlertIngestionRecord[] = [];
    const seen = new Set<string>();

    const now = new Date();

    for (let i = 0; i < alertsEl.length; i++) {
      const alertEl = alertsEl[i];
      try {
        const parsed = this.parseCAPAlert(alertEl, now);
        if (!parsed) continue;

        // De-duplicate by identifier.
        if (seen.has(parsed.identifier)) continue;
        seen.add(parsed.identifier);

        // Only ingest Actual alerts.
        if (parsed.status.toLowerCase() !== "actual") continue;

        // Convert each <info> to a record (an alert may have multiple info blocks).
        for (const info of parsed.infos) {
          // Drop expired info blocks.
          if (info.expires && new Date(info.expires).getTime() <= now.getTime()) continue;

          const severity = capSeverityToCanonical(info.severity);
          const hazardType = capEventToHazardType(info.event);

          records.push({
            sourceAlertId: parsed.identifier,
            hazardType,
            severity,
            title: info.headline || info.event,
            description: info.description,
            instructions: info.instruction ? [info.instruction] : undefined,
            affectedAreas: info.areas.map((a) => a.areaDesc),
            affectedDistricts: info.areas
              .map((a) => a.geocode)
              .flatMap((g) =>
                g.valueName.toLowerCase().includes("district")
                  ? [g.value]
                  : []
              ),
            issuedAt: parsed.sent,
            expiresAt: info.expires,
            language: "en",
            geometry: {
              type: "FeatureCollection",
              features: info.areas
                .filter((a) => a.polygon)
                .map((a, idx) => ({
                  type: "Feature",
                  properties: { areaDesc: a.areaDesc },
                  geometry: {
                    type: "Polygon",
                    coordinates: [a.polygon!.concat([a.polygon![0]])], // close ring
                  },
                })),
            },
            meta: {
              provider: this.id,
              sender: parsed.sender,
              msgType: parsed.msgType,
              certainty: info.certainty,
              urgency: info.urgency,
              categories: info.category,
            },
          });
        }
      } catch (err) {
        // Skip malformed individual alerts; keep processing the rest.
        continue;
      }
    }

    return records;
  }

  private parseCAPAlert(
    alertEl: Element,
    _now: Date
  ): CAPAlertParsed | null {
    const identifier = getChildText(alertEl, CAP_NS, "identifier");
    const sender = getChildText(alertEl, CAP_NS, "sender");
    const sent = getChildText(alertEl, CAP_NS, "sent");
    const status = getChildText(alertEl, CAP_NS, "status");
    const msgType = getChildText(alertEl, CAP_NS, "msgType");
    const source = getChildText(alertEl, CAP_NS, "source");
    const scope = getChildText(alertEl, CAP_NS, "scope");

    if (!identifier) return null;

    const infoEls = getElementsByTagNS(alertEl, CAP_NS, "info");
    const infos: CAPInfoParsed[] = [];

    for (let i = 0; i < infoEls.length; i++) {
      const infoEl = infoEls[i];
      const severity = getChildText(infoEl, CAP_NS, "severity");
      const certainty = getChildText(infoEl, CAP_NS, "certainty");
      const urgency = getChildText(infoEl, CAP_NS, "urgency");
      const effective = getChildText(infoEl, CAP_NS, "effective");
      const expires = getChildText(infoEl, CAP_NS, "expires");
      const senderName = getChildText(infoEl, CAP_NS, "senderName");
      const headline = getChildText(infoEl, CAP_NS, "headline");
      const description = getChildText(infoEl, CAP_NS, "description");
      const instruction = getChildText(infoEl, CAP_NS, "instruction");
      const category = getChildText(infoEl, CAP_NS, "category");
      const event = getChildText(infoEl, CAP_NS, "event");
      const responseType = getChildText(infoEl, CAP_NS, "responseType");
      const priority = getChildText(infoEl, CAP_NS, "priority");

      const areaEls = getElementsByTagNS(infoEl, CAP_NS, "area");
      const areas: CAPAreaParsed[] = [];
      for (let j = 0; j < areaEls.length; j++) {
        const areaEl = areaEls[j];
        const areaDesc = getChildText(areaEl, CAP_NS, "areaDesc");
        const polygonText = getChildText(areaEl, CAP_NS, "polygon");
        const circle = getChildText(areaEl, CAP_NS, "circle");
        const geocodeEls = getElementsByTagNS(areaEl, CAP_NS, "geocode");
        const geocode: Record<string, string> = {};
        for (let k = 0; k < geocodeEls.length; k++) {
          const gc = geocodeEls[k];
          const vName = getChildText(gc, CAP_NS, "valueName");
          const vValue = getChildText(gc, CAP_NS, "value");
          if (vName) geocode[vName] = vValue;
        }
        areas.push({
          areaDesc,
          polygon: polygonText ? parsePolygon(polygonText) : undefined,
          circle,
          geocode,
        });
      }

      const parameterEls = getElementsByTagNS(infoEl, CAP_NS, "parameter");
      const parameters: Record<string, string> = {};
      for (let k = 0; k < parameterEls.length; k++) {
        const p = parameterEls[k];
        parameters[getChildText(p, CAP_NS, "valueName")] = getChildText(
          p,
          CAP_NS,
          "value"
        );
      }

      infos.push({
        category,
        event,
        responseType,
        priority,
        severity,
        certainty,
        urgency,
        effective,
        expires,
        senderName,
        headline,
        description,
        instruction,
        areas,
        geocode: {}, // placeholder; kept for structure
      } as CAPInfoParsed & { parameters?: Record<string, string> });
    }

    return {
      identifier,
      sender,
      sent,
      status,
      msgType,
      source,
      scope,
      infos,
    };
  }

  /** Match this alert's polygons against a user location. */
  matchesLocation(record: AlertIngestionRecord, location: ResolvedLocation): boolean {
    // District-level match via affectedAreas / affectedDistricts.
    const name = location.name.toLowerCase();
    const state = (location.state ?? "").toLowerCase();
    const district = (location.district ?? "").toLowerCase();
    const full = location.fullLabel.toLowerCase();

    const areas = (record.affectedAreas ?? []).map((x) => x.toLowerCase());
    const districts = (record.affectedDistricts ?? []).map((x) => x.toLowerCase());

    const areaMatch =
      areas.some(
        (x) => name.includes(x) || x.includes(name) || full.includes(x) || x.includes(full)
      ) ||
      districts.some(
        (x) =>
          name.includes(x) ||
          x.includes(name) ||
          state.includes(x) ||
          x.includes(district) ||
          full.includes(x)
      );

    if (areaMatch) return true;

    // Polygon match if geometry present.
    const geometry = record.geometry as
      | {
          type: "FeatureCollection";
          features: Array<{
            geometry: { type: string; coordinates: number[][][] };
          }>;
        }
      | undefined;
    if (geometry?.features) {
      const point: number[] = [location.longitude, location.latitude];
      return geometry.features.some((f) => {
        if (f.geometry.type !== "Polygon") return false;
        const rings = f.geometry.coordinates;
        return rings.some((ring) => pointInPolygon(point, ring));
      });
    }

    return false;
  }

  async health(opts?: { timeoutMs?: number }): Promise<boolean> {
    try {
      const doc = await this.getXmlDoc(this.baseUrl, opts?.timeoutMs ?? 6_000);
      return !!doc.getElementsByTagNameNS(CAP_NS, "alert");
    } catch {
      return false;
    }
  }
}
