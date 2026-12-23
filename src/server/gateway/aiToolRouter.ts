/**
 * WeatherGPT — AI Tool Router & Evidence Extractor.
 *
 * Implements the 15 meteorologically bounded tools:
 *  1. get_current_weather
 *  2. get_hourly_forecast
 *  3. get_daily_forecast
 *  4. get_weather_history
 *  5. get_air_quality
 *  6. get_marine_weather
 *  7. get_alerts
 *  8. get_risk
 *  9. get_location
 * 10. get_sun_times
 * 11. compare_locations
 * 12. analyze_travel
 * 13. analyze_commute
 * 14. analyze_outdoor_activity
 * 15. get_agriculture_advisory
 *
 * Bounded Tool Execution:
 * The LLM may ONLY use validated tool outputs and must NEVER synthesize
 * ungrounded meteorological measurements. Every executed tool produces
 * an explicit Evidence array: [{ source, metric, value, unit, timestamp }].
 */
import { LocationService } from "../services/locationService";
import { WeatherDataFetcher } from "../services/fetcher";
import { AlertService } from "../services/alertsService";
import { computeRisk } from "../services/riskEngine";
import { agricultureEngine } from "../services/agricultureEngine";
import {
  analyzeTravel,
  analyzeCommute,
  analyzeOutdoorActivity,
  compareLocations,
  type OutdoorSport,
} from "../services/specializedModes";
import { getRegistry } from "../providers";
import { computeLocationTemporal } from "../services/temporalService";
import type { ResolvedLocation, HazardType } from "../core/models";

export interface EvidenceMetric {
  source: string;
  metric: string;
  value: string | number | boolean;
  unit?: string;
  timestamp: string;
}

export interface ToolExecutionResult<T = unknown> {
  tool: string;
  output: T;
  evidence: EvidenceMetric[];
  location?: ResolvedLocation;
  timezone?: string;
  freshness: string;
}

export interface ToolRouterContext {
  locationService: LocationService;
  fetcher: WeatherDataFetcher;
  alerts: AlertService;
  defaultLocation?: ResolvedLocation;
}

export class AIToolRouter {
  constructor(private ctx: ToolRouterContext) {}

