/**
 * WeatherGPT — Orchestrator engine.
 *
 * One facade the API layer calls. It runs the pipeline:
 *   query → location → tools (routed) → risk → evidence → chat
 *   (deterministic when possible, LLM-grounded otherwise, safety-validated always).
 */
import { CacheService } from "./cache";
import { getRegistry, type DataMode } from "./providers";
import { LocationService } from "./services/locationService";
import { understand } from "./services/queryUnderstanding";
import { AlertService } from "./services/alertsService";
import { WeatherDataFetcher } from "./services/fetcher";
import { computeRisk, fetchMlPrediction } from "./services/riskEngine";
import { evidenceService, type EvidenceContext } from "./services/evidenceService";
import { safetyValidator, severityFromEvidence } from "./safety/safetyValidator";
import { LLMGateway } from "./gateway/llmGateway";
import { persistence } from "./db";
import { logger } from "./logger";
import type { FloodData } from "./providers/floodApi";
import type {
  ResolvedLocation,
  WeatherObservation,
  WeatherForecast,
  AirQualityObservation,
  Alert,
  RiskResult,
  StructuredChatResponse,
  QueryUnderstanding,
  EvidenceItem,
  WarningsInfo,
  DataStatus,
} from "./core/models";
import { aqiStatus, combineStatus, forecastStatus, weatherStatus } from "./services/dataStatus";

export interface ChatAnswerData {
  answer: string;
  language: string;
  severity: string;
  recommendation: string;
  disclaimer?: string;
  followUpSuggestions: string[];
  statistics: {
    rainChance?: number;
    tempMax?: number;
    tempMin?: number;
    wind?: number;
    humidity?: number;
    cloudCover?: number;
    pressure?: number;
    uvIndex?: number;
  };
}

export interface EngineData {
  mode: DataMode;
  location: ResolvedLocation;
  current?: WeatherObservation;
  forecast?: WeatherForecast;
  aqi?: AirQualityObservation;
  alerts: Alert[];
  risk?: RiskResult;
  flood?: FloodData;
  elevation?: number;
  /** Overall freshness state of the requested weather payload. */
  dataStatus: DataStatus;
  /** Per-component states so the UI can label each card honestly. */
  componentStatus: { current: DataStatus; forecast: DataStatus; aqi: DataStatus };
  sources: { label: string; retrievedAt?: string; validUntil?: string; isDemo: boolean }[];
  warningsInfo: WarningsInfo;
}

export interface EngineResult {
  understanding: QueryUnderstanding;
  data: EngineData;
  evidence: EvidenceItem[];
  evidenceContext: EvidenceContext;
  chat: ChatAnswerData;
  llmUsed: boolean;
  validationIssues: { type: string; description: string; severity: string }[];
}

export interface EngineOptions {
  cache: CacheService;
  alerts: AlertService;
  llm: LLMGateway | null;
  config: { mlInferenceUrl?: string; modelVersion: string };
}

const LANGUAGE_INSTRUCTIONS: Record<string, string> = {
  en: "Respond in clear, professional English.",
  hi: "Respond in natural Hindi (हिन्दी).",
  mr: "Respond in natural Marathi (मराठी).",
  ta: "Respond in natural Tamil (தமிழ்).",
  te: "Respond in natural Telugu (తెలుగు).",
  bn: "Respond in natural Bengali (বাংলা).",
  gu: "Respond in natural Gujarati (ગુજરાતી).",
  kn: "Respond in natural Kannada (ಕನ್ನಡ).",
};

const SYSTEM_POLICY = `You are WeatherGPT, an explanation and reasoning layer over structured meteorological evidence.

RULES:
- Never invent weather values, warnings, locations, forecasts, measurements, risk scores, or source information.
- Use ONLY the supplied EVIDENCE (JSON below). If evidence is missing, say so explicitly.
- Never override official warnings. Never create official warning severity. If data mode is demo, never claim IMD or "live" data.
- Do not present uncertain information as certain. Use probabilistic framing ("conditions suggest elevated risk").
- For agriculture: explain the recommendation produced by the advisory engine. Do not invent new agronomic rules.
- Currency/language: match the requested language.
- Return COUNTERFACTUAL-free, concise, actionable answers.`;

export class WeatherGPTEngine {
  private fetcher: WeatherDataFetcher;

