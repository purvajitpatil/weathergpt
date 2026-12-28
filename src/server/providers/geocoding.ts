/**
 * WeatherGPT — Open-Meteo geocoding provider.
 *
 * Forward search: https://geocoding-api.open-meteo.com (GeoNames-derived,
 * city-level coordinates, timezone, admin1/admin2, country code).
 * Reverse geocoding: OpenStreetMap Nominatim (usage policy: max 1 req/s,
 * identifying User-Agent, results cached server-side for 24h).
 *
 * Docs: https://open-meteo.com/en/docs/geocoding-api
 *       https://operations.osmfoundation.org/policies/nominatim/
 */
import { resilientFetch } from "../utils/http";
import tzLookup from "@photostructure/tz-lookup";
import type { ResolvedLocation } from "../core/models";
import { GeolocationProvider, FetchLike, providerError } from "./types";

interface GeocodingResult {
  id: number;
  name: string;
  latitude: number;
  longitude: number;
  country?: string;
  country_code?: string;
  admin1?: string;
  admin2?: string;
  admin3?: string;
  timezone?: string;
  postcodes?: string[];
  feature_code?: string;
  elevation?: number;
  population?: number;
}

interface GeocodingResponse {
  results?: GeocodingResult[];
}

export interface OpenMeteoGeocodingOptions {
  baseUrl?: string;
  nominatimBaseUrl?: string;
  nominatimSearchBaseUrl?: string;
  fetchImpl?: FetchLike;
}

interface NominatimSearchResult {
  lat?: string;
  lon?: string;
  name?: string;
  type?: string;
  display_name?: string;
  address?: {
    city?: string;
    town?: string;
    village?: string;
    municipality?: string;
    county?: string;
    state_district?: string;
    state?: string;
    country?: string;
    country_code?: string;
    postcode?: string;
  };
}

/** Timezone lookup for coordinates; returns undefined when lookup fails. */
export function timezoneForCoordinates(lat: number, lon: number): string | undefined {
  try {
    return tzLookup(lat, lon);
  } catch {
    return undefined;
  }
}

function normalizeLanguage(lang?: string): string {
  if (!lang) return "en";
  const base = lang.toLowerCase().split("-")[0];
  return ["en", "hi", "mr", "ta", "te", "bn", "gu", "kn", "fr", "de", "es", "ja", "zh", "ar", "pt", "ru"].includes(base)
    ? base
    : "en";
}

/** "Tokyo, Japan", not "Tokyo, Tokyo, Japan" */
const placeLabel = (...parts: (string | undefined)[]) => parts.filter((p, i) => p && p !== parts[i - 1] && !parts.slice(0, i).includes(p)).join(", ");

export class OpenMeteoGeocodingProvider implements GeolocationProvider {
  readonly id = "open-meteo-geocoding";
  readonly isDemo = false;
  private fetchImpl: FetchLike;
  private baseUrl: string;
  private nominatimBaseUrl: string;
  private nominatimSearchBaseUrl: string;
  /** NOMINATIM_USAGE_POLICY: at most 1 request/second to the public instance. */
  private nominatimMinIntervalMs = 1_050;
  private lastNominatimAt = 0;

  constructor(opts: OpenMeteoGeocodingOptions = {}) {
    this.fetchImpl = opts.fetchImpl ?? resilientFetch;
    this.baseUrl = opts.baseUrl ?? "https://geocoding-api.open-meteo.com/v1/search";
    this.nominatimBaseUrl = opts.nominatimBaseUrl ?? "https://nominatim.openstreetmap.org/reverse";
    this.nominatimSearchBaseUrl =
      opts.nominatimSearchBaseUrl ??
      this.nominatimBaseUrl.replace(/\/reverse\/?$/, "/search");
  }

  /** Serialize Nominatim calls so the public instance's 1 req/s policy is respected. */
  private async waitForNominatimSlot(): Promise<void> {
    // Reserve the slot before waiting, so concurrent callers queue up behind each other.
    const slot = Math.max(Date.now(), this.lastNominatimAt + this.nominatimMinIntervalMs);
    this.lastNominatimAt = slot;
    const wait = slot - Date.now();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  }

  /** Forward search via OpenStreetMap Nominatim (villages, talukas, postal areas). */
  private async nominatimSearch(
    query: string,
    opts: { timeoutMs: number; language: string; count: number }
  ): Promise<ResolvedLocation[]> {
    await this.waitForNominatimSlot();
    const url =
      `${this.nominatimSearchBaseUrl}?q=${encodeURIComponent(query)}&format=jsonv2&limit=${opts.count}` +
      `&addressdetails=1&accept-language=${encodeURIComponent(opts.language)}`;
    const data = await this.getJson<NominatimSearchResult[]>(url, opts.timeoutMs, {
      "Accept-Language": opts.language,
    });
    if (!Array.isArray(data)) return [];
    const out: ResolvedLocation[] = [];
    for (const r of data) {
      const lat = Number(r.lat);
      const lon = Number(r.lon);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
      const addr = r.address ?? {};
      const name =
        addr.city || addr.town || addr.village || addr.municipality || r.name || addr.county || r.display_name?.split(",")[0] || `${lat.toFixed(2)}, ${lon.toFixed(2)}`;
      out.push({
        name,
        featureCode: r.type,
        district: addr.state_district || addr.county,
        state: addr.state,
        country: addr.country,
        countryCode: addr.country_code?.toUpperCase(),
        postalCode: addr.postcode,
        latitude: lat,
        longitude: lon,
        timezone: timezoneForCoordinates(lat, lon),
        fullLabel: placeLabel(name, addr.state, addr.country),
        source: "nominatim",
        isDemo: false,
      });
    }
    return out;
  }

