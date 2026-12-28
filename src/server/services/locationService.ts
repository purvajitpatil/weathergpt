/**
 * WeatherGPT — Location intelligence.
 *
 * Turns free-text place input ("Udya Pune la", "delhi", "पुणे", "13.08,80.27")
 * into a ResolvedLocation using, in priority order:
 *   1. coordinate pairs
 *   2. cache
 *   3. built-in multilingual alias map (exact names only; offline, fast)
 *   4. the geocoding provider, worldwide
 * Names that fit several sizeable places are reported as ambiguous, never guessed.
 */
import { CacheService } from "../cache";
import { getRegistry } from "../providers";
import { timezoneForCoordinates } from "../providers/geocoding";
import type { GeolocationProvider } from "../providers/types";
import type { ResolvedLocation } from "../core/models";

interface AliasEntry {
  name: string;
  state?: string;
  country?: string;
  countryCode?: string;
  latitude: number;
  longitude: number;
  timezone: string;
  aliases: string[];
}

/**
 * India-focused multilingual alias map. Coordinates are real, well-known
 * city coordinates (facts). These provide instant offline resolution and
 * multilingual/code-mixed matching; geocoding remains the authoritative path.
 */
const CITY_ALIASES: AliasEntry[] = [
  { name: "Pune", state: "Maharashtra", country: "India", countryCode: "IN", latitude: 18.5204, longitude: 73.8567, timezone: "Asia/Kolkata", aliases: ["pune", "poona", "पुणे", "पुण्या", "पुना", "पूना"] },
  { name: "Mumbai", state: "Maharashtra", country: "India", countryCode: "IN", latitude: 19.076, longitude: 72.8777, timezone: "Asia/Kolkata", aliases: ["mumbai", "bombay", "मुंबई", "बॉम्बे"] },
  { name: "Nagpur", state: "Maharashtra", country: "India", countryCode: "IN", latitude: 21.1458, longitude: 79.0882, timezone: "Asia/Kolkata", aliases: ["nagpur", "नागपूर", "नागपुर"] },
  { name: "New Delhi", state: "Delhi", country: "India", countryCode: "IN", latitude: 28.6139, longitude: 77.209, timezone: "Asia/Kolkata", aliases: ["delhi", "new delhi", "दिल्ली", "नई दिल्ली"] },
  { name: "Bengaluru", state: "Karnataka", country: "India", countryCode: "IN", latitude: 12.9716, longitude: 77.5946, timezone: "Asia/Kolkata", aliases: ["bengaluru", "bengalooru", "bangalore", "बेंगलुरु", "बेंगळूरू", "ಬೆಂಗಳೂರು"] },
  { name: "Chennai", state: "Tamil Nadu", country: "India", countryCode: "IN", latitude: 13.0827, longitude: 80.2707, timezone: "Asia/Kolkata", aliases: ["chennai", "madras", "चेन्नई", "சென்னை"] },
  // "hyderabad" is left out on purpose: Hyderabad in Pakistan is also a large city, so the geocoder must ask.
  { name: "Hyderabad", state: "Telangana", country: "India", countryCode: "IN", latitude: 17.385, longitude: 78.4867, timezone: "Asia/Kolkata", aliases: ["हैदराबाद", "హైదరాబాద్"] },
  { name: "Kolkata", state: "West Bengal", country: "India", countryCode: "IN", latitude: 22.5726, longitude: 88.3639, timezone: "Asia/Kolkata", aliases: ["kolkata", "calcutta", "कोलकाता", "কলকাতা"] },
  { name: "Kochi", state: "Kerala", country: "India", countryCode: "IN", latitude: 9.9312, longitude: 76.2673, timezone: "Asia/Kolkata", aliases: ["kochi", "cochin", "കൊച്ചി"] },
  { name: "Trivandrum", state: "Kerala", country: "India", countryCode: "IN", latitude: 8.5241, longitude: 76.9366, timezone: "Asia/Kolkata", aliases: ["trivandrum", "thiruvananthapuram", "तिरुवनंतपुरम"] },
  { name: "Manali", state: "Himachal Pradesh", country: "India", countryCode: "IN", latitude: 32.2396, longitude: 77.1887, timezone: "Asia/Kolkata", aliases: ["manali", "मनाली"] },
  { name: "Jaipur", state: "Rajasthan", country: "India", countryCode: "IN", latitude: 26.9124, longitude: 75.7873, timezone: "Asia/Kolkata", aliases: ["jaipur", "जयपुर"] },
  { name: "Lucknow", state: "Uttar Pradesh", country: "India", countryCode: "IN", latitude: 26.8467, longitude: 80.9462, timezone: "Asia/Kolkata", aliases: ["lucknow", "लखनऊ"] },
  { name: "Agra", state: "Uttar Pradesh", country: "India", countryCode: "IN", latitude: 27.1767, longitude: 78.0081, timezone: "Asia/Kolkata", aliases: ["agra", "आगरा"] },
  { name: "Varanasi", state: "Uttar Pradesh", country: "India", countryCode: "IN", latitude: 25.3176, longitude: 82.9739, timezone: "Asia/Kolkata", aliases: ["varanasi", "benares", "kashi", "वाराणसी", "काशी"] },
  { name: "Ahmedabad", state: "Gujarat", country: "India", countryCode: "IN", latitude: 23.0225, longitude: 72.5714, timezone: "Asia/Kolkata", aliases: ["ahmedabad", "अहमदाबाद", "અમદાવાદ"] },
  { name: "Surat", state: "Gujarat", country: "India", countryCode: "IN", latitude: 21.1702, longitude: 72.8311, timezone: "Asia/Kolkata", aliases: ["surat", "सूरत", "સુરત"] },
  { name: "Bhopal", state: "Madhya Pradesh", country: "India", countryCode: "IN", latitude: 23.2599, longitude: 77.4126, timezone: "Asia/Kolkata", aliases: ["bhopal", "भोपाल"] },
  { name: "Indore", state: "Madhya Pradesh", country: "India", countryCode: "IN", latitude: 22.7196, longitude: 75.8577, timezone: "Asia/Kolkata", aliases: ["indore", "इंदौर", "इंदूर"] },
  { name: "Patna", state: "Bihar", country: "India", countryCode: "IN", latitude: 25.5941, longitude: 85.1376, timezone: "Asia/Kolkata", aliases: ["patna", "पटना"] },
  { name: "Guwahati", state: "Assam", country: "India", countryCode: "IN", latitude: 26.1445, longitude: 91.7362, timezone: "Asia/Kolkata", aliases: ["guwahati", "गुवाहाटी"] },
  { name: "Panaji", state: "Goa", country: "India", countryCode: "IN", latitude: 15.4909, longitude: 73.8278, timezone: "Asia/Kolkata", aliases: ["panaji", "panjim", "goa", "पणजी"] },
  { name: "Jodhpur", state: "Rajasthan", country: "India", countryCode: "IN", latitude: 26.2389, longitude: 73.0243, timezone: "Asia/Kolkata", aliases: ["jodhpur", "जोधपुर"] },
  { name: "Mysuru", state: "Karnataka", country: "India", countryCode: "IN", latitude: 12.2958, longitude: 76.6394, timezone: "Asia/Kolkata", aliases: ["mysuru", "mysore", "ಮೈಸೂರು"] },
];

