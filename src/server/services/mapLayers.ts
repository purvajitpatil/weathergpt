/**
 * WeatherGPT — Map layer catalogue (real tile services only).
 *
 * Radar: RainViewer past frames. Since 2026 the free service has no nowcast, zoom levels
 * up to 7, one colour scheme and is for personal or educational use:
 * https://rainviewer.com/api/transition-faq.html
 * Satellite: NASA GIBS. Each layer's real image time is read from the tile's
 * `layer-time-actual` header, so the age shown is measured and not assumed.
 *
 * A service that cannot be reached is returned with available=false.
 */
import type { DataStatus } from "../core/models";
import { CacheService } from "../cache";
import { getJson, getResponse } from "../utils/http";
import { logger } from "../logger";

const RAINVIEWER_META_URL = "https://api.rainviewer.com/public/weather-maps.json";
const GIBS_BASE = "https://gibs.earthdata.nasa.gov/wmts/epsg3857/best";

export interface RadarFrame {
  time: number;
  isoTime: string;
  path: string;
  tileUrlTemplate: string;
  kind: "past";
}

export interface RadarLayer {
  id: "rainviewer-radar";
  provider: "RainViewer";
  label: string;
  available: boolean;
  dataStatus: DataStatus;
  attribution: string;
  attributionUrl: string;
  coverage: string;
  terms: string;
  tileSize: number;
  maxZoom: number;
  frames: RadarFrame[];
  latestFrameTime?: string;
  message: string;
}

export interface SatelliteLayer {
  id: string;
  provider: "NASA GIBS";
  label: string;
  kind: "daily" | "near_real_time";
  available: boolean;
  dataStatus: DataStatus;
  attribution: string;
  tileUrlTemplate: string;
  /** when the picture was taken, as reported by NASA */
  imageTime?: string;
  ageHours?: number;
  resolution: string;
  coverage: string;
  maxZoom: number;
  description: string;
}

export interface MapLayersResponse {
  dataStatus: DataStatus;
  basemaps: { id: string; label: string; styleUrl: string; attribution: string }[];
  radar: RadarLayer;
  satellite: SatelliteLayer[];
  generatedAt: string;
}

const SATELLITE = [
  { id: "viirs-true-colour", layer: "VIIRS_NOAA20_CorrectedReflectance_TrueColor", set: 9, ext: "jpg", daily: true, label: "True colour (daily)", resolution: "250 m", coverage: "Whole world once a day, daylight only", description: "What the Earth looks like from the NOAA-20 satellite. One picture a day, so it is not live." },
  { id: "goes-east", layer: "GOES-East_ABI_GeoColor", set: 7, ext: "png", daily: false, label: "Americas, every 10 min", resolution: "1 km", coverage: "North and South America, Atlantic", description: "GeoColor from GOES-East. Night pictures are infrared with city lights added." },
  { id: "goes-west", layer: "GOES-West_ABI_GeoColor", set: 7, ext: "png", daily: false, label: "Pacific, every 10 min", resolution: "1 km", coverage: "Pacific and western Americas", description: "GeoColor from GOES-West." },
  { id: "himawari", layer: "Himawari_AHI_Band13_Clean_Infrared", set: 6, ext: "png", daily: false, label: "Asia and Australia infrared, every 10 min", resolution: "2 km", coverage: "East Asia, eastern India, Australia, western Pacific", description: "Infrared cloud tops from Himawari. Colder, higher clouds stand out, day and night." },
  { id: "imerg-rain", layer: "IMERG_Precipitation_Rate", set: 6, ext: "png", daily: false, label: "Rain estimate from satellites", resolution: "10 km", coverage: "Between 60° north and south", description: "NASA IMERG. An estimate made hours later, not radar." },
] as const;