  private async getJson<T>(url: string, timeoutMs: number, headers?: Record<string, string>): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await this.fetchImpl(url, {
        signal: controller.signal,
        headers: { Accept: "application/json", ...headers },
      });
      if (!res.ok) {
        throw providerError(this.id, `Geocoding returned HTTP ${res.status}`, {
          status: res.status,
          retryable: res.status >= 500 || res.status === 429,
        });
      }
      return (await res.json()) as T;
    } catch (err) {
      if ((err as Error).name === "AbortError") {
        throw providerError(this.id, `Geocoding request timed out after ${timeoutMs}ms`, { retryable: true, cause: err });
      }
      if ((err as { name?: string }).name === "ProviderError") throw err;
      throw providerError(this.id, `Geocoding request failed: ${(err as Error).message}`, { retryable: true, cause: err });
    } finally {
      clearTimeout(timer);
    }
  }

  toResolved(r: GeocodingResult): ResolvedLocation {
    return {
      name: r.name,
      district: r.admin2 ?? r.admin3,
      state: r.admin1,
      country: r.country,
      countryCode: r.country_code?.toUpperCase(),
      postalCode: r.postcodes?.[0],
      population: r.population,
      featureCode: r.feature_code,
      elevationM: typeof r.elevation === "number" && r.elevation !== 9999 ? r.elevation : undefined,
      latitude: r.latitude,
      longitude: r.longitude,
      timezone: r.timezone ?? timezoneForCoordinates(r.latitude, r.longitude),
      fullLabel: placeLabel(r.name, r.admin1, r.country),
      source: this.id,
      isDemo: false,
    };
  }

  /** Returns up to `count` (max 20) disambiguated candidates worldwide. */
  async search(query: string, opts?: { timeoutMs?: number; language?: string; count?: number }): Promise<ResolvedLocation[]> {
    const timeout = opts?.timeoutMs ?? 8_000;
    const count = Math.min(20, Math.max(1, opts?.count ?? 8));
    const language = normalizeLanguage(opts?.language);
    const url = `${this.baseUrl}?name=${encodeURIComponent(query)}&count=${count}&language=${language}&format=json`;
    let mapped: ResolvedLocation[] = [];
    let failure: unknown;
    try {
      const data = await this.getJson<GeocodingResponse>(url, timeout);
      mapped = (data.results ?? []).slice(0, count).map((r) => this.toResolved(r));
    } catch (err) {
      failure = err; // not fatal: the OSM fallback below may still answer
    }
    if (mapped.length > 0) return mapped;
    // Open-Meteo's GeoNames index is city/town level. Fall back to Nominatim for
    // villages, talukas and "Place, Region" strings so saved locations stay resolvable.
    try {
      return await this.nominatimSearch(query, { timeoutMs: timeout, language, count });
    } catch (err) {
      // Both services down is an outage, not "no such place".
      if (failure) throw err;
      return mapped;
    }
  }

  /** Reverse geocode via OpenStreetMap Nominatim (worldwide, address-level). */
  async reverse(lat: number, lon: number, opts?: { timeoutMs?: number; language?: string }): Promise<ResolvedLocation | null> {
    const timeout = opts?.timeoutMs ?? 6_000;
    const language = normalizeLanguage(opts?.language);
    const url =
      `${this.nominatimBaseUrl}?format=jsonv2&lat=${lat}&lon=${lon}&zoom=10&addressdetails=1` +
      `&accept-language=${encodeURIComponent(language)}`;
    await this.waitForNominatimSlot();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const res = await this.fetchImpl(url, {
        signal: controller.signal,
        headers: {
          Accept: "application/json",
          "Accept-Language": language,
        },
      });
      if (!res.ok) return null;
      const data = (await res.json()) as {
        name?: string;
        display_name?: string;
        address?: {
          city?: string;
          town?: string;
          village?: string;
          municipality?: string;
          county?: string;
          state_district?: string;
          state?: string;
          country?: string;
          country_code?: string;
          postcode?: string;
        };
      };
      const addr = data.address ?? {};
      const name = addr.city || addr.town || addr.village || addr.municipality || data.name || `${lat.toFixed(2)}, ${lon.toFixed(2)}`;
      const state = addr.state;
      const country = addr.country;
      return {
        name,
        district: addr.state_district || addr.county,
        state,
        country,
        countryCode: addr.country_code?.toUpperCase(),
        postalCode: addr.postcode,
        latitude: lat,
        longitude: lon,
        timezone: timezoneForCoordinates(lat, lon),
        fullLabel: placeLabel(name, state, country),
        source: "nominatim",
        isDemo: false,
      };
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
}