  async executeTool(toolName: string, args: Record<string, unknown>): Promise<ToolExecutionResult> {
    const now = new Date().toISOString();

    const resolveLoc = async (locInput?: unknown): Promise<ResolvedLocation> => {
      if (typeof locInput === "string" && locInput.trim()) {
        const res = await this.ctx.locationService.resolve(locInput);
        if (res) return res;
      }
      return (
        this.ctx.defaultLocation ?? {
          name: "Pune",
          state: "Maharashtra",
          country: "India",
          latitude: 18.5204,
          longitude: 73.8567,
          timezone: "Asia/Kolkata",
          fullLabel: "Pune, Maharashtra, India",
          source: "default",
          isDemo: false,
          temporal: computeLocationTemporal(18.5204, 73.8567, "Asia/Kolkata"),
        }
      );
    };

    switch (toolName) {
      case "get_current_weather": {
        const loc = await resolveLoc(args.location);
        const obs = await this.ctx.fetcher.getCurrent(loc);
        const evidence: EvidenceMetric[] = [
          { source: obs.provenance.sourceLabel, metric: "temperature", value: obs.temperatureC ?? "N/A", unit: "°C", timestamp: obs.timestamp },
          { source: obs.provenance.sourceLabel, metric: "feels_like", value: obs.feelsLikeC ?? "N/A", unit: "°C", timestamp: obs.timestamp },
          { source: obs.provenance.sourceLabel, metric: "humidity", value: obs.humidityPercent ?? "N/A", unit: "%", timestamp: obs.timestamp },
          { source: obs.provenance.sourceLabel, metric: "wind_speed", value: obs.windSpeedKmh ?? "N/A", unit: "km/h", timestamp: obs.timestamp },
          { source: obs.provenance.sourceLabel, metric: "precipitation", value: obs.precipitationMm ?? 0, unit: "mm", timestamp: obs.timestamp },
          { source: obs.provenance.sourceLabel, metric: "condition", value: obs.weatherText ?? "N/A", timestamp: obs.timestamp },
        ];
        return {
          tool: toolName,
          output: obs,
          evidence,
          location: loc,
          timezone: loc.timezone,
          freshness: obs.provenance.retrievedAt,
        };
      }

      case "get_hourly_forecast": {
        const loc = await resolveLoc(args.location);
        const days = Math.min(3, Math.max(1, Number(args.days ?? 1)));
        const forecast = await this.ctx.fetcher.getForecast(loc, days);
        const hourly = forecast?.hourly ?? [];
        const evidence: EvidenceMetric[] = hourly.slice(0, 12).map((h) => ({
          source: forecast?.provenance.sourceLabel ?? "Open-Meteo",
          metric: `forecast_rain_prob_${h.time.slice(11, 16)}`,
          value: h.precipitationProbability ?? 0,
          unit: "%",
          timestamp: h.time,
        }));
        return {
          tool: toolName,
          output: { location: loc, hourly: hourly.slice(0, 24) },
          evidence,
          location: loc,
          timezone: loc.timezone,
          freshness: forecast?.provenance.retrievedAt ?? now,
        };
      }

      case "get_daily_forecast": {
        const loc = await resolveLoc(args.location);
        const days = Math.min(7, Math.max(1, Number(args.days ?? 7)));
        const forecast = await this.ctx.fetcher.getForecast(loc, days);
        const daily = forecast?.daily ?? [];
        const evidence: EvidenceMetric[] = daily.map((d) => ({
          source: forecast?.provenance.sourceLabel ?? "Open-Meteo",
          metric: `daily_temp_max_${d.date}`,
          value: d.tempMaxC ?? "N/A",
          unit: "°C",
          timestamp: d.date,
        }));
        return {
          tool: toolName,
          output: { location: loc, daily },
          evidence,
          location: loc,
          timezone: loc.timezone,
          freshness: forecast?.provenance.retrievedAt ?? now,
        };
      }

      case "get_weather_history": {
        const loc = await resolveLoc(args.location);
        const range = (args.range as "yesterday" | "7d" | "30d" | "90d" | "1y") || "7d";
        const history = await getRegistry().archive.getHistory(loc, range);
        const evidence: EvidenceMetric[] = [
          { source: history.provenance.sourceLabel, metric: "avg_temp_max", value: history.summary.avgTempMaxC, unit: "°C", timestamp: history.endDate },
          { source: history.provenance.sourceLabel, metric: "total_precipitation", value: history.summary.totalPrecipitationMm, unit: "mm", timestamp: history.endDate },
        ];
        return {
          tool: toolName,
          output: history,
          evidence,
          location: loc,
          timezone: loc.timezone,
          freshness: history.provenance.retrievedAt,
        };
      }

      case "get_air_quality": {
        const loc = await resolveLoc(args.location);
        const aqi = await this.ctx.fetcher.getAqi(loc);
        const evidence: EvidenceMetric[] = [
          { source: aqi?.provenance.sourceLabel ?? "Open-Meteo AQ", metric: "us_aqi", value: aqi?.usAqi ?? "N/A", timestamp: aqi?.timestamp ?? now },
          { source: aqi?.provenance.sourceLabel ?? "Open-Meteo AQ", metric: "pm2_5", value: aqi?.pm25 ?? "N/A", unit: "µg/m³", timestamp: aqi?.timestamp ?? now },
          { source: aqi?.provenance.sourceLabel ?? "Open-Meteo AQ", metric: "pm10", value: aqi?.pm10 ?? "N/A", unit: "µg/m³", timestamp: aqi?.timestamp ?? now },
        ];
        return {
          tool: toolName,
          output: aqi,
          evidence,
          location: loc,
          timezone: loc.timezone,
          freshness: aqi?.provenance.retrievedAt ?? now,
        };
      }

      case "get_marine_weather": {
        const loc = await resolveLoc(args.location);
        const marine = await getRegistry().marine.getMarine(loc);
        const evidence: EvidenceMetric[] = marine.isAvailable
          ? [
              { source: marine.provenance.sourceLabel, metric: "wave_height", value: marine.waveHeightM ?? 0, unit: "m", timestamp: marine.timestamp },
              { source: marine.provenance.sourceLabel, metric: "wave_period", value: marine.wavePeriodSeconds ?? 0, unit: "s", timestamp: marine.timestamp },
              { source: marine.provenance.sourceLabel, metric: "sea_condition", value: marine.seaConditionText, timestamp: marine.timestamp },
            ]
          : [];
        return {
          tool: toolName,
          output: marine,
          evidence,
          location: loc,
          timezone: loc.timezone,
          freshness: marine.provenance.retrievedAt,
        };
      }

      case "get_alerts": {
        const loc = await resolveLoc(args.location);
        const active = await this.ctx.alerts.getActiveForLocation(loc);
        const evidence: EvidenceMetric[] = active.map((a) => ({
          source: a.source,
          metric: `official_alert_${a.severity}`,
          value: a.title,
          timestamp: a.issuedAt,
        }));
        return {
          tool: toolName,
          output: { location: loc, alerts: active },
          evidence,
          location: loc,
          timezone: loc.timezone,
          freshness: now,
        };
      }

      case "get_risk": {
        const loc = await resolveLoc(args.location);
        const obs = await this.ctx.fetcher.getCurrent(loc);
        const forecast = await this.ctx.fetcher.getForecast(loc, 3);
        const alertsList = await this.ctx.alerts.getActiveForLocation(loc);
        const hazardType = (args.hazardType as HazardType) || "heavy_rain";
        const risk = computeRisk({
          weather: obs,
          forecast,
          alerts: alertsList,
          hazardType,
        });
        const evidence: EvidenceMetric[] = [
          { source: "WeatherGPT-Risk-Engine", metric: `${hazardType}_risk_score`, value: risk.riskScore, unit: "/100", timestamp: risk.computedAt },
          { source: "WeatherGPT-Risk-Engine", metric: `${hazardType}_risk_level`, value: risk.riskLevel, timestamp: risk.computedAt },
        ];
        return {
          tool: toolName,
          output: risk,
          evidence,
          location: loc,
          timezone: loc.timezone,
          freshness: risk.computedAt,
        };
      }

      case "get_location": {
        const loc = await resolveLoc(args.query);
        const evidence: EvidenceMetric[] = [
          { source: loc.source, metric: "latitude", value: loc.latitude, timestamp: now },
          { source: loc.source, metric: "longitude", value: loc.longitude, timestamp: now },
          { source: loc.source, metric: "timezone", value: loc.timezone ?? "UTC", timestamp: now },
        ];
        return {
          tool: toolName,
          output: loc,
          evidence,
          location: loc,
          timezone: loc.timezone,
          freshness: now,
        };
      }

      case "get_sun_times": {
        const loc = await resolveLoc(args.location);
        const tz = loc.timezone || "UTC";
        const temporal = computeLocationTemporal(loc.latitude, loc.longitude, tz);
        const evidence: EvidenceMetric[] = [
          { source: "NOAA Solar Geometry", metric: "sunrise", value: temporal.sunrise, timestamp: temporal.localDate },
          { source: "NOAA Solar Geometry", metric: "sunset", value: temporal.sunset, timestamp: temporal.localDate },
          { source: "NOAA Solar Geometry", metric: "day_length", value: temporal.dayLengthFormatted, timestamp: temporal.localDate },
        ];
        return {
          tool: toolName,
          output: temporal,
          evidence,
          location: loc,
          timezone: tz,
          freshness: now,
        };
      }

      case "compare_locations": {
        const locA = await resolveLoc(args.locationA);
        const locB = await resolveLoc(args.locationB);
        const obsA = await this.ctx.fetcher.getCurrent(locA);
        const obsB = await this.ctx.fetcher.getCurrent(locB);
        const aqiA = await this.ctx.fetcher.getAqi(locA);
        const aqiB = await this.ctx.fetcher.getAqi(locB);
        const cmp = compareLocations(locA, obsA, locB, obsB, aqiA, aqiB);
        const evidence: EvidenceMetric[] = [
          { source: obsA.provenance.sourceLabel, metric: `temp_${locA.name}`, value: obsA.temperatureC ?? "N/A", unit: "°C", timestamp: obsA.timestamp },
          { source: obsB.provenance.sourceLabel, metric: `temp_${locB.name}`, value: obsB.temperatureC ?? "N/A", unit: "°C", timestamp: obsB.timestamp },
        ];
        return {
          tool: toolName,
          output: cmp,
          evidence,
          location: locA,
          timezone: locA.timezone,
          freshness: now,
        };
      }

      case "analyze_travel": {
        const origin = await resolveLoc(args.origin);
        const destination = await resolveLoc(args.destination);
        const oObs = await this.ctx.fetcher.getCurrent(origin);
        const dObs = await this.ctx.fetcher.getCurrent(destination);
        const oForecast = await this.ctx.fetcher.getForecast(origin, 2);
        const dForecast = await this.ctx.fetcher.getForecast(destination, 2);
        const travel = analyzeTravel(
          { origin, destination, transportMode: (args.transportMode as "road" | "train" | "flight") || "road" },
          oObs,
          oForecast,
          dObs,
          dForecast
        );
        const evidence: EvidenceMetric[] = [
          { source: oObs.provenance.sourceLabel, metric: `origin_temp`, value: oObs.temperatureC ?? "N/A", unit: "°C", timestamp: oObs.timestamp },
          { source: dObs.provenance.sourceLabel, metric: `destination_temp`, value: dObs.temperatureC ?? "N/A", unit: "°C", timestamp: dObs.timestamp },
        ];
        return {
          tool: toolName,
          output: travel,
          evidence,
          location: origin,
          timezone: origin.timezone,
          freshness: now,
        };
      }

      case "analyze_commute": {
        const loc = await resolveLoc(args.location);
        const forecast = await this.ctx.fetcher.getForecast(loc, 2);
        const aqi = await this.ctx.fetcher.getAqi(loc);
        const commute = analyzeCommute(loc, forecast, aqi);
        const evidence: EvidenceMetric[] = [
          { source: forecast?.provenance.sourceLabel ?? "Open-Meteo", metric: "morning_rain_prob", value: commute.morningCommute.rainProbability, unit: "%", timestamp: now },
          { source: forecast?.provenance.sourceLabel ?? "Open-Meteo", metric: "evening_rain_prob", value: commute.eveningCommute.rainProbability, unit: "%", timestamp: now },
        ];
        return {
          tool: toolName,
          output: commute,
          evidence,
          location: loc,
          timezone: loc.timezone,
          freshness: now,
        };
      }

      case "analyze_outdoor_activity": {
        const loc = await resolveLoc(args.location);
        const sport = (args.sport as OutdoorSport) || "running";
        const obs = await this.ctx.fetcher.getCurrent(loc);
        const forecast = await this.ctx.fetcher.getForecast(loc, 2);
        const aqi = await this.ctx.fetcher.getAqi(loc);
        const outdoor = analyzeOutdoorActivity(sport, obs, forecast, aqi);
        const evidence: EvidenceMetric[] = [
          { source: "WeatherGPT-Outdoor-Evaluator", metric: `${sport}_suitability_score`, value: outdoor.suitabilityScore, unit: "/100", timestamp: now },
          { source: obs.provenance.sourceLabel, metric: "temp", value: obs.temperatureC ?? "N/A", unit: "°C", timestamp: obs.timestamp },
        ];
        return {
          tool: toolName,
          output: outdoor,
          evidence,
          location: loc,
          timezone: loc.timezone,
          freshness: now,
        };
      }

      case "get_agriculture_advisory": {
        const loc = await resolveLoc(args.location);
        const crop = String(args.crop || "soybean");
        const stage = String(args.stage || "vegetative");
        const irrigationAvailable = args.irrigationAvailable !== false;
        const obs = await this.ctx.fetcher.getCurrent(loc);
        const forecast = await this.ctx.fetcher.getForecast(loc, 3);
        const advisory = agricultureEngine.compute(
          { crop, stage, location: loc, irrigationAvailable },
          { observation: obs, forecast }
        );
        const evidence: EvidenceMetric[] = [
          { source: "WeatherGPT-Agri-Engine", metric: `${crop}_action`, value: advisory?.action ?? "Observe", timestamp: now },
          { source: obs.provenance.sourceLabel, metric: "temperature", value: obs.temperatureC ?? "N/A", unit: "°C", timestamp: obs.timestamp },
        ];
        return {
          tool: toolName,
          output: advisory,
          evidence,
          location: loc,
          timezone: loc.timezone,
          freshness: now,
        };
      }

      default:
        throw new Error(`Unknown tool: ${toolName}`);
    }
  }
}