  constructor(
    private opts: EngineOptions,
    public locationService: LocationService
  ) {
    this.fetcher = new WeatherDataFetcher(opts.cache, () => getRegistry().weather);
  }

  async resolveLocation(input?: string, fallback?: ResolvedLocation): Promise<ResolvedLocation | null> {
    if (input) {
      const resolved = await this.locationService.resolve(input);
      if (resolved) return resolved;
    }
    return fallback ?? null;
  }

  /** Fetch exactly the data needed for an intent (routed, cached). */
  async gatherData(location: ResolvedLocation, intent: QueryUnderstanding["intent"]): Promise<EngineData> {
    const registry = getRegistry();
    const mode = registry.mode;
    const alerts = await this.opts.alerts.getActiveForLocation(location);
    const warningsInfo = this.opts.alerts.getWarningsInfo();

    const needWeather = [
      "current_weather", "forecast", "precipitation", "temperature",
      "wind", "aqi", "agriculture", "event_weather", "location_weather",
      "unknown", "comparison", "explanation", "historical",
    ].includes(intent);

    const needForecast = [
      "current_weather", "location_weather", "forecast", "precipitation", "agriculture", "event_weather",
      "unknown", "comparison", "explanation",
    ].includes(intent);

    const needAqi = ["aqi", "current_weather", "location_weather", "unknown", "explanation"].includes(intent);

    let current: WeatherObservation | undefined;
    let forecast: WeatherForecast | undefined;
    let aqi: AirQualityObservation | undefined;

    const fetcher = this.fetcher;
    try {
      if (needWeather) {
        try {
          current = await fetcher.getCurrent(location);
        } catch (err) {
          logger.warn("Current weather unavailable", { error: (err as Error).message, location: location.fullLabel });
          current = undefined;
        }
        if (needForecast && current) {
          try {
            forecast = await fetcher.getForecast(location, 3);
          } catch (err) {
            logger.warn("Forecast unavailable", { error: (err as Error).message, location: location.fullLabel });
            forecast = undefined;
          }
        }
      }
      if (needAqi) {
        try {
          aqi = await fetcher.getAqi(location);
        } catch (err) {
          logger.warn("Air quality unavailable", { error: (err as Error).message, location: location.fullLabel });
          aqi = undefined;
        }
      }
    } catch (err) {
      logger.warn("Weather gather failed", { error: (err as Error).message });
    }

    // Flood data: fetch when precipitation/disaster intent, or for agriculture
    let flood: FloodData | undefined;
    const needFlood = ["precipitation", "flood", "agriculture", "disaster", "unknown"].includes(intent);
    if (needFlood && mode === "live") {
      try {
        flood = await registry.flood.getFloodData(location, { days: 7 }) ?? undefined;
      } catch {
        // Flood data may not be available for all locations — graceful
      }
    }

    // Elevation: fetch for terrain-aware risk assessment
    let elevation: number | undefined;
    if (mode === "live") {
      try {
        elevation = await registry.elevation.getForLocation(location);
      } catch {
        // Elevation is supplementary — graceful failure
      }
    }

    // Risk is requested explicitly, or whenever forecast/observation exists.
    let risk: RiskResult | undefined;
    const wantRisk =
      current ||
      (forecast?.hourly ?? []).length > 0 ||
      alerts.length > 0 ||
      flood ||
      ["precipitation", "agriculture", "event_weather", "unknown"].includes(intent);

    if (wantRisk && current) {
      const ml = await fetchMlPrediction(this.opts.config.mlInferenceUrl, location, current, forecast);

      // Combine flood discharge risk with weather risk for compound assessment
      const floodRiskBoost = flood?.floodRisk?.score ?? 0;
      const elevationModifier = elevation !== undefined
        ? (elevation < 100 ? 10 : elevation < 300 ? 5 : elevation < 750 ? 0 : -5)
        : 0;

      risk = computeRisk({
        weather: current,
        forecast,
        alerts,
        hazardType: "heavy_rain",
        modelVersion: ml?.modelVersion,
        calibratedProbability: ml?.probability,
        windowStart: forecast?.hourly?.[0]?.time,
        windowEnd: forecast?.hourly?.[Math.min(11, (forecast?.hourly.length ?? 0) - 1)]?.time,
      });

      // Adjust risk score with flood and elevation data
      if (risk && (floodRiskBoost > 0 || elevationModifier !== 0)) {
        const adjusted = Math.min(100, risk.riskScore + Math.round(floodRiskBoost * 0.3) + elevationModifier);
        risk = { ...risk, riskScore: adjusted };
      }

      await persistence.savePrediction({
        location: location.fullLabel,
        modelVersion: ml?.modelVersion ?? "rule-engine",
        riskScore: risk.riskScore,
        riskLevel: risk.riskLevel,
        factors: risk.factors,
        features: { temp: current.temperatureC, humidity: current.humidityPercent },
      }).catch(() => undefined);
    }

    const componentStatus = {
      current: needWeather ? weatherStatus(mode, current) : ("UNAVAILABLE" as DataStatus),
      forecast: needForecast ? forecastStatus(mode, forecast) : ("UNAVAILABLE" as DataStatus),
      aqi: needAqi ? aqiStatus(mode, aqi) : ("UNAVAILABLE" as DataStatus),
    };
    const requestedStatuses = [
      ...(needWeather ? [componentStatus.current] : []),
      ...(needForecast ? [componentStatus.forecast] : []),
      ...(needAqi ? [componentStatus.aqi] : []),
    ];
    const overallStatus: DataStatus =
      mode === "demo"
        ? "DEMO"
        : requestedStatuses.length === 0
        ? alerts.length > 0 || warningsInfo.officialConfigured ? "LIVE" : "UNAVAILABLE"
        : combineStatus(mode, requestedStatuses);

    return {
      mode,
      location,
      current,
      forecast,
      aqi,
      alerts,
      risk,
      flood,
      elevation,
      dataStatus: overallStatus,
      componentStatus,
      sources: [
        ...(current?.provenance
          ? [{ label: current.provenance.sourceLabel, retrievedAt: current.provenance.retrievedAt, validUntil: current.provenance.validUntil, isDemo: current.provenance.isDemo }]
          : []),
        ...(forecast?.provenance
          ? [{ label: forecast.provenance.sourceLabel, retrievedAt: forecast.provenance.retrievedAt, validUntil: forecast.provenance.validUntil, isDemo: forecast.provenance.isDemo }]
          : []),
        ...(aqi?.provenance
          ? [{ label: aqi.provenance.sourceLabel, retrievedAt: aqi.provenance.retrievedAt, validUntil: aqi.provenance.validUntil, isDemo: aqi.provenance.isDemo }]
          : []),
        ...(flood?.provenance
          ? [{ label: flood.provenance.sourceLabel, retrievedAt: flood.provenance.retrievedAt, validUntil: flood.provenance.validUntil, isDemo: flood.provenance.isDemo }]
          : []),
        ...alerts.map((a) => ({ label: a.source, retrievedAt: a.createdAt, validUntil: a.expiresAt, isDemo: a.provenance.isDemo })),
      ],
      warningsInfo,
    };
  }

