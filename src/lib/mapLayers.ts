/** Colours and numbers for the map layers that are drawn from model grid points. */
import type { PointConditions } from "./types";
import type { Format } from "./format";
import type { Settings } from "./store";

export const GRID_LAYERS = ["temperature", "rain", "clouds", "wind", "humidity", "pressure", "airQuality"] as const;
export type GridLayer = (typeof GRID_LAYERS)[number];
export type Layer = GridLayer | "radar" | "satellite" | "warnings" | "events" | "none";
export const LAYERS: Layer[] = [...GRID_LAYERS, "radar", "satellite", "warnings", "events", "none"];
export const isGrid = (l: Layer): l is GridLayer => GRID_LAYERS.includes(l as GridLayer);

interface Look { value: (p: PointConditions) => number | undefined; stops: [number, string][]; show: (v: number, f: Format, s: Settings) => string; unit: (f: Format, s: Settings) => string }
const plain = (v: number, f: Format) => f.num(v);
const BLUES: [number, string][] = [[0, "#eaf3fe"], [25, "#b5d3f8"], [50, "#7fb3f0"], [75, "#3f7fd0"], [100, "#0e3d7e"]];

export const LOOKS: Record<GridLayer, Look> = {
  temperature: { value: (p) => p.temperatureC, show: (v, f) => f.temp(v), unit: (f) => f.tempUnit,
    stops: [[-30, "#0e3d7e"], [-10, "#3f7fd0"], [5, "#9fc6f5"], [15, "#e9e9ea"], [25, "#f6b48f"], [35, "#e4632f"], [45, "#8e1f1f"]] },
  rain: { value: (p) => p.precipitationMm, show: (v, f) => f.rain(v), unit: (_f, s) => (s.temperature === "F" ? "in" : "mm"), stops: [[0, "#eef2f6"], [0.5, "#b5d3f8"], [2, "#7fb3f0"], [5, "#3f7fd0"], [15, "#0e3d7e"]] },
  clouds: { value: (p) => p.cloudCoverPercent, show: (v, f) => f.percent(v), unit: () => "%", stops: BLUES },
  wind: { value: (p) => p.windSpeedKmh, show: (v, f) => f.num(f.toWind(v)), unit: (f) => f.windUnit, stops: [[0, "#eaf3fe"], [20, "#b5d3f8"], [40, "#7fb3f0"], [70, "#3f7fd0"], [110, "#0e3d7e"]] },
  humidity: { value: (p) => p.humidityPercent, show: (v, f) => f.percent(v), unit: () => "%", stops: BLUES },
  pressure: { value: (p) => p.pressureHpa, show: plain, unit: () => "hPa", stops: [[970, "#0e3d7e"], [1000, "#9fc6f5"], [1013, "#e9e9ea"], [1025, "#f6b48f"], [1045, "#8e1f1f"]] },
  airQuality: { value: (p) => p.usAqi, show: plain, unit: () => "US AQI", stops: [[25, "#00e400"], [75, "#ffff00"], [125, "#ff7e00"], [175, "#ff0000"], [250, "#8f3f97"], [350, "#7e0023"]] },
};

const luminance = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)).reduce((a, c, i) => a + c * [0.2126, 0.7152, 0.0722][i], 0);
/** The colour of a value, and a text colour that can be read on it. */
export function colourOf(layer: GridLayer, v: number): { fill: string; text: string } {
  const { stops } = LOOKS[layer];
  const i = stops.findIndex(([at]) => v <= at);
  let fill: string;
  if (i === 0) fill = stops[0][1];
  else if (i < 0) fill = stops[stops.length - 1][1];
  else {
    const [[a, ca], [b, cb]] = [stops[i - 1], stops[i]];
    const mix = (v - a) / (b - a);
    // The air quality index has categories, so its colours are not blended.
    fill = layer === "airQuality" ? (v <= (a + b) / 2 ? ca : cb) : `#${[1, 3, 5].map((k) => Math.round(parseInt(ca.slice(k, k + 2), 16) * (1 - mix) + parseInt(cb.slice(k, k + 2), 16) * mix).toString(16).padStart(2, "0")).join("")}`;
  }
  return { fill, text: luminance(fill) > 0.3 ? "#111111" : "#ffffff" };
}
