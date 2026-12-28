/**
 * WeatherGPT — Weather data fetcher.
 *
 * Order of preference for every request:
 *   1. fresh cache
 *   2. primary provider
 *   3. fallback providers (provenance.fallbackReason says why)
 *   4. the last good answer, whose expired `validUntil` makes it STALE
 *   5. an error, which callers present as UNAVAILABLE
 *
 * Demo data is never used as a substitute.
 */
import type { ResolvedLocation, WeatherObservation, WeatherForecast, AirQualityObservation, Provenance } from "../core/models";
import type { WeatherProvider } from "../providers/types";
import { CacheService } from "../cache";
import { logger } from "../logger";

interface Ttl {
  current: number;
  forecast: number;
  aqi: number;
}

const DEFAULT_TTL: Ttl = { current: 300, forecast: 900, aqi: 1800 };
/** How long an expired answer may still be shown (labelled STALE) during an outage. */
const STALE_TTL: Ttl = { current: 3 * 3600, forecast: 24 * 3600, aqi: 12 * 3600 };

export class WeatherDataFetcher {
  private inFlight = new Map<string, Promise<unknown>>();
  private ttl: Ttl;

  constructor(
    private cache: CacheService,
    private getProvider: () => WeatherProvider,
    ttl: Partial<Ttl> = {},
    private getFallbacks: () => WeatherProvider[] = () => []
  ) {
    this.ttl = { ...DEFAULT_TTL, ...ttl };
  }

  private async load<T extends { provenance: Provenance }>(
    kind: keyof Ttl,
    key: string,
    providers: WeatherProvider[],
    call: (p: WeatherProvider) => Promise<T>
  ): Promise<T> {
    const cached = await this.cache.get<T>(key);
    if (cached) return cached;
    const running = this.inFlight.get(key) as Promise<T> | undefined;
    if (running) return running;

    const work = (async () => {
      const errors: string[] = [];
      for (const provider of providers) {
        try {
          let value = await call(provider);
          if (errors.length > 0) {
            value = { ...value, provenance: { ...value.provenance, fallbackReason: errors[0] } };
          }
          await Promise.all([
            this.cache.set(key, value, this.ttl[kind]),
            this.cache.set(`${key}:last`, value, STALE_TTL[kind]),
          ]);
          return value;
        } catch (err) {
          errors.push(`${provider.id}: ${(err as Error).message}`);
        }
      }
      logger.warn("Weather providers failed", { kind, errors });
      const last = await this.cache.get<T>(`${key}:last`);
      if (last) return last;
      throw new Error(errors.join("; ") || `No provider supports ${kind}`);
    })();
    this.inFlight.set(key, work);
    try {
      return await work;
    } finally {
      this.inFlight.delete(key);
    }
  }

  private chain(): WeatherProvider[] {
    return [this.getProvider(), ...this.getFallbacks()];
  }

  /** The cached place label belongs to whoever asked first; hand back the caller's own. */
  private relabel<T extends { location: ResolvedLocation }>(value: T, location: ResolvedLocation): T {
    return { ...value, location: { ...location, timezone: location.timezone ?? value.location.timezone, elevationM: location.elevationM ?? value.location.elevationM } };
  }

  async getCurrent(location: ResolvedLocation): Promise<WeatherObservation> {
    const key = `${this.getProvider().id}:${this.cache.key.current(location.latitude, location.longitude)}`;
    return this.relabel(await this.load("current", key, this.chain(), (p) => p.getCurrent(location)), location);
  }

  async getForecast(location: ResolvedLocation, days = 7): Promise<WeatherForecast> {
    const key = `${this.getProvider().id}:${this.cache.key.forecast(location.latitude, location.longitude, days)}`;
    return this.relabel(await this.load("forecast", key, this.chain(), (p) => p.getForecast(location, { days })), location);
  }

  async getAqi(location: ResolvedLocation): Promise<AirQualityObservation> {
    const key = `${this.getProvider().id}:${this.cache.key.aqi(location.latitude, location.longitude)}`;
    const providers = this.chain().filter((p) => p.capabilities.airQuality);
    return this.relabel(await this.load("aqi", key, providers, (p) => p.getAirQuality(location)), location);
  }
}