  buildEvidence(data: EngineData) {
    const chain = evidenceService.buildChain({
      observation: data.current,
      forecast: data.forecast,
      alerts: data.alerts,
      risk: data.risk,
    });
    return { evidence: chain.evidence, evidenceContext: chain.contextForLLM };
  }

  /**
   * Answer a chat query. Uses the LLM only when needed; deterministic answers
   * (simple current temperature, aqi, etc.) never touch the LLM.
   */
  async chat(
    understanding: QueryUnderstanding,
    data: EngineData,
    evidence: EvidenceItem[],
    evidenceContext: EvidenceContext
  ): Promise<{ chat: ChatAnswerData; llmUsed: boolean; validationIssues: unknown[] }> {
    const deterministic = this.tryDeterministicAnswer(understanding, data, evidenceContext);
    if (deterministic) {
      // Greetings may be answered without any weather data; only persist a
      // snapshot when an observation actually exists.
      if (data.current) {
        void persistence.saveWeatherSnapshot({
          location: data.location.fullLabel,
          tempC: data.current.temperatureC,
          humidity: data.current.humidityPercent,
          windKmh: data.current.windSpeedKmh,
          aqi: data.aqi?.usAqi,
          source: data.current.provenance.sourceLabel,
          raw: data.current,
        }).catch(() => undefined);
      }
      return { chat: deterministic, llmUsed: false, validationIssues: [] };
    }

    const llmOut = await this.answerWithLLM(understanding, data, evidence, evidenceContext);
    // `llmUsed` reflects whether LLM text actually reached the answer. If the
    // LLM call failed or was rejected by the safety validator, the grounded
    // deterministic fallback was used and we must not claim LLM involvement.
    return { chat: llmOut.chat, llmUsed: llmOut.usedLlm, validationIssues: llmOut.issues };
  }

