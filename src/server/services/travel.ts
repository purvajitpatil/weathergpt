/**
 * WeatherGPT — Weather along a trip, matched to the time you would be there.
 *
 * Driving uses a real OSRM route; train and flight use a straight great-circle line
 * with an assumed average speed, and say so. The result never calls a trip safe and
 * never claims to know about road closures.
 */
import type { Alert, HourlyForecastPoint, ResolvedLocation } from "../core/models";
import type { RouteResult } from "../providers/osrm";
import { haversineKm } from "./locationService";
import { addDays, localIsoToEpoch, toLocalIso } from "../utils/localTime";

export type TravelMode = "driving" | "train" | "flight";

export interface TravelHazard {
  code: "heavy_rain" | "rain" | "snow" | "thunderstorm" | "strong_wind" | "low_visibility" | "fog" | "extreme_heat" | "freezing" | "official_warning";
  level: "caution" | "severe";
  detail: string;
}

export interface Waypoint {
  latitude: number;
  longitude: number;
  distanceKm: number;
  /** estimated passing time, ISO UTC */
  eta: string;
}

export interface WaypointWeather extends Waypoint {
  place: string;
  /** null: no forecast covers this time or place */
  weather: Pick<HourlyForecastPoint, "time" | "temperatureC" | "precipitationMm" | "precipitationProbability" | "windSpeedKmh" | "windGustKmh" | "visibilityKm" | "weatherCode" | "weatherText"> | null;
  hazards: TravelHazard[];
  source?: string;
}

export interface RouteLine {
  mode: TravelMode;
  distanceKm: number;
  durationSeconds: number;
  coordinates: [number, number][];
  /** how the line and the duration were obtained */
  basis: string;
}

const SPEED_KMH = { train: 70, flight: 750 };
const FLIGHT_OVERHEAD_S = 45 * 60;

export function straightLine(from: ResolvedLocation, to: ResolvedLocation, mode: "train" | "flight"): RouteLine {
  const rad = Math.PI / 180;
  const [la1, lo1, la2, lo2] = [from.latitude * rad, from.longitude * rad, to.latitude * rad, to.longitude * rad];
  const v = (la: number, lo: number) => [Math.cos(la) * Math.cos(lo), Math.cos(la) * Math.sin(lo), Math.sin(la)];
  const [a, b] = [v(la1, lo1), v(la2, lo2)];
  const angle = Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]))) || 1e-9;
  let previous = from.longitude;
  const coordinates = Array.from({ length: 65 }, (_, i): [number, number] => {
    const f = i / 64;
    const [s, t] = [Math.sin((1 - f) * angle) / Math.sin(angle), Math.sin(f * angle) / Math.sin(angle)];
    const [x, y, z] = [0, 1, 2].map((k) => a[k] * s + b[k] * t);
    let lon = Math.atan2(y, x) / rad;
    // keep the line continuous across the date line
    while (lon - previous > 180) lon -= 360;
    while (lon - previous < -180) lon += 360;
    previous = lon;
    return [lon, Math.atan2(z, Math.hypot(x, y)) / rad];
  });
  const distanceKm = haversineKm(from.latitude, from.longitude, to.latitude, to.longitude);
  return {
    mode, distanceKm, coordinates,
    durationSeconds: Math.round((distanceKm / SPEED_KMH[mode]) * 3600 + (mode === "flight" ? FLIGHT_OVERHEAD_S : 0)),
    basis: `Straight line at an assumed ${SPEED_KMH[mode]} km/h. This is not a real ${mode === "train" ? "railway route" : "flight path"} or timetable.`,
  };
}

export function roadRoute(route: RouteResult): RouteLine {
  return {
    mode: "driving", distanceKm: route.distanceMeters / 1000, durationSeconds: route.durationSeconds, coordinates: route.geometry.coordinates,
    basis: "Road route from OSRM on OpenStreetMap data, without live traffic or closures.",
  };
}

/** Evenly spaced points with the time you would pass them. Always includes both ends. */
export function waypoints(line: RouteLine, departure: number): Waypoint[] {
  const count = Math.max(2, Math.min(8, Math.round(line.distanceKm / 100) + 2));
  const cumulative = [0];
  for (let i = 1; i < line.coordinates.length; i++) {
    const [a, b] = [line.coordinates[i - 1], line.coordinates[i]];
    cumulative.push(cumulative[i - 1] + haversineKm(a[1], a[0], b[1], b[0]));
  }
  const length = cumulative[cumulative.length - 1] || 1;
  return Array.from({ length: count }, (_, i) => {
    const f = i / (count - 1);
    let j = cumulative.findIndex((d) => d >= f * length - 1e-9);
    if (j < 0) j = cumulative.length - 1;
    const [lon, latitude] = line.coordinates[j];
    return {
      latitude, longitude: ((lon + 540) % 360) - 180,
      distanceKm: Math.round(f * line.distanceKm),
      eta: new Date(departure + f * line.durationSeconds * 1000).toISOString(),
    };
  });
}

