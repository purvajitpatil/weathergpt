/**
 * WeatherGPT — Common Alerting Protocol 1.2 parsing.
 * Spec: https://docs.oasis-open.org/emergency/cap/v1.2/CAP-v1.2-os.html
 */
import { XMLParser } from "fast-xml-parser";
import type { HazardType, Severity } from "../core/models";
import type { AlertIngestionRecord } from "./types";

// Only the five standard entities: feeds are untrusted, so parseXml rejects any DTD.
const parser = new XMLParser({
  ignoreAttributes: false, removeNSPrefix: true, parseTagValue: false, trimValues: true, processEntities: true,
  isArray: (name) => ["info", "area", "polygon", "circle", "geocode", "parameter", "item", "entry", "link"].includes(name),
});

type Node = Record<string, unknown>;
const text = (v: unknown): string => {
  if (v === undefined || v === null) return "";
  if (typeof v === "object") return String((v as Node)["#text"] ?? "").trim();
  return String(v).trim();
};
const list = (v: unknown): Node[] => (Array.isArray(v) ? (v as Node[]) : []);

export function parseXml(xml: string): Node {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error("XML with a DTD is rejected");
  return parser.parse(xml) as Node;
}

export function capSeverity(sev: string): Severity {
  switch (sev.toLowerCase()) {
    case "extreme": return "red";
    case "severe": return "orange";
    case "minor": return "green";
    default: return "yellow"; // Moderate, and Unknown shown as "be aware" rather than hidden
  }
}

export function capHazard(event: string): HazardType {
  const e = event.toLowerCase();
  if (/flood|inundat/.test(e)) return "flood";
  if (/cyclon|hurricane|typhoon|tropical storm/.test(e)) return "cyclone";
  if (/lightning/.test(e)) return "lightning";
  if (/thunder/.test(e)) return "thunderstorm";
  if (/rain/.test(e)) return "heavy_rain";
  if (/heat|high temperature/.test(e)) return "extreme_heat";
  if (/cold|frost|freez|snow|blizzard|ice/.test(e)) return "cold_wave";
  if (/wind|gust|gale|squall/.test(e)) return "strong_wind";
  if (/fog/.test(e)) return "fog";
  return "other";
}

/** CAP writes "lat,lon lat,lon"; GeoJSON wants [lon, lat] in a closed ring. */
export function parseCapPolygon(value: string): [number, number][] {
  const ring = value.trim().split(/\s+/).flatMap((pair): [number, number][] => {
    const [lat, lon] = pair.split(",").map(Number);
    return Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) <= 90 && Math.abs(lon) <= 180 ? [[lon, lat]] : [];
  });
  if (ring.length < 3) return [];
  const [first, last] = [ring[0], ring[ring.length - 1]];
  if (first[0] !== last[0] || first[1] !== last[1]) ring.push(first);
  return ring;
}

/** Drops points closer than about a kilometre: official outlines have thousands of them. */
export function thinRing(ring: [number, number][], step = 0.01): [number, number][] {
  if (ring.length <= 60) return ring;
  const kept = [ring[0]];
  for (const p of ring.slice(1, -1)) {
    const [x, y] = kept[kept.length - 1];
    if (Math.abs(p[0] - x) + Math.abs(p[1] - y) >= step) kept.push(p);
  }
  kept.push(ring[ring.length - 1]);
  return kept.length >= 4 ? kept : ring;
}

/** Outlines from the separate polygon file that SACHET links to. */
export function parsePolygonFile(xml: string): [number, number][][] {
  const root = (parseXml(xml).alert ?? null) as Node | null;
  return list(root?.polygon).map((p) => thinRing(parseCapPolygon(text(p)))).filter((r) => r.length >= 4);
}

export function pointInRing([x, y]: [number, number], ring: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export interface CapDocument {
  identifier: string;
  msgType: string;
  /** identifiers this Update or Cancel replaces */
  references: string[];
  records: AlertIngestionRecord[];
  /** where the outline is, when the alert itself has none */
  polygonUrl?: string;
}

/** Returns null for tests, exercises, drafts and private messages. Never guesses an expiry. */
export function parseCap(xml: string, originalUrl?: string): CapDocument | null {
  const alert = (parseXml(xml).alert ?? null) as Node | null;
  if (!alert) throw new Error("not a CAP alert document");
  const identifier = text(alert.identifier);
  if (!identifier || text(alert.status).toLowerCase() !== "actual") return null;
  if (text(alert.scope) && text(alert.scope).toLowerCase() !== "public") return null;
  const msgType = text(alert.msgType) || "Alert";
  const sender = text(alert.sender);
  const references = text(alert.references).split(/\s+/).map((r) => r.split(",")[1]).filter(Boolean);
  const infos = list(alert.info);
  // One block per language is normal; keep English when offered, otherwise the first.
  const english = infos.filter((i) => /^en/i.test(text(i.language) || "en"));
  const chosen = msgType.toLowerCase() === "cancel" ? [] : english.length > 0 ? english : infos.slice(0, 1);

  const records = chosen.flatMap((info, index): AlertIngestionRecord[] => {
    const areas = list(info.area);
    const areaNames = areas.map((a) => text(a.areaDesc)).filter(Boolean);
    const expires = text(info.expires);
    if (!expires || areaNames.length === 0) return [];
    const rings = areas.flatMap((a) => list(a.polygon).map((p) => parseCapPolygon(text(p)))).filter((r) => r.length > 0);
    const instruction = text(info.instruction);
    const event = text(info.event);
    return [{
      sourceAlertId: index === 0 ? identifier : `${identifier}#${index}`,
      hazardType: capHazard(`${event} ${text(info.headline)}`),
      severity: capSeverity(text(info.severity)),
      title: text(info.headline) || event || "Official alert",
      description: text(info.description) || text(info.headline) || event,
      instructions: instruction ? [instruction] : undefined,
      affectedAreas: areaNames,
      affectedDistricts: [],
      issuedAt: text(info.effective) || text(info.onset) || text(alert.sent),
      expiresAt: expires,
      language: (text(info.language) || "en").slice(0, 2).toLowerCase(),
      geometry: rings.length > 0 ? { type: "MultiPolygon", coordinates: rings.map((r) => [thinRing(r)]) } : undefined,
      authority: text(info.senderName) || sender,
      originalUrl: text(info.web) || originalUrl,
      certainty: text(info.certainty) || undefined,
      urgency: text(info.urgency) || undefined,
    }];
  });
  const polygonUrl = infos.flatMap((i) => list(i.parameter)).find((p) => /^polygon url$/i.test(text(p.valueName)));
  return { identifier, msgType, references, records, polygonUrl: polygonUrl && text(polygonUrl.value) };
}
