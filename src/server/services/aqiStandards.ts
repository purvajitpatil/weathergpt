/**
 * WeatherGPT — Documented air-quality index standards.
 *
 * A concentration is not an index. These functions turn 24-hour mean particulate
 * concentrations (µg/m³) into an index under a named standard:
 *   - US EPA: 40 CFR Part 58 Appendix G as revised in 2024.
 *     https://www.law.cornell.edu/cfr/text/40/appendix-G_to_part_58
 *   - India: CPCB National Air Quality Index (2014).
 *     https://cpcb.nic.in/National-Air-Quality-Index/
 */

export type AqiStandard = "us_epa" | "in_cpcb" | "eu_eea";

export interface AqiIndex {
  standard: AqiStandard;
  standardLabel: string;
  value: number;
  category: string;
  dominantPollutant?: "pm25" | "pm10";
  /** what the number was computed from, shown to the user */
  basis: string;
}

type Band = [cLow: number, cHigh: number, iLow: number, iHigh: number];

const TABLES: Record<"us_epa" | "in_cpcb", { label: string; decimals: Record<"pm25" | "pm10", number>; pm25: Band[]; pm10: Band[]; categories: [number, string][] }> = {
  us_epa: {
    label: "US EPA AQI (2024 breakpoints)",
    decimals: { pm25: 1, pm10: 0 },
    pm25: [[0, 9, 0, 50], [9.1, 35.4, 51, 100], [35.5, 55.4, 101, 150], [55.5, 125.4, 151, 200], [125.5, 225.4, 201, 300], [225.5, 325.4, 301, 500]],
    pm10: [[0, 54, 0, 50], [55, 154, 51, 100], [155, 254, 101, 150], [255, 354, 151, 200], [355, 424, 201, 300], [425, 604, 301, 500]],
    categories: [[50, "Good"], [100, "Moderate"], [150, "Unhealthy for sensitive groups"], [200, "Unhealthy"], [300, "Very unhealthy"], [Infinity, "Hazardous"]],
  },
  in_cpcb: {
    label: "India CPCB National AQI",
    decimals: { pm25: 0, pm10: 0 },
    pm25: [[0, 30, 0, 50], [31, 60, 51, 100], [61, 90, 101, 200], [91, 120, 201, 300], [121, 250, 301, 400], [251, 380, 401, 500]],
    pm10: [[0, 50, 0, 50], [51, 100, 51, 100], [101, 250, 101, 200], [251, 350, 201, 300], [351, 430, 301, 400], [431, 510, 401, 500]],
    categories: [[50, "Good"], [100, "Satisfactory"], [200, "Moderate"], [300, "Poor"], [400, "Very poor"], [Infinity, "Severe"]],
  },
};

function subIndex(c: number, bands: Band[], decimals: number): number {
  const f = 10 ** decimals;
  const v = Math.floor(c * f) / f; // both standards truncate, not round
  const band = bands.find((b) => v <= b[1]);
  if (!band) return 500;
  const [cl, ch, il, ih] = band;
  return Math.round(((ih - il) / (ch - cl)) * (Math.max(v, cl) - cl) + il);
}

export function categoryFor(standard: "us_epa" | "in_cpcb", value: number): string {
  return TABLES[standard].categories.find(([max]) => value <= max)![1];
}

/** Undefined when neither particulate is known: no data is not "good air". */
export function particulateAqi(standard: "us_epa" | "in_cpcb", mean24h: { pm25?: number; pm10?: number }): AqiIndex | undefined {
  const t = TABLES[standard];
  const parts = (["pm25", "pm10"] as const)
    .filter((p) => typeof mean24h[p] === "number" && Number.isFinite(mean24h[p]) && mean24h[p]! >= 0)
    .map((p) => ({ p, i: subIndex(mean24h[p]!, t[p], t.decimals[p]) }))
    .sort((a, b) => b.i - a.i);
  if (parts.length === 0) return undefined;
  return {
    standard,
    standardLabel: t.label,
    value: parts[0].i,
    category: categoryFor(standard, parts[0].i),
    dominantPollutant: parts[0].p,
    basis: `24-hour mean ${parts.map((x) => (x.p === "pm25" ? "PM2.5" : "PM10")).join(" and ")} only; gases are not included`,
  };
}

/** European AQI bands as published by Open-Meteo/EEA. */
export function euCategory(value: number): string {
  return value <= 20 ? "Good" : value <= 40 ? "Fair" : value <= 60 ? "Moderate" : value <= 80 ? "Poor" : value <= 100 ? "Very poor" : "Extremely poor";
}