function normalizeText(s: string): string {
  return s
    .toLowerCase()
    .trim()
    .replace(/[\,\;\:\?\.\!_\-\+]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function buildAliasIndex(): { alias: string; entry: AliasEntry }[] {
  const index: { alias: string; entry: AliasEntry }[] = [];
  for (const entry of CITY_ALIASES) {
    for (const alias of entry.aliases) {
      index.push({ alias: normalizeText(alias), entry });
    }
  }
  return index;
}

const ALIAS_INDEX = buildAliasIndex();

/** Exact alias match for a place name typed on its own. */
function findInAliasIndex(query: string): ResolvedLocation | null {
  const q = normalizeText(query);
  const exact = ALIAS_INDEX.find((i) => i.alias === q);
  return exact ? toResolved(exact.entry, "alias-map") : null;
}

/** Alias mentioned as a whole word inside a sentence ("will it rain in पुणे"). */
export function findAliasMention(text: string): ResolvedLocation | null {
  const q = ` ${normalizeText(text)} `;
  let best: { alias: string; entry: AliasEntry } | null = null;
  for (const item of ALIAS_INDEX) {
    if (item.alias.length < 3 || (best && item.alias.length <= best.alias.length)) continue;
    // Latin names must stand alone. Indian scripts attach case endings ("मुंबईत"), so only the start is anchored.
    const latin = /^[a-z ]+$/.test(item.alias);
    if (q.includes(latin ? ` ${item.alias} ` : ` ${item.alias}`)) best = item;
  }
  return best ? toResolved(best.entry, "alias-map") : null;
}

function toResolved(entry: AliasEntry, source: string): ResolvedLocation {
  return {
    name: entry.name,
    state: entry.state,
    country: entry.country,
    countryCode: entry.countryCode,
    latitude: entry.latitude,
    longitude: entry.longitude,
    timezone: entry.timezone,
    fullLabel: [entry.name, entry.state, entry.country].filter(Boolean).join(", "),
    source,
    isDemo: false,
  };
}

const ADMIN_SUFFIX_RE =
  /\b(taluka|taluk|tehsil|tahsil|district|dist\.?|block|mandal|village|town|city|municipality|subdivision)\b/gi;

/**
 * Simpler spellings of a free-text place, tried only when the exact query
 * returns nothing. "Pen Taluka, Maharashtra" → ["Pen, Maharashtra", "Pen", "Pen Taluka"].
 */
export function placeQueryVariants(raw: string): string[] {
  const base = raw.trim().toLowerCase();
  const parts = raw
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length === 0) return [];
  const out: string[] = [];
  const push = (s: string) => {
    const t = s.replace(/\s+/g, " ").replace(/^[,\s]+|[,\s]+$/g, "").trim();
    if (!t || t.toLowerCase() === base) return;
    if (!out.some((x) => x.toLowerCase() === t.toLowerCase())) out.push(t);
  };
  const stripped = parts
    .map((p) => p.replace(ADMIN_SUFFIX_RE, "").replace(/\s+/g, " ").trim())
    .filter(Boolean);
  if (stripped.length > 0) {
    push(stripped.join(", "));
    for (let n = stripped.length - 1; n >= 1; n--) push(stripped.slice(0, n).join(", "));
  }
  for (let n = parts.length - 1; n >= 1; n--) push(parts.slice(0, n).join(", "));
  return out.slice(0, 4);
}

const COORD_RE = /^\(?\s*([+-]?\d{1,2}(?:\.\d+)?)\s*°?\s*([NS])?\s*[,;\s]\s*([+-]?\d{1,3}(?:\.\d+)?)\s*°?\s*([EW])?\s*\)?$/i;

export function parseCoordinates(query: string): { lat: number; lon: number } | null {
  const m = query.trim().match(COORD_RE);
  if (!m) return null;
  const lat = parseFloat(m[1]) * (m[2]?.toUpperCase() === "S" ? -1 : 1);
  const lon = parseFloat(m[3]) * (m[4]?.toUpperCase() === "W" ? -1 : 1);
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return { lat, lon };
}

export function coordinateLocation(lat: number, lon: number): ResolvedLocation {
  const label = `${lat.toFixed(2)}, ${lon.toFixed(2)}`;
  return {
    name: label,
    latitude: lat,
    longitude: lon,
    timezone: timezoneForCoordinates(lat, lon),
    fullLabel: label,
    source: "user-coordinates",
    isDemo: false,
  };
}

export type Resolution =
  | { status: "resolved"; location: ResolvedLocation }
  | { status: "ambiguous"; candidates: ResolvedLocation[] }
  | { status: "not_found" }
  | { status: "unavailable"; message: string };

const COUNTRY_SHORT: Record<string, string> = { usa: "us", uk: "gb", uae: "ae", "united states of america": "us" };

/** Does "Illinois", "IL"-less region, country name or ISO code describe this place? */
function matchesQualifier(loc: ResolvedLocation, qualifier: string): boolean {
  const q = normalizeText(qualifier);
  if (!q) return true;
  const code = COUNTRY_SHORT[q] ?? q;
  if (loc.countryCode?.toLowerCase() === code) return true;
  return [loc.state, loc.district, loc.country].some((f) => f && normalizeText(f).startsWith(q));
}

/**
 * A bare name is ambiguous when another place with exactly that name has at least a
 * tenth of the leader's population: "Springfield" asks, "Paris" does not.
 */
export function judgeCandidates(query: string, found: ResolvedLocation[]): Resolution {
  if (found.length === 0) return { status: "not_found" };
  const [name, ...qualifiers] = query.split(",").map((p) => p.trim()).filter(Boolean);
  let pool = found.filter((f) => qualifiers.every((q) => matchesQualifier(f, q)));
  if (pool.length === 0) pool = found;
  const wanted = normalizeText(name ?? query);
  const same = pool.filter((f) => normalizeText(f.name) === wanted);
  if (same.length > 0) pool = same;
  pool = [...pool].sort((a, b) => (b.population ?? 0) - (a.population ?? 0));
  const [top, ...rest] = pool;
  // A country or capital is what people mean by its own name.
  if (/^(PCLI|PPLC|country)$/.test(top.featureCode ?? "") && qualifiers.length === 0) return { status: "resolved", location: top };
  const topPop = top.population ?? 0;
  const rivals = rest.filter((r) => {
    if (haversineKm(top.latitude, top.longitude, r.latitude, r.longitude) < 25) return false; // same place, listed twice
    return topPop === 0 ? true : (r.population ?? 0) >= topPop / 10;
  });
  if (rivals.length === 0) return { status: "resolved", location: top };
  return { status: "ambiguous", candidates: [top, ...rivals].slice(0, 6) };
}

export class LocationService {
  constructor(private cache: CacheService, private geocoder?: GeolocationProvider) {}

  private provider(): GeolocationProvider {
    return this.geocoder ?? getRegistry().geocoding;
  }

  /** Resolve text to one place, or say that it is ambiguous, unknown, or that geocoding is down. */
  async resolveDetailed(rawQuery: string, opts?: { timeoutMs?: number; language?: string }): Promise<Resolution> {
    const query = rawQuery.trim().slice(0, 200);
    if (!query) return { status: "not_found" };

    const coords = parseCoordinates(query);
    if (coords) return { status: "resolved", location: coordinateLocation(coords.lat, coords.lon) };

    const cacheKey = `${this.provider().id}:${this.cache.key.geo(query)}:v3`;
    const cached = await this.cache.get<Resolution>(cacheKey);
    if (cached) return cached;

    const alias = findInAliasIndex(query);
    if (alias) return { status: "resolved", location: alias };

    let result: Resolution;
    try {
      result = judgeCandidates(query, await this.searchProvider(query, { ...opts, count: 20 }));
    } catch (err) {
      return { status: "unavailable", message: (err as Error).message };
    }
    await this.cache.set(cacheKey, result, result.status === "not_found" ? 600 : this.cacheTtl.geo);
    return result;
  }

  /** Convenience for callers that only accept one certain answer. Ambiguous names give null. */
  async resolve(rawQuery: string, opts?: { timeoutMs?: number }): Promise<ResolvedLocation | null> {
    const r = await this.resolveDetailed(rawQuery, opts);
    return r.status === "resolved" ? r.location : null;
  }

  private async searchProvider(query: string, opts: { timeoutMs?: number; language?: string; count: number }): Promise<ResolvedLocation[]> {
    const geocoder = this.provider();
    const request = { timeoutMs: opts.timeoutMs ?? 8_000, language: opts.language, count: opts.count };
    const [name, ...qualifiers] = query.split(",").map((p) => p.trim()).filter(Boolean);
    if (qualifiers.length > 0 && name) {
      // "Springfield, Illinois": search the name widely, then keep the requested region.
      const matched = (await geocoder.search(name, { ...request, count: 20 })).filter((r) => qualifiers.every((q) => matchesQualifier(r, q)));
      if (matched.length > 0) return matched;
    }
    let results = await geocoder.search(query, request);
    for (const variant of placeQueryVariants(query).slice(0, 3)) {
      if (results.length > 0) break;
      results = await geocoder.search(variant, request);
    }
    return results;
  }

  /** Worldwide candidates for the search box. Throws when geocoding is down and nothing is known offline. */
  async searchMany(rawQuery: string, opts?: { timeoutMs?: number; language?: string; count?: number }): Promise<ResolvedLocation[]> {
    const query = rawQuery.trim().slice(0, 200);
    if (!query) return [];
    const limit = Math.min(20, Math.max(1, opts?.count ?? 8));
    const coords = parseCoordinates(query);
    if (coords) return [await this.describe(coords.lat, coords.lon, opts)];

    const results: ResolvedLocation[] = [];
    const push = (loc: ResolvedLocation) => {
      const duplicate = results.some((r) => normalizeText(r.name) === normalizeText(loc.name)
        && haversineKm(r.latitude, r.longitude, loc.latitude, loc.longitude) < 15);
      if (!duplicate) results.push(loc);
    };
    const alias = findInAliasIndex(query);
    if (alias) push(alias);
    try {
      (await this.searchProvider(query, { ...opts, count: limit })).forEach(push);
    } catch (err) {
      if (results.length === 0) throw err;
    }
    return results.slice(0, limit);
  }

  /** Reverse geocode, falling back to "Near X" from the offline list. The caller's coordinates are never changed. */
  async reverseGeocode(lat: number, lon: number, opts?: { timeoutMs?: number; language?: string }): Promise<ResolvedLocation | null> {
    const geocoder = this.provider();
    const cacheKey = `revgeo:${geocoder.id}:${opts?.language ?? "en"}:${lat.toFixed(3)}:${lon.toFixed(3)}`;
    const at = (loc: ResolvedLocation): ResolvedLocation => ({ ...loc, latitude: lat, longitude: lon });
    const cached = await this.cache.get<ResolvedLocation>(cacheKey);
    if (cached) return at(cached);
    if (!geocoder.isDemo) {
      try {
        const rev = await geocoder.reverse(lat, lon, opts);
        if (rev) {
          await this.cache.set(cacheKey, rev, this.cacheTtl.geo);
          return at(rev);
        }
      } catch {
        /* the offline list below is still useful */
      }
    }
    const known = reverseGeocodeKnown(lat, lon);
    if (!known) return null;
    const { distanceKm, ...city } = known;
    const near = distanceKm > 10;
    return at({
      ...city,
      name: near ? `Near ${city.name}` : city.name,
      fullLabel: near ? `Near ${city.fullLabel}` : city.fullLabel,
      nearestKnownPlaceKm: distanceKm,
      timezone: timezoneForCoordinates(lat, lon) ?? city.timezone,
    });
  }

  /** Always returns a usable place for coordinates, named when possible. */
  async describe(lat: number, lon: number, opts?: { timeoutMs?: number; language?: string }): Promise<ResolvedLocation> {
    return (await this.reverseGeocode(lat, lon, opts)) ?? coordinateLocation(lat, lon);
  }

  private cacheTtl = { geo: 86_400 }; // 24h in seconds
}

export function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function reverseGeocodeKnown(lat: number, lon: number, maxDistanceKm = 100): (ResolvedLocation & { distanceKm: number }) | null {
  let best: { entry: AliasEntry; dist: number } | null = null;
  for (const entry of CITY_ALIASES) {
    const dist = haversineKm(lat, lon, entry.latitude, entry.longitude);
    if (dist <= maxDistanceKm && (!best || dist < best.dist)) {
      best = { entry, dist };
    }
  }
  if (!best) return null;
  return {
    ...toResolved(best.entry, "reverse-geocode-index"),
    distanceKm: Math.round(best.dist * 10) / 10,
  };
}

export { findInAliasIndex };

/** @internal for tests */
export { CITY_ALIASES, normalizeText };