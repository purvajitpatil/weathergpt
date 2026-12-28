/**
 * WeatherGPT — Alert ingestion & querying.
 *
 * Pipeline: external source → ingestion → schema validation → normalization →
 * deduplication → store → query-time expiry filter → location matching.
 *
 * IMPORTANT: WeatherGPT does not declare official warnings. It consumes
 * authoritative/trusted warnings and converts them into usable information.
 * If no official source is configured, we say so — we never invent a warning.
 */
import type { Alert, HazardType, Severity, ResolvedLocation, WarningsCheckStatus, WarningsInfo, WarningsSourceHealth } from "../core/models";
import type { AlertIngestionSource, AlertIngestionRecord } from "../providers/types";
import { logger } from "../logger";
import { providerError } from "../providers/types";
import { createAlertStore, type AlertStore } from "./alertStore";
import { pointInRing } from "../providers/cap";

const SEVERITIES: Severity[] = ["green", "yellow", "orange", "red"];
const HAZARDS = new Set<string>([
  "heavy_rain", "thunderstorm", "cyclone", "flood", "extreme_heat",
  "cold_wave", "lightning", "strong_wind", "fog", "other",
]);

function normalizeSeverity(raw: string): Severity | null {
  const s = raw.toLowerCase().trim();
  if (SEVERITIES.includes(s as Severity)) return s as Severity;
  if ((s as string) === "critical") return "red";
  if ((s as string) === "warning" || (s as string) === "moderate") return "orange";
  if ((s as string) === "advisory" || (s as string) === "info") return "yellow";
  return null;
}

function normalizeHazard(raw: string): HazardType {
  const s = raw.toLowerCase().trim();
  if (HAZARDS.has(s)) return s as HazardType;
  if (s.includes("rain")) return "heavy_rain";
  if (s.includes("thunder") || s.includes("storm")) return "thunderstorm";
  if (s.includes("cyclone")) return "cyclone";
  if (s.includes("flood")) return "flood";
  if (s.includes("heat") || s.includes("hot")) return "extreme_heat";
  if (s.includes("cold")) return "cold_wave";
  if (s.includes("lightning")) return "lightning";
  if (s.includes("wind")) return "strong_wind";
  if (s.includes("fog")) return "fog";
  return "other";
}

export interface ValidationResult {
  ok: boolean;
  errors: string[];
}

export function validateAlertRecord(rec: AlertIngestionRecord): ValidationResult {
  const errors: string[] = [];
  if (!rec.title) errors.push("title is required");
  if (!rec.description) errors.push("description is required");
  if (!normalizeSeverity(rec.severity)) errors.push(`invalid severity: ${rec.severity}`);
  if (isNaN(Date.parse(rec.issuedAt))) errors.push(`invalid issuedAt: ${rec.issuedAt}`);
  if (isNaN(Date.parse(rec.expiresAt))) errors.push(`invalid expiresAt: ${rec.expiresAt}`);
  if ((rec.affectedAreas ?? []).length === 0) errors.push("affectedAreas must be non-empty");
  return { ok: errors.length === 0, errors };
}

export type { AlertStore } from "./alertStore";
export { InMemoryAlertStore, createAlertStore } from "./alertStore";

interface AlertSourceConfig {
  source: AlertIngestionSource;
  store: AlertStore;
}

export class AlertService {
  private sources: AlertSourceConfig[] = [];
  /** time of the last *successful* check per source; failures never touch it */
  private lastIngestion: Map<string, string> = new Map();
  private lastAttempt: Map<string, string> = new Map();
  private lastError: Map<string, string> = new Map();
  private store: AlertStore;

  constructor(store?: AlertStore) {
    this.store = store ?? createAlertStore();
  }

  registerSource(source: AlertIngestionSource): void {
    this.sources.push({ source, store: this.store });
  }

  get configuredSources() {
    return this.sources.map((s) => ({ id: s.source.id, label: s.source.label, isDemo: s.source.isDemo }));
  }

  get lastIngestionTimes() {
    const out: Record<string, string> = {};
    for (const [k, v] of this.lastIngestion) out[k] = v;
    return out;
  }