/** NASA answers with the picture it actually has; the header says from when. */
async function satelliteLayer(s: (typeof SATELLITE)[number], timeoutMs: number): Promise<SatelliteLayer> {
  const url = (time: string, tile = "{z}/{y}/{x}") => `${GIBS_BASE}/${s.layer}/default/${time}/GoogleMapsCompatible_Level${s.set}/${tile}.${s.ext}`;
  const base = { id: s.id, provider: "NASA GIBS" as const, label: s.label, kind: s.daily ? "daily" as const : "near_real_time" as const, attribution: "NASA EOSDIS GIBS", resolution: s.resolution, coverage: s.coverage, maxZoom: s.set, description: s.description };
  // Today's daily mosaic is still being filled in, so ask for yesterday.
  const times = s.daily ? [1, 2].map((d) => new Date(Date.now() - d * 86_400_000).toISOString().slice(0, 10)) : ["default"];
  for (const time of times) {
    try {
      const res = await getResponse("nasa-gibs", url(time, "0/0/0"), { timeoutMs });
      await res.body?.cancel();
      const actual = res.headers.get("layer-time-actual") ?? undefined;
      const age = actual ? (Date.now() - Date.parse(actual)) / 3_600_000 : undefined;
      if (age === undefined || !Number.isFinite(age)) continue;
      const fresh = age <= (s.daily ? 60 : s.id === "imerg-rain" ? 24 : 3);
      return { ...base, available: true, dataStatus: fresh ? "LIVE" : "STALE", tileUrlTemplate: url(s.daily ? time : actual!), imageTime: actual, ageHours: Math.round(age * 10) / 10 };
    } catch (err) {
      logger.warn("Satellite layer unavailable", { layer: s.layer, error: (err as Error).message });
    }
  }
  return { ...base, available: false, dataStatus: "UNAVAILABLE", tileUrlTemplate: "" };
}

export interface RainViewerResponse {
  host?: string;
  radar?: { past?: { time: number; path: string }[] };
}

async function radarLayer(timeoutMs: number): Promise<RadarLayer> {
  const base = {
    id: "rainviewer-radar" as const, provider: "RainViewer" as const, label: "Rain radar", attribution: "Radar: RainViewer", attributionUrl: "https://www.rainviewer.com/",
    coverage: "Only where national radars share data: much of North America, Europe, Japan, Australia and parts of Asia and South America. No colour can mean no rain or no radar.",
    terms: "Free for personal and educational use. A commercial site needs another radar provider.", tileSize: 256, maxZoom: 7,
  };
  try {
    const data = await getJson<RainViewerResponse>("rainviewer", RAINVIEWER_META_URL, { timeoutMs });
    const host = data.host ?? "https://tilecache.rainviewer.com";
    if (!/^https:\/\/([a-z0-9-]+\.)*rainviewer\.com$/.test(host)) throw new Error("Unexpected radar tile host");
    const frames = (data.radar?.past ?? []).map((f): RadarFrame => ({
      time: f.time, isoTime: new Date(f.time * 1000).toISOString(), path: f.path, kind: "past", tileUrlTemplate: `${host}${f.path}/256/{z}/{x}/{y}/2/1_1.png`,
    })).sort((a, b) => a.time - b.time);
    if (frames.length === 0) throw new Error("RainViewer returned no frames");
    const latest = frames[frames.length - 1];
    const stale = Date.now() - latest.time * 1000 > 30 * 60_000;
    return { ...base, available: true, dataStatus: stale ? "STALE" : "LIVE", frames, latestFrameTime: latest.isoTime, message: `${frames.length} observed radar pictures, 10 minutes apart. This is not a forecast.` };
  } catch (err) {
    logger.warn("Radar metadata unavailable", { error: (err as Error).message });
    return { ...base, available: false, dataStatus: "UNAVAILABLE", frames: [], message: "The radar service is unreachable right now." };
  }
}

export async function getMapLayers(cache: CacheService, opts: { timeoutMs?: number } = {}): Promise<MapLayersResponse> {
  const cacheKey = "map:layers:v3";
  const cached = await cache.get<MapLayersResponse>(cacheKey);
  if (cached) return cached;
  const timeoutMs = opts.timeoutMs ?? 6_000;
  const [radar, ...satellite] = await Promise.all([radarLayer(timeoutMs), ...SATELLITE.map((s) => satelliteLayer(s, timeoutMs))] as const);
  const parts = [radar.available, ...satellite.map((s) => s.available)];
  const response: MapLayersResponse = {
    dataStatus: parts.every(Boolean) ? "LIVE" : parts.some(Boolean) ? "PARTIAL" : "UNAVAILABLE",
    basemaps: ["positron", "dark", "liberty"].map((s) => ({ id: `openfreemap-${s}`, label: `OpenFreeMap ${s}`, styleUrl: `https://tiles.openfreemap.org/styles/${s}`, attribution: "OpenFreeMap © OpenMapTiles Data from OpenStreetMap" })),
    radar, satellite: satellite as SatelliteLayer[], generatedAt: new Date().toISOString(),
  };
  await cache.set(cacheKey, response, parts.every(Boolean) ? 240 : 45);
  return response;
}
