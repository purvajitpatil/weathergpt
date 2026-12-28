/**
 * WeatherGPT — Orchestrator engine: place → weather, air quality, warnings, risk, evidence.
 * Every part is fetched on its own, so one failing provider never hides the others.
 */
import { CacheService } from "./cache";
import { getRegistry, type DataMode } from "./providers";
import { LocationService } from "./services/locationService";
import { AlertService } from "./services/alertsService";
import { WeatherDataFetcher } from "./services/fetcher";
import { computeRisk, next24h } from "./services/riskEngine";
import { evidenceService, type EvidenceContext } from "./services/evidenceService";
import { LLMGateway } from "./gateway/llmGateway";
import { logger } from "./logger";
import { composeAnswer, type ChatAnswerData } from "./assistant/compose";
import type {
  ResolvedLocation, WeatherObservation, WeatherForecast, AirQualityObservation, Alert, RiskResult,
  QueryUnderstanding, EvidenceItem, WarningsInfo, DataStatus,
} from "./core/models";
import { aqiStatus, combineStatus, forecastStatus, weatherStatus } from "./services/dataStatus";

export type { ChatAnswerData } from "./assistant/compose";

export interface EngineData {
  mode: DataMode;
  location: ResolvedLocation;
  current?: WeatherObservation;
  forecast?: WeatherForecast;
  aqi?: AirQualityObservation;
  alerts: Alert[];
  risk?: RiskResult;
  /** Overall freshness state of the requested weather payload. */
  dataStatus: DataStatus;
  /** Per-component states so the UI can label each card honestly. */
  componentStatus: { current: DataStatus; forecast: DataStatus; aqi: DataStatus };
  sources: { label: string; url?: string; retrievedAt?: string; validUntil?: string; fallbackReason?: string; isDemo: boolean }[];
  warningsInfo: WarningsInfo;
}

export interface EngineOptions {
  cache: CacheService;
  alerts: AlertService;
  llm: LLMGateway | null;
  config: { modelVersion: string; cacheTtl?: { current: number; forecast: number; aqi: number } };
}

type Intent = QueryUnderstanding["intent"];
const ONLY_WARNINGS = new Set<Intent>(["greeting", "marine", "historical", "warning", "disaster", "travel", "confidence"]);
const WITH_AIR = new Set<Intent>(["aqi", "current_weather", "location_weather", "outdoor", "unknown"]);

export class WeatherGPTEngine {
  readonly fetcher: WeatherDataFetcher;

  constructor(private opts: EngineOptions, public locationService: LocationService) {
    this.fetcher = new WeatherDataFetcher(opts.cache, () => getRegistry().weather, opts.config.cacheTtl, () => getRegistry().weatherFallbacks);
  }

  async resolveLocation(input?: string, fallback?: ResolvedLocation): Promise<ResolvedLocation | null> {
    return (input ? await this.locationService.resolve(input) : null) ?? fallback ?? null;
  }

  /** Fetch the data an intent needs. Independent parts run at the same time. */
  async gatherData(location: ResolvedLocation, intent: Intent): Promise<EngineData> {
    const mode = getRegistry().mode;
    const needWeather = !ONLY_WARNINGS.has(intent);
    const needAqi = WITH_AIR.has(intent);
    const optional = async <T>(what: string, wanted: boolean, load: () => Promise<T>): Promise<T | undefined> => {
      if (!wanted) return undefined;
      try {
        return await load();
      } catch (err) {
        logger.warn(`${what} unavailable`, { error: (err as Error).message });
        return undefined;
      }
    };
    const [alerts, current, forecast, aqi] = await Promise.all([
      this.opts.alerts.getActiveForLocation(location),
      optional("Current weather", needWeather, () => this.fetcher.getCurrent(location)),
      optional("Forecast", needWeather, () => this.fetcher.getForecast(location)),
      optional("Air quality", needAqi, () => this.fetcher.getAqi(location)),
    ]);

    const steps = next24h(forecast);
    const risk = current || forecast || alerts.length > 0
      ? { ...computeRisk({ weather: current, forecast, alerts, hazardType: "heavy_rain", windowStart: steps[0]?.time, windowEnd: steps.at(-1)?.time }), location }
      : undefined;

    const skipped: DataStatus = "UNAVAILABLE";
    const componentStatus = {
      current: needWeather ? weatherStatus(mode, current) : skipped,
      forecast: needWeather ? forecastStatus(mode, forecast) : skipped,
      aqi: needAqi ? aqiStatus(mode, aqi) : skipped,
    };
    const requested = [...(needWeather ? [componentStatus.current, componentStatus.forecast] : []), ...(needAqi ? [componentStatus.aqi] : [])];
    const warningsInfo = this.opts.alerts.getWarningsInfo(location);
    const dataStatus: DataStatus = mode === "demo" ? "DEMO"
      : requested.length > 0 ? combineStatus(mode, requested)
      : warningsInfo.status === "checked" ? "LIVE" : warningsInfo.status === "stale" ? "STALE" : "UNAVAILABLE";

    return {
      mode, location, current, forecast, aqi, alerts, risk, dataStatus, componentStatus, warningsInfo,
      sources: [
        ...[current, forecast, aqi].flatMap((x) => x ? [{
          label: x.provenance.sourceLabel, url: x.provenance.sourceUrl, retrievedAt: x.provenance.retrievedAt, validUntil: x.provenance.validUntil,
          fallbackReason: x.provenance.fallbackReason, isDemo: x.provenance.isDemo,
        }] : []),
        ...alerts.map((a) => ({ label: a.source, url: a.originalUrl, retrievedAt: a.provenance.retrievedAt, validUntil: a.expiresAt, isDemo: a.provenance.isDemo })),
      ].filter((s, i, all) => all.findIndex((o) => o.label === s.label) === i),
    };
  }

  buildEvidence(data: EngineData): { evidence: EvidenceItem[]; evidenceContext: EvidenceContext } {
    const chain = evidenceService.buildChain({ observation: data.current, forecast: data.forecast, alerts: data.alerts, risk: data.risk });
    return { evidence: chain.evidence, evidenceContext: chain.contextForLLM };
  }

  /** Deterministic answer from data already gathered. The copilot adds tools and an optional language model. */
  async chat(understanding: QueryUnderstanding, data: EngineData, _evidence?: EvidenceItem[], _context?: EvidenceContext): Promise<{ chat: ChatAnswerData; llmUsed: boolean; validationIssues: unknown[] }> {
    return { chat: composeAnswer({ u: understanding, data, runs: [] }), llmUsed: false, validationIssues: [] };
  }
}
