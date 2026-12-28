/**
 * WeatherGPT — Open-Meteo Marine Provider.
 *
 * Coastal and offshore marine intelligence:
 * Wave height, wave period, wave direction, swell, wind-wave interaction.
 *
 * Data source: https://open-meteo.com/en/docs/marine-weather-api
 * Licensed under CC-BY 4.0.
 *
 * NOTE: Output is model data and must NEVER be marketed as certified
 * navigational safety data. Disclaimers are strictly enforced.
 */
import { resilientFetch } from "../utils/http";
import type { ResolvedLocation, Provenance } from "../core/models";
import { FetchLike, providerError } from "./types";

export interface MarineObservation {
  location: ResolvedLocation;
  timestamp: string;
  isAvailable: boolean;
  waveHeightM?: number;
  waveDirectionDeg?: number;
  wavePeriodSeconds?: number;
  windWaveHeightM?: number;
  windWaveDirectionDeg?: number;
  windWavePeriodSeconds?: number;
  swellHeightM?: number;
  swellDirectionDeg?: number;
  swellPeriodSeconds?: number;
  seaConditionText: string;
  hourlyForecast?: Array<{
    time: string;
    waveHeightM?: number;
    wavePeriodSeconds?: number;
    waveDirectionDeg?: number;
  }>;
  disclaimer: string;
  provenance: Provenance;
}

export function seaStateCategory(waveHeightM?: number): string {
  if (waveHeightM === undefined || waveHeightM === null) return "Unknown";
  if (waveHeightM < 0.1) return "Calm (glassy)";
  if (waveHeightM < 0.5) return "Smooth (wavelets)";
  if (waveHeightM < 1.25) return "Slight";
  if (waveHeightM < 2.5) return "Moderate";
  if (waveHeightM < 4.0) return "Rough";
  if (waveHeightM < 6.0) return "Very rough";
  if (waveHeightM < 9.0) return "High";
  if (waveHeightM < 14.0) return "Very high";
  return "Phenomenal";
}

interface MarineApiResponse {
  current?: {
    time?: string;
    wave_height?: number;
    wave_direction?: number;
    wave_period?: number;
    wind_wave_height?: number;
    wind_wave_direction?: number;
    wind_wave_period?: number;
    swell_wave_height?: number;
    swell_wave_direction?: number;
    swell_wave_period?: number;
  };
  hourly?: {
    time?: string[];
    wave_height?: number[];
    wave_direction?: number[];
    wave_period?: number[];
  };
}

export class OpenMeteoMarineProvider {
  readonly id = "open-meteo-marine";
  readonly label = "Open-Meteo Marine Weather (ECMWF WAM / GFS-Wave)";
  readonly isDemo = false;

  private fetchImpl: FetchLike;
  private baseUrl = "https://marine-api.open-meteo.com/v1/marine";

  constructor(opts: { fetchImpl?: FetchLike } = {}) {
    this.fetchImpl = opts.fetchImpl ?? resilientFetch;
  }

  async getMarine(location: ResolvedLocation, opts?: { timeoutMs?: number }): Promise<MarineObservation> {
    const timeout = opts?.timeoutMs ?? 10_000;
    const url =
      `${this.baseUrl}?latitude=${location.latitude}&longitude=${location.longitude}` +
      `&current=wave_height,wave_direction,wave_period,wind_wave_height,wind_wave_direction,wind_wave_period,swell_wave_height,swell_wave_direction,swell_wave_period` +
      `&hourly=wave_height,wave_direction,wave_period` +
      `&timezone=${encodeURIComponent(location.timezone ?? "auto")}` +
      `&forecast_days=2`;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeout);

    const now = new Date();
    const provenance: Provenance = {
      provider: this.id,
      sourceLabel: this.label,
      sourceUrl: "https://open-meteo.com/en/docs/marine-weather-api",
      retrievedAt: now.toISOString(),
      validFrom: now.toISOString(),
      validUntil: new Date(now.getTime() + 60 * 60_000).toISOString(),
      dataVersion: "open-meteo-marine-v1",
      isDemo: false,
    };

    const disclaimer =
      "Model data only. NOT certified for maritime navigation, port clearance, or life-safety decisions. Always consult local maritime/coast guard authorities.";

    try {
      const res = await this.fetchImpl(url, { signal: controller.signal });
      if (!res.ok) {
        throw providerError(this.id, `Marine API returned HTTP ${res.status}`, { status: res.status, retryable: res.status >= 500 || res.status === 429 });
      }

      const data = (await res.json()) as MarineApiResponse;
      if (!data.current || data.current.wave_height === undefined || data.current.wave_height === null) {
        return {
          location,
          timestamp: now.toISOString(),
          isAvailable: false,
          seaConditionText: "No marine data here (inland or outside the wave model)",
          disclaimer,
          provenance,
        };
      }

      const c = data.current;
      const hourly = (data.hourly?.time ?? []).slice(0, 48).map((t, idx) => ({
        time: t,
        waveHeightM: data.hourly?.wave_height?.[idx] ?? undefined,
        wavePeriodSeconds: data.hourly?.wave_period?.[idx] ?? undefined,
        waveDirectionDeg: data.hourly?.wave_direction?.[idx] ?? undefined,
      }));

      return {
        location,
        timestamp: c.time ?? now.toISOString(),
        isAvailable: true,
        waveHeightM: c.wave_height ?? undefined,
        waveDirectionDeg: c.wave_direction ?? undefined,
        wavePeriodSeconds: c.wave_period ?? undefined,
        windWaveHeightM: c.wind_wave_height ?? undefined,
        windWaveDirectionDeg: c.wind_wave_direction ?? undefined,
        windWavePeriodSeconds: c.wind_wave_period ?? undefined,
        swellHeightM: c.swell_wave_height ?? undefined,
        swellDirectionDeg: c.swell_wave_direction ?? undefined,
        swellPeriodSeconds: c.swell_wave_period ?? undefined,
        seaConditionText: seaStateCategory(c.wave_height),
        hourlyForecast: hourly,
        disclaimer,
        provenance,
      };
    } catch (err) {
      if ((err as Error).name === "AbortError") {
        throw providerError(this.id, `Marine request timed out after ${timeout}ms`, { retryable: true, cause: err });
      }
      if ((err as Error).name === "ProviderError") throw err;
      throw providerError(this.id, `Marine request failed: ${(err as Error).message}`, { retryable: true, cause: err });
    } finally {
      clearTimeout(timer);
    }
  }
}