  /** Run ingestion for one source. Returns { ingested, rejected } counts. */
  async ingest(sourceId?: string): Promise<{ source: string; ingested: number; rejected: number }[]> {
    const results: { source: string; ingested: number; rejected: number }[] = [];
    const target = sourceId ? this.sources.filter((s) => s.source.id === sourceId) : this.sources;
    for (const cfg of target) {
      const { source, store } = cfg;
      this.lastAttempt.set(source.id, new Date().toISOString());
      try {
        const records = await source.fetchAlerts();
        let ingested = 0;
        let rejected = 0;
        const seen = new Set<string>();
        const now = new Date();
        for (const rec of records) {
          const validation = validateAlertRecord(rec);
          if (!validation.ok) {
            rejected += 1;
            logger.warn("Rejected malformed alert record", { source: source.id, errors: validation.errors });
            continue;
          }
          const dedupKey = rec.sourceAlertId ?? `${rec.title}|${rec.issuedAt}`;
          if (seen.has(dedupKey)) {
            rejected += 1;
            continue;
          }
          seen.add(dedupKey);

          const severity = normalizeSeverity(rec.severity)!;
          const expiresAt = new Date(rec.expiresAt);
          const alert: Alert = {
            id: dedupKey,
            source: source.label,
            sourceAlertId: rec.sourceAlertId,
            hazardType: normalizeHazard(rec.hazardType),
            severity,
            title: rec.title,
            description: rec.description,
            instructions: rec.instructions,
            geometry: rec.geometry,
            authority: rec.authority,
            originalUrl: rec.originalUrl,
            certainty: rec.certainty,
            urgency: rec.urgency,
            affectedAreas: rec.affectedAreas,
            affectedDistricts: rec.affectedDistricts,
            issuedAt: new Date(rec.issuedAt).toISOString(),
            expiresAt: expiresAt.toISOString(),
            language: rec.language ?? "en",
            isActive: expiresAt.getTime() > now.getTime(),
            provenance: {
              provider: source.id,
              sourceLabel: source.label,
              sourceUrl: source.isDemo ? undefined : source.sourceUrl,
              retrievedAt: now.toISOString(),
              validFrom: new Date(rec.issuedAt).toISOString(),
              validUntil: expiresAt.toISOString(),
              isDemo: source.isDemo,
            },
            createdAt: now.toISOString(),
          };
          await store.upsert(alert);
          ingested += 1;
        }
        // What the source no longer lists has been cancelled or replaced.
        await store.retainOnly(source.label, seen);
        this.lastIngestion.set(source.id, now.toISOString());
        this.lastError.delete(source.id);
        results.push({ source: source.id, ingested, rejected });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.lastError.set(source.id, message);
        logger.error("Alert ingestion failed", { source: source.id, error: message });
        results.push({ source: source.id, ingested: 0, rejected: 0 });
      }
    }
    return results;
  }

  /** Active alerts matching a resolved location (area/district containment). */
  async getActiveForLocation(location: ResolvedLocation): Promise<Alert[]> {
    const now = Date.now();
    const all = await this.store.findActive();
    if (all.length === 0) return [];

    const matches = all.filter((a) => {
      if (!a.isActive || Date.parse(a.expiresAt) <= now || Date.parse(a.issuedAt) > now) return false;
      return alertCovers(a, location);
    });
    // deterministic ordering: strongest severity first, then soonest expiry
    const rank: Record<Severity, number> = { red: 0, orange: 1, yellow: 2, green: 3 };
    return matches.sort((a, b) => {
      const bySeverity = rank[a.severity] - rank[b.severity];
      if (bySeverity !== 0) return bySeverity;
      return Date.parse(a.expiresAt) - Date.parse(b.expiresAt);
    }).map(withoutOutline);
  }

  /** All active alerts (unfiltered). */
  async getAllActive(): Promise<Alert[]> {
    return (await this.store.findActive()).map(withoutOutline);
  }

  /** Simplified shapes for a map. The exact outlines are over a megabyte and stay on the server. */
  async getOutlines(): Promise<AlertOutline[]> {
    return (await this.store.findActive()).flatMap((a) => {
      const g = a.geometry as MultiPolygon | undefined;
      const rings = g?.type === "MultiPolygon" ? g.coordinates.map((poly) => coarseRing(poly[0])).filter((r): r is Ring => !!r) : [];
      return rings.length > 0 ? [{ id: a.id, title: a.title, severity: a.severity, expiresAt: a.expiresAt, coordinates: rings.map((r): Ring[] => [r]) }] : [];
    });
  }

  /** Honest answer when no official source is configured. */
  get officialWarningsConfigured(): boolean {
    return this.sources.some((s) => !s.source.isDemo);
  }