  // ─── deterministic (no-LLM) answers ────────────────────────────────────────

  private tryDeterministicAnswer(
    u: QueryUnderstanding,
    data: EngineData,
    context: EvidenceContext
  ): ChatAnswerData | null {
    // Greetings never need weather data or the LLM.
    if (u.intent === "greeting") {
      return {
        answer: `Hello! I can tell you about current weather, forecasts, alerts, air quality, and agriculture advisories for ${data.location.name}. Try: "Will it rain tomorrow in ${data.location.name}?"`,
        language: u.language,
        severity: "info",
        recommendation: "",
        followUpSuggestions: followUpsFor(u.intent),
        statistics: {},
      };
    }

    const current = data.current;
    if (!current) return null;

    // Helper to format temperature values - show "unavailable" when missing
    const fmtTemp = (v: number | undefined) => v !== undefined ? Math.round(v) : "unavailable";
    const fmtNum = (v: number | undefined) => v !== undefined ? Math.round(v) : "unavailable";

    const base = {
      rainChance: data.forecast?.hourly?.[0]?.precipitationProbability,
      tempMax: data.forecast?.daily?.[0]?.tempMaxC,
      tempMin: data.forecast?.daily?.[0]?.tempMinC,
      wind: current.windSpeedKmh,
      humidity: current.humidityPercent,
      cloudCover: current.cloudCoverPercent,
      pressure: current.pressureHpa,
      uvIndex: current.uvIndex,
    };

    const alertLead = data.alerts[0]
      ? `${severityUi(data.alerts[0].severity)} ${data.alerts[0].title} for ${data.location.name}. `
      : "";

    const hourly = data.forecast?.hourly?.[0];
    const pop = hourly?.precipitationProbability ?? 0;
    const followUpSuggestions = followUpsFor(u.intent);

    // Build warning status text
    const warningStatus = data.alerts.length === 0
      ? (() => {
          switch (data.warningsInfo.status) {
            case "checked":
              return `No active warnings for ${data.location.name} (last checked ${data.warningsInfo.freshnessMinutes}m ago). `;
            case "stale":
              return `Warning data may be stale for ${data.location.name} (last checked ${data.warningsInfo.freshnessMinutes}m ago). `;
            case "unavailable":
              return `Warning data is currently unavailable for ${data.location.name}. `;
            case "not_configured":
            default:
              return `Official warning sources not configured for ${data.location.name}. `;
          }
        })()
      : '';

    switch (u.intent) {
      case "current_weather":
      case "temperature": {
        const temp = current.temperatureC;
        const feelsLike = current.feelsLikeC ?? current.temperatureC;
        const humidity = current.humidityPercent;
        const wind = current.windSpeedKmh;
        const condition = current.weatherText ?? "";
        return {
          answer: `${warningStatus}Currently at ${data.location.name}: **${fmtTemp(temp)}°C** (feels like **${fmtTemp(feelsLike)}°C**), ${condition}. Humidity **${fmtNum(humidity)}%**, wind **${fmtNum(wind)} km/h**.`,
          language: u.language,
          severity: severityFromEvidence(context),
          recommendation: data.alerts[0]
            ? `Follow the active ${data.alerts[0].severity} advisory for ${data.location.name}.`
            : this.buildRecommendation(current, data.aqi, data.risk, data.forecast?.daily?.[0]),
          followUpSuggestions,
          statistics: base,
        };
      }
      case "precipitation":
      case "event_weather": {
        const outlook = this.precipitationOutlook(u, data);
        base.rainChance = outlook.pop;
        if (outlook.pop === undefined) {
          return {
            answer: `${warningStatus}Rain outlook for ${data.location.name} ${outlook.label} is unavailable right now — forecast data could not be retrieved.`,
            language: u.language,
            severity: severityFromEvidence(context),
            recommendation: "Check again shortly; no rain conclusion can be drawn without forecast data.",
            followUpSuggestions,
            statistics: base,
          };
        }
        const pct = Math.round(outlook.pop);
        const rainAnswer =
          pct >= 60
            ? `Rain is **likely** for ${data.location.name} ${outlook.label} (up to **${pct}%** probability).`
            : pct >= 30
            ? `There is a **moderate chance of rain** for ${data.location.name} ${outlook.label} (up to **${pct}%** probability).`
            : `Rain is **unlikely** for ${data.location.name} ${outlook.label} (about **${pct}%** probability).`;
        return {
          answer: `${warningStatus}${rainAnswer}${riskSentence(data.risk)}`,
          language: u.language,
          severity: severityFromEvidence(context),
          recommendation:
            pct >= 60
              ? "Carry rain protection and consider an indoor alternative for outdoor plans."
              : "No special rain preparation needed, but conditions may change — check again before heading out.",
          followUpSuggestions,
          statistics: base,
        };
      }
      case "aqi": {
        const aqi = data.aqi?.usAqi;
        return {
          answer: `${alertLead}Air quality at ${data.location.name}: **AQI ${aqi ?? "unavailable"}**${aqiLabel(aqi)}.`,
          language: u.language,
          severity: severityFromEvidence(context),
          recommendation:
            aqi !== undefined && aqi > 150
              ? "Sensitive groups should limit outdoor exertion."
              : "Air quality is acceptable for outdoor activity.",
          followUpSuggestions,
          statistics: base,
        };
      }
      default:
        return null; // needs LLM (forecast narration, warnings, agriculture explanation)
    }
  }