/**
 * When a trip starts. "tomorrow" is eight in the morning there, not the present hour a day later, and a time without an
 * offset is the clock at the start of the trip.
 */
export function departureTime(text: string | undefined, timezone: string | undefined, now = Date.now()): Date {
  if (!text) return new Date(now);
  if (text === "tomorrow") return new Date(localIsoToEpoch(`${addDays(toLocalIso(now, timezone).slice(0, 10), 1)}T08:00`, timezone));
  const at = /(?:Z|[+-]\d\d:?\d\d)$/i.test(text) ? Date.parse(text) : localIsoToEpoch(text.length === 10 ? `${text}T08:00` : text.slice(0, 16), timezone);
  return new Date(Number.isNaN(at) ? now : at);
}

/** The forecast step covering an instant, or null when the forecast does not reach it. */
export function stepAt(hourly: HourlyForecastPoint[], timezone: string | undefined, at: number): HourlyForecastPoint | null {
  let best: HourlyForecastPoint | null = null;
  for (const h of hourly) {
    const start = localIsoToEpoch(h.time, timezone);
    if (start <= at && at < start + (h.stepHours ?? 1) * 3_600_000) best = h;
  }
  return best;
}

export function hazardsOf(h: HourlyForecastPoint | null): TravelHazard[] {
  if (!h) return [];
  const out: TravelHazard[] = [];
  const add = (code: TravelHazard["code"], level: TravelHazard["level"], detail: string) => out.push({ code, level, detail });
  const code = h.weatherCode;
  const perHour = h.precipitationMm === undefined ? undefined : h.precipitationMm / (h.stepHours ?? 1);
  if (code !== undefined && code >= 95) add("thunderstorm", "severe", "Thunderstorm in the forecast");
  if (code !== undefined && ((code >= 71 && code <= 77) || code === 85 || code === 86)) add("snow", code === 75 || code === 86 ? "severe" : "caution", h.weatherText ?? "Snow");
  else if (perHour !== undefined && perHour >= 7.5) add("heavy_rain", "severe", `${Math.round(perHour * 10) / 10} mm/h of rain`);
  else if (perHour !== undefined && perHour >= 1) add("rain", "caution", `${Math.round(perHour * 10) / 10} mm/h of rain`);
  else if ((h.precipitationProbability ?? 0) >= 60) add("rain", "caution", `${Math.round(h.precipitationProbability!)}% chance of rain`);
  const wind = Math.max(h.windGustKmh ?? 0, h.windSpeedKmh ?? 0);
  if (wind >= 75) add("strong_wind", "severe", `Gusts to ${Math.round(wind)} km/h`);
  else if (wind >= 50) add("strong_wind", "caution", `Wind to ${Math.round(wind)} km/h`);
  if (h.visibilityKm !== undefined && h.visibilityKm < 1) add("low_visibility", "severe", `Visibility ${h.visibilityKm} km`);
  else if (code === 45 || code === 48) add("fog", "caution", "Fog in the forecast");
  if (h.temperatureC !== undefined && h.temperatureC >= 40) add("extreme_heat", "caution", `${Math.round(h.temperatureC)} °C`);
  if (h.temperatureC !== undefined && h.temperatureC <= 1 && (perHour ?? 0) > 0) add("freezing", "caution", "Near or below freezing with precipitation: ice is possible");
  return out;
}

export function warningHazard(alerts: Alert[]): TravelHazard[] {
  return alerts.filter((a) => a.severity === "orange" || a.severity === "red")
    .map((a) => ({ code: "official_warning", level: a.severity === "red" ? "severe" : "caution", detail: a.title }));
}

export interface TravelSummary {
  level: "no_hazard_found" | "caution" | "severe" | "unknown";
  message: string;
  coverage: { withForecast: number; total: number };
  disclaimer: string;
}

export function summarize(points: WaypointWeather[]): TravelSummary {
  const withForecast = points.filter((p) => p.weather).length;
  const hazards = points.flatMap((p) => p.hazards);
  const level = hazards.some((h) => h.level === "severe") ? "severe" : hazards.length > 0 ? "caution"
    : withForecast < points.length ? "unknown" : "no_hazard_found";
  const worst = points.find((p) => p.hazards.some((h) => h.level === "severe")) ?? points.find((p) => p.hazards.length > 0);
  const message =
    level === "unknown" ? `The forecast covers only ${withForecast} of ${points.length} points, so the trip cannot be assessed fully.`
    : worst ? `Most relevant near ${worst.place}: ${worst.hazards[0].detail}.`
    : "No weather hazard was found in the forecast for the times you would pass.";
  return {
    level, message, coverage: { withForecast, total: points.length },
    disclaimer: "Weather information only. It does not know about road closures, traffic or cancellations, and it is not a judgement that a trip is safe.",
  };
}