  /**
   * Return an honest status about the warnings check for a location.
   * "checked" only when every configured official source was fetched successfully
   * within the freshness window. Anything else must never be presented as an all-clear.
   */
  getWarningsInfo(location?: ResolvedLocation): WarningsInfo {
    const now = Date.now();
    const official = this.sources.filter((s) => !s.source.isDemo).map((s) => s.source);
    const sources: WarningsSourceHealth[] = official.map((s) => ({
      id: s.id,
      label: s.label,
      isDemo: false,
      lastAttemptAt: this.lastAttempt.get(s.id),
      lastSuccessAt: this.lastIngestion.get(s.id),
      lastError: this.lastError.get(s.id),
    }));
    if (official.length === 0) {
      return { status: "not_configured", officialConfigured: false, freshnessMinutes: 0, message: "No official warning source is configured.", sources };
    }

    // Only sources that serve this country say anything about it.
    const relevant = location ? official.filter((s) => !s.countryCodes || (location.countryCode && s.countryCodes.includes(location.countryCode))) : official;
    if (relevant.length === 0) {
      return {
        status: "not_configured", officialConfigured: true, coversLocation: false, freshnessMinutes: 0, sources,
        message: `No connected official warning source covers ${location?.country ?? "this location"}. Check the national weather service.`,
      };
    }
    const times = relevant.map((s) => Date.parse(this.lastIngestion.get(s.id) ?? ""));
    // The oldest check decides: one fresh source cannot vouch for another.
    const oldest = times.some((t) => Number.isNaN(t)) ? NaN : Math.min(...times);
    if (Number.isNaN(oldest)) {
      return { status: "unavailable", officialConfigured: true, coversLocation: true, freshnessMinutes: 0, sources, message: "Official warnings could not be checked. This is not an all-clear." };
    }
    const freshnessMinutes = Math.round((now - oldest) / 60_000);
    const fresh = freshnessMinutes <= 30;
    return {
      status: fresh ? "checked" : "stale",
      officialConfigured: true,
      coversLocation: true,
      checkedAt: new Date(oldest).toISOString(),
      freshnessMinutes,
      sources,
      message: fresh
        ? "Official warning sources were checked successfully."
        : `Official warnings were last checked ${freshnessMinutes} minutes ago. This is not an all-clear.`,
    };
  }
}

export type Position = [number, number];
type Ring = Position[];
interface MultiPolygon { type: string; coordinates: Ring[][] }
export interface AlertOutline extends Pick<Alert, "id" | "title" | "severity" | "expiresAt"> { coordinates: Ring[][] }

const withoutOutline = ({ geometry: _geometry, ...alert }: Alert): Alert => alert;

/** Points about 3 km apart. Null for slivers too small to see. */
export function coarseRing(ring: Ring | undefined, step = 0.03): Ring | null {
  if (!ring || ring.length < 4) return null;
  const [xs, ys] = [ring.map((p) => p[0]), ring.map((p) => p[1])];
  if (Math.max(...xs) - Math.min(...xs) < step && Math.max(...ys) - Math.min(...ys) < step) return null;
  const round = ([x, y]: [number, number]): [number, number] => [Math.round(x * 1000) / 1000, Math.round(y * 1000) / 1000];
  const out: Ring = [round(ring[0])];
  for (const p of ring) {
    const last = out[out.length - 1];
    if (Math.hypot(p[0] - last[0], p[1] - last[1]) >= step) out.push(round(p));
  }
  if (out.length < 3) return null;
  return [...out, out[0]];
}

const norm = (s: string | undefined) => (s ?? "").toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim();

/** Geometry decides when the alert has any; otherwise whole-word place names do. */
export function alertCovers(alert: Alert, location: ResolvedLocation): boolean {
  const g = alert.geometry as MultiPolygon | undefined;
  if (g?.type === "MultiPolygon" && Array.isArray(g.coordinates) && g.coordinates.length > 0) {
    return g.coordinates.some((poly) => poly[0] && pointInRing([location.longitude, location.latitude], poly[0]));
  }
  const named = [location.name, location.district].map(norm).filter((x) => x.length > 2);
  const state = norm(location.state);
  const mentions = (text: string, p: string) => ` ${text} `.includes(` ${p} `);
  // "8 districts of Rajasthan" does not say which; the alert's own text does.
  const wording = norm(`${alert.title} ${alert.description}`);
  return [...(alert.affectedAreas ?? []), ...(alert.affectedDistricts ?? [])].map(norm).filter(Boolean).some((area) => {
    if (area === state || named.some((p) => mentions(area, p))) return true;
    if (!state || !/\bdistricts? of\b/.test(area) || !mentions(area, state)) return false;
    // Without a known district the choice is between a missed and an extra warning: show it.
    return !location.district || named.some((p) => mentions(wording, p));
  });
}

/** Normalize a raw (possibly demo) alert into an Alert used by risk engine. */
export function alertSeverityRank(s: Severity | undefined): number {
  return s ? SEVERITIES.indexOf(s) : SEVERITIES.indexOf("green");
}

export { normalizeSeverity, normalizeHazard };

export async function createAlertServiceWithDemo(): Promise<AlertService> {
  const svc = new AlertService();
  const { createDemoProviders } = await import("../providers/demo");
  const providers = createDemoProviders();
  svc.registerSource(providers.alertSource);
  await svc.ingest();
  return svc;
}

export { providerError };