/** Everyday advice from fixed limits. The value behind each line is shown with it. */
import type { HourlyForecastPoint, WeatherPayload } from "./types";
import type { Key } from "./i18n";

export interface Advice { key: Key; kind: "chance" | "uv" | "temp" | "aqi" | "wind" | "rain"; value: number }
const top = (list: (number | undefined)[]) => list.filter((v): v is number => v !== undefined).reduce<number | undefined>((a, b) => (a === undefined ? b : Math.max(a, b)), undefined);

/** `hours` are the coming hours in the place's own time. */
export function advice(d: Pick<WeatherPayload, "forecast" | "aqi">, hours: HourlyForecastPoint[]): Advice[] {
  const soon = hours.slice(0, 12);
  const out: Advice[] = [];
  const add = (key: Key, kind: Advice["kind"], v: number | undefined, from: number) => { if (v !== undefined && v >= from) out.push({ key, kind, value: v }); };
  const chance = top(soon.map((h) => h.precipitationProbability));
  // A source without probabilities still gives amounts.
  if (chance !== undefined) add("rec_rain", "chance", chance, 50);
  else add("rec_rain", "rain", soon.length ? soon.reduce((a, h) => a + (h.precipitationMm ?? 0), 0) : undefined, 1);
  const first = soon[0]?.time.slice(0, 10);
  const day = d.forecast?.daily.find((x) => x.date === first);
  // After sunset the day's UV peak has passed.
  if (day?.sunset && soon[0].time < day.sunset) add("rec_uv", "uv", day.uvIndexMax, 6);
  const feels = soon.map((h) => h.feelsLikeC ?? h.temperatureC);
  add("rec_heat", "temp", top(feels), 38);
  const cold = top(feels.map((v) => (v === undefined ? undefined : -v)));
  if (cold !== undefined && cold >= 0) out.push({ key: "rec_cold", kind: "temp", value: -cold });
  add("rec_wind", "wind", top(soon.map((h) => h.windGustKmh ?? h.windSpeedKmh)), 60);
  add("rec_air", "aqi", d.aqi?.usAqi, 101);
  return out;
}