  // ─── LLM-grounded answers (evidence injected) ──────────────────────────────

  /**
   * Resolve the requested time window ("tomorrow", "tomorrow evening",
   * "tonight", "weekend", "next week", "next hours") against the location's
   * forecast. Returns the maximum precipitation probability for that window,
   * or undefined when the forecast lacks the relevant data (never 0-filled).
   */
  private precipitationOutlook(
    u: QueryUnderstanding,
    data: EngineData
  ): { pop?: number; label: string } {
    const bucket = u.timeRange?.bucket ?? "now";
    const daily = data.forecast?.daily ?? [];
    const hourly = data.forecast?.hourly ?? [];

    const labels: Record<string, string> = {
      tomorrow: "tomorrow",
      tomorrow_evening: "tomorrow evening",
      tonight: "tonight",
      evening: "this evening",
      weekend: "this weekend",
      week: "over the next week",
      next_hours: "in the next few hours",
      now: "in the next few hours",
    };
    const label = labels[bucket] ?? "in the next few hours";

    if (daily.length === 0 && hourly.length === 0) return { pop: undefined, label };

    const maxDefined = (values: (number | undefined)[]): number | undefined => {
      const nums = values.filter((v): v is number => typeof v === "number" && Number.isFinite(v));
      return nums.length ? Math.max(...nums) : undefined;
    };

    // Windowed hourly slices (local forecast timestamps, e.g. 2026-12-25T18:00).
    const hourlyWindow = (
      date: string | undefined,
      fromHour: number,
      toHour: number
    ): number | undefined => {
      if (!date) return undefined;
      const points = hourly.filter((h) => {
        const day = h.time.slice(0, 10);
        const hour = Number(h.time.slice(11, 13));
        return day === date && hour >= fromHour && hour <= toHour;
      });
      return maxDefined(points.map((p) => p.precipitationProbability));
    };

    const localHour = (): number => {
      const now = new Date(data.current?.timestamp ?? Date.now());
      try {
        return Number(
          new Intl.DateTimeFormat("en-GB", {
            timeZone: data.location.timezone,
            hour: "2-digit",
            hourCycle: "h23",
          }).format(now)
        );
      } catch {
        return now.getUTCHours();
      }
    };

    if (bucket === "tomorrow_evening") {
      const windowPop = hourlyWindow(daily[1]?.date, 15, 23);
      return { pop: windowPop ?? daily[1]?.precipitationProbabilityMax, label };
    }
    if (bucket === "evening" || bucket === "tonight") {
      const start = bucket === "tonight" ? Math.max(18, localHour()) : 15;
      const windowPop = hourlyWindow(daily[0]?.date, start, 23);
      return { pop: windowPop ?? daily[0]?.precipitationProbabilityMax, label };
    }
    if (bucket === "now" || bucket === "next_hours") {
      const start = localHour();
      const windowPop = hourlyWindow(daily[0]?.date, start, Math.min(23, start + 11));
      return { pop: windowPop ?? daily[0]?.precipitationProbabilityMax, label };
    }
    if (bucket === "tomorrow") {
      return { pop: daily[1]?.precipitationProbabilityMax, label };
    }
    if (bucket === "weekend") {
      const weekend = daily.filter((d) => {
        const dow = new Date(`${d.date}T12:00:00Z`).getUTCDay();
        return dow === 0 || dow === 6;
      });
      const days = weekend.length ? weekend : daily.slice(0, 2);
      return { pop: maxDefined(days.map((d) => d.precipitationProbabilityMax)), label };
    }
    if (bucket === "week") {
      return { pop: maxDefined(daily.map((d) => d.precipitationProbabilityMax)), label };
    }
    return { pop: daily[0]?.precipitationProbabilityMax, label };
  }

