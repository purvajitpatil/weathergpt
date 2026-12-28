/**
 * WeatherGPT — Provider registry & data-mode resolution.
 *
 *   on   → deterministic demo fixtures, labelled DEMO everywhere
 *   auto → live providers (default). An outage yields STALE or UNAVAILABLE.
 *   off  → same as auto, but start-up also requires PostgreSQL and Redis
 *
 * Live mode never turns into demo mode at runtime: showing invented weather
 * because a provider is down is worse than showing none.
 */
import type { AppConfig } from "../config";
import { logger } from "../logger";
import { OpenMeteoProvider } from "./openMeteo";
import { MetNorwayProvider } from "./metNorway";
import { OpenMeteoGeocodingProvider } from "./geocoding";
import { OpenMeteoMarineProvider } from "./openMeteoMarine";
import { OpenMeteoHistoricalProvider } from "./openMeteoHistorical";
import { OpenAqProvider } from "./openAq";
import { NasaPowerProvider } from "./nasaPower";
import { FloodApiProvider } from "./floodApi";
import { ElevationApiProvider } from "./elevationApi";
import { createDemoProviders, DemoProviderFactory } from "./demo";
import type { WeatherProvider, GeolocationProvider } from "./types";

export type DataMode = "live" | "demo";

export interface ProviderRegistry {
  mode: DataMode;
  weather: WeatherProvider;
  /** tried in order when the primary weather provider fails; always empty in demo mode */
  weatherFallbacks: WeatherProvider[];
  geocoding: GeolocationProvider;
  airQuality: OpenAqProvider;
  historical: NasaPowerProvider;
  archive: OpenMeteoHistoricalProvider;
  marine: OpenMeteoMarineProvider;
  flood: FloodApiProvider;
  elevation: ElevationApiProvider;
  demo: DemoProviderFactory | null;
}

let registry: ProviderRegistry | null = null;

export async function createProviderRegistry(cfg: AppConfig): Promise<ProviderRegistry> {
  const demo = createDemoProviders();
  const isDemo = cfg.demoMode === "on";
  registry = {
    mode: isDemo ? "demo" : "live",
    weather: isDemo ? demo.weather : new OpenMeteoProvider({ apiKey: cfg.openMeteoApiKey }),
    weatherFallbacks: isDemo ? [] : [new MetNorwayProvider()],
    geocoding: isDemo ? demo.geocoding : new OpenMeteoGeocodingProvider(),
    airQuality: new OpenAqProvider({ apiKey: cfg.openAqApiKey }),
    historical: new NasaPowerProvider(),
    archive: new OpenMeteoHistoricalProvider(),
    marine: new OpenMeteoMarineProvider(),
    flood: new FloodApiProvider(),
    elevation: new ElevationApiProvider(),
    demo: isDemo ? demo : null,
  };
  logger.info(isDemo ? "Data mode: DEMO (explicit)" : "Data mode: LIVE", {
    primary: registry.weather.id,
    fallbacks: registry.weatherFallbacks.map((p) => p.id),
  });
  return registry;
}

export function getRegistry(): ProviderRegistry {
  if (!registry) {
    throw new Error("Provider registry not initialized. Call createProviderRegistry() at boot.");
  }
  return registry;
}