  private async answerWithLLM(
    u: QueryUnderstanding,
    data: EngineData,
    evidence: EvidenceItem[],
    context: EvidenceContext
  ): Promise<{ chat: ChatAnswerData; issues: unknown[]; usedLlm: boolean }> {
    const llm = this.opts.llm;
    if (!llm || !llm.isAvailable()) {
      // Honest deterministic fallback — grounded, no fabricated data.
      const fallback = this.deterministicFallbackAnswer(u, data, context);
      return { chat: fallback, issues: [], usedLlm: false };
    }

    const langInstruction = LANGUAGE_INSTRUCTIONS[u.language] ?? LANGUAGE_INSTRUCTIONS.en;
    const riskLine = data.risk ? `Risk score for heavy rain is ${data.risk.riskScore}/100 (${data.risk.riskLevel}).` : "";
    const cropLine = u.cropHint ? `User is asking about crop "${u.cropHint}".` : "";

    const system = `${SYSTEM_POLICY}\nLanguage: ${langInstruction}\n\nEVIDENCE (source of truth):\n${JSON.stringify(context)}\n${riskLine}\n${cropLine}`;

    const user = `Question: "${u.rawQuery}"\nAnswer concisely in the requested language. Use **bold** for key facts.`;

    try {
      const { data: structured } = await llm.generateStructured<StructuredChatResponse>({
        system,
        user,
        validate: (raw) => {
          // minimal shape guard before safety layer
          const r = raw as StructuredChatResponse;
          if (!r || typeof r.answer !== "string") throw new Error("LLM returned malformed structured response");
          return r;
        },
      });

      const validation = safetyValidator.validate(structured, context, { mode: data.mode });
      if (validation.issues.filter((i) => i.severity === "error").length > 0) {
        logger.warn("Safety validation rejected LLM answer; using grounded fallback", {
          issues: validation.issues.map((i) => i.type),
        });
        const fallback = this.deterministicFallbackAnswer(u, data, context);
        return { chat: fallback, issues: validation.issues, usedLlm: false };
      }

      const chat: ChatAnswerData = {
        answer: validation.sanitizedResponse.answer,
        language: validation.sanitizedResponse.language,
        severity: validation.sanitizedResponse.severity,
        recommendation: (validation.sanitizedResponse.recommendations ?? []).join(" ") ||
          "No additional action recommended at this time.",
        disclaimer: validation.sanitizedResponse.disclaimer,
        followUpSuggestions: validation.sanitizedResponse.followUpSuggestions ?? followUpsFor(u.intent),
        statistics: statsFromEvidence(data, evidence),
      };
      return { chat, issues: validation.issues, usedLlm: true };
    } catch (err) {
      logger.warn("LLM failed; using grounded deterministic fallback", { error: (err as Error).message });
      const fallback = this.deterministicFallbackAnswer(u, data, context);
      return { chat: fallback, usedLlm: false, issues: [{ type: "llm_failed", description: (err as Error).message, severity: "warning" }] };
    }
  }

  private deterministicFallbackAnswer(
    u: QueryUnderstanding,
    data: EngineData,
    context: EvidenceContext
  ): ChatAnswerData {
    const current = data.current;
    const stats = current
      ? {
          rainChance: data.forecast?.hourly?.[0]?.precipitationProbability,
          tempMax: data.forecast?.daily?.[0]?.tempMaxC,
          tempMin: data.forecast?.daily?.[0]?.tempMinC,
          wind: current.windSpeedKmh,
          humidity: current.humidityPercent,
          cloudCover: current.cloudCoverPercent,
          pressure: current.pressureHpa,
          uvIndex: current.uvIndex,
        }
      : {};

    const alertLead = data.alerts[0]
      ? `${data.alerts[0].severity.toUpperCase()} WARNING active for ${data.location.name}: ${data.alerts[0].title}. `
      : "";

    let answer: string;
    if (u.intent === "agriculture") {
      const fmtTemp = (v: number | undefined) => v !== undefined ? Math.round(v) : "unavailable";
      const fmtNum = (v: number | undefined) => v !== undefined ? Math.round(v) : "unavailable";
      answer = `${alertLead}To give a crop-specific advisory I need the crop stage. Based on current data for ${data.location.name}: **${current?.weatherText ?? "conditions"}**, humidity **${fmtNum(current?.humidityPercent)}%**, max **${fmtTemp(data.forecast?.daily?.[0]?.tempMaxC)}°C**${data.risk ? `, heavy-rain risk score **${data.risk.riskScore}/100**` : ""}.`;
    } else if (u.intent === "warning" || u.intent === "disaster") {
      if (context.mode === "demo") {
        answer = data.alerts.length
          ? `${alertLead}This alert is from the DEMO fixture source. Official IMD warning data is not configured in this build.`
          : "No active warnings for this location. Official IMD warning data is currently unavailable in this configuration.";
      } else {
        if (data.alerts.length) {
          answer = alertLead;
        } else {
          answer = data.warningsInfo.status == "checked"
            ? "No active official warnings for " + data.location.name + " (last checked " + String(data.warningsInfo.freshnessMinutes) + "m ago)."
            : data.warningsInfo.status == "stale"
            ? "Warning data may be stale for " + data.location.name + " (last checked " + String(data.warningsInfo.freshnessMinutes) + "m ago). No active warnings returned."
            : data.warningsInfo.status == "not_configured"
            ? "Official warning sources not configured for " + data.location.name + ". Cannot confirm an all-clear."
            : "Warning data is currently unavailable for " + data.location.name + ". Cannot confirm an all-clear.";
        }
      }
    } else if (u.intent === "forecast") {
      const d = data.forecast?.daily?.[0];
      const fmtTemp = (v: number | undefined) => v !== undefined ? Math.round(v) : "unavailable";
      answer = `${alertLead}Forecast for ${data.location.name} today: max **${fmtTemp(d?.tempMaxC)}°C**, min **${fmtTemp(d?.tempMinC)}°C**, rain probability up to **${Math.round(d?.precipitationProbabilityMax ?? 0)}%**.`;
    } else if (current) {
      const fmtTemp = (v: number | undefined) => v !== undefined ? Math.round(v) : "unavailable";
      const fmtNum = (v: number | undefined) => v !== undefined ? Math.round(v) : "unavailable";
      answer = `${alertLead}Current conditions at ${data.location.name}: **${fmtTemp(current.temperatureC)}°C**, ${current.weatherText ?? ""}. Humidity **${fmtNum(current.humidityPercent)}%**, wind **${fmtNum(current.windSpeedKmh)} km/h**.`;
    } else {
      answer = `Live data is temporarily unavailable for ${data.location.name}. Please try again shortly.`;
    }

    return {
      answer,
      language: u.language,
      severity: severityFromEvidence(context),
      recommendation: data.alerts[0]
        ? `Follow the active ${data.alerts[0].severity} advisory (valid until ${new Date(data.alerts[0].expiresAt).toLocaleString()}).`
        : this.buildRecommendation(current, data.aqi, data.risk, data.forecast?.daily?.[0]),
      followUpSuggestions: followUpsFor(u.intent),
      statistics: stats,
    };
  }

  // Build data-driven recommendation
  private buildRecommendation(
    current?: WeatherObservation,
    aqi?: AirQualityObservation,
    risk?: RiskResult,
    daily?: WeatherForecast["daily"][0]
  ): string {
    const parts: string[] = [];

    if (!current) return "No current data available for specific recommendations.";

    // Rain recommendation
    const pop = daily?.precipitationProbabilityMax ?? 0;
    if (pop >= 70) {
      parts.push("Carry rain protection and consider indoor alternatives.");
    } else if (pop >= 40) {
      parts.push("Rain possible — keep an umbrella handy.");
    }

    // Heat/UV recommendation
    const tempMax = daily?.tempMaxC;
    const uv = current.uvIndex;
    if (tempMax !== undefined && tempMax >= 38) {
      parts.push("Extreme heat expected — stay hydrated, avoid midday exertion.");
    } else if (tempMax !== undefined && tempMax >= 32) {
      parts.push("Hot day — limit outdoor activity during peak hours.");
    } else if (uv !== undefined && uv >= 8) {
      parts.push("Very high UV — apply sunscreen, wear hat.");
    } else if (uv !== undefined && uv >= 5) {
      parts.push("Moderate UV — sunscreen recommended.");
    }

    // Cold recommendation
    if (tempMax !== undefined && tempMax <= 10) {
      parts.push("Cold conditions — dress in layers.");
    }

    // Wind recommendation
    if (current.windSpeedKmh !== undefined && current.windSpeedKmh >= 50) {
      parts.push("Strong winds — secure loose objects, avoid tall structures.");
    }

    // AQI recommendation
    if (aqi?.usAqi !== undefined) {
      if (aqi.usAqi > 200) {
        parts.push("Air quality very poor — sensitive groups avoid outdoor activity.");
      } else if (aqi.usAqi > 150) {
        parts.push("Air quality unhealthy for sensitive groups — limit exertion.");
      } else if (aqi.usAqi > 100) {
        parts.push("Air quality moderate — sensitive individuals consider limiting outdoor activity.");
      }
    }

    // Risk recommendation
    if (risk?.riskLevel === "high" || risk?.riskLevel === "extreme") {
      parts.push("Elevated heavy-rain risk — monitor official warnings.");
    } else if (risk?.riskLevel === "moderate") {
      parts.push("Moderate rain risk — stay informed.");
    }

    return parts.length > 0
      ? parts.join(" ")
      : "Conditions are generally favorable. No special precautions needed at this time.";
  }
}

// ─── small helpers ───────────────────────────────────────────────────────────

function severityUi(sev: string): string {
  return sev.toUpperCase();
}

function aqiLabel(v?: number): string {
  if (v === undefined) return " (Unavailable)";
  if (v <= 50) return " (Good)";
  if (v <= 100) return " (Moderate)";
  if (v <= 150) return " (USG)";
  if (v <= 200) return " (Unhealthy)";
  if (v <= 300) return " (Very Unhealthy)";
  return " (Hazardous)";
}

function riskSentence(risk?: RiskResult): string {
  if (!risk) return "";
  if (risk.riskLevel === "high" || risk.riskLevel === "extreme")
    return ` Conditions suggest **elevated risk**.`;
  if (risk.riskLevel === "moderate") return " Conditions suggest **moderate risk**.";
  return "";
}

function statsFromEvidence(data: EngineData, evidence: EvidenceItem[]): ChatAnswerData["statistics"] {
  const current = data.current;
  return {
    rainChance: data.forecast?.hourly?.[0]?.precipitationProbability,
    tempMax: data.forecast?.daily?.[0]?.tempMaxC,
    tempMin: data.forecast?.daily?.[0]?.tempMinC,
    wind: current?.windSpeedKmh,
    humidity: current?.humidityPercent,
    cloudCover: current?.cloudCoverPercent,
    pressure: current?.pressureHpa,
    uvIndex: current?.uvIndex,
  };
}

function followUpsFor(intent: QueryUnderstanding["intent"]): string[] {
  switch (intent) {
    case "precipitation": return ["Will it rain tomorrow?", "Is there a weather warning?", "Check the hourly forecast"];
    case "agriculture": return ["Which crops are affected?", "When can I spray pesticide?", "Advice for next week"];
    case "temperature": return ["What is the humidity?", "Air quality here?", "Will it rain?"];
    case "warning": return ["When does the warning expire?", "Which areas are affected?", "What should I do?"];
    case "aqi": return ["Air quality tomorrow?", "What is PM2.5?", "Advice for sensitive groups"];
    default: return ["Should I carry an umbrella?", "How is the weekend looking?", "Any weather warnings?"];
  }
}