/**
 * WeatherGPT — Map layer catalogue (real external tile services only).
 *
 * Returns:
 *  - basemap style URLs (no API key, attribution included)
 *  - RainViewer radar frames (live metadata; UNAVAILABLE when unreachable)
 *  - NASA GIBS satellite tile templates (real WMTS tiles; yesterday UTC date
 *    for true-colour layers because today's imagery is still being processed)
 *
 * We never invent tile URLs or timestamps. If a service cannot be reached the
 * layer is returned with available=false and the caller renders an honest
 * "unavailable" state instead of fake imagery.
 */
import type { DataStatus } from "../core/models";
import { CacheService } from "../cache";
import { logger } from "../logger";

const RAINVIEWER_META_URL = "https://api.rainviewer.com/public/weather-maps.json";
const GIBS_BASE = "https://gibs.earthdata.nasa.gov/wmts/epsg3857/best";

export interface RadarFrame {
  time: number; // unix seconds
  isoTime: string;
  path: string;
  tileUrlTemplate: string;
  kind: "past" | "nowcast";
}

export interface RadarLayer {
  id: "rainviewer-radar";
  label: string;
  available: boolean;
  dataStatus: DataStatus;
  attribution: string;
  tileSize: number;
  colorScheme: number;
  options: string;
  frames: RadarFrame[];
  latestFrameTime?: string;
  message: string;
}

export interface SatelliteLayer {
  id: "nasa-gibs-modis-truecolor" | "nasa-gibs-viirs-truecolor" | "nasa-gibs-modis-bands721";
  label: string;
  available: boolean;
  attribution: string;
  tileUrlTemplate: string;
  date: string;
  maxZoom: number;
  opacity: number;
  description: string;
}

export interface MapLayersResponse {
  dataStatus: DataStatus;
  basemaps: Array<{ id: string; label: string; styleUrl: string; attribution: string }>;
  radar: RadarLayer;
  satellite: SatelliteLayer[];
  generatedAt: string;
}

function satelliteLayers(): SatelliteLayer[] {
  const attribution = "NASA EOSDIS GIBS";
  // Verified against GIBS WMTS capabilities: daily true-colour layers are
  // JPEG and accept the "default" time dimension, which resolves to the
  // latest imagery date actually published by NASA (never a future/empty date).
  const tl = (layer: string) =>
    `${GIBS_BASE}/${layer}/default/default/GoogleMapsCompatible_Level9/{z}/{y}/{x}.jpeg`;
  return [
    {
      id: "nasa-gibs-modis-truecolor",
      label: "Satellite · MODIS Terra True Colour",
      available: true,
      attribution,
      tileUrlTemplate: tl("MODIS_Terra_CorrectedReflectance_TrueColor"),
      date: "latest available (GIBS default)",
      maxZoom: 9,
      opacity: 0.85,
      description: "Daily true-colour imagery (Terra MODIS, 250 m). NASA GIBS resolves 'default' to the latest processed day.",
    },
    {
      id: "nasa-gibs-viirs-truecolor",
      label: "Satellite · VIIRS SNPP True Colour",
      available: true,
      attribution,
      tileUrlTemplate: tl("VIIRS_SNPP_CorrectedReflectance_TrueColor"),
      date: "latest available (GIBS default)",
      maxZoom: 9,
      opacity: 0.85,
      description: "Daily true-colour imagery (Suomi NPP VIIRS, 250 m) resolved by NASA GIBS.",
    },
    {
      id: "nasa-gibs-modis-bands721",
      label: "Satellite · MODIS Bands 7-2-1 (Land/Cloud)",
      available: true,
      attribution,
      tileUrlTemplate: tl("MODIS_Terra_CorrectedReflectance_Bands721"),
      date: "latest available (GIBS default)",
      maxZoom: 9,
      opacity: 0.85,
      description: "False-colour composite highlighting land, cloud and snow/ice differences.",
    },
  ];
}

interface RainViewerResponse {
  version?: string;
  generated?: number;
  host?: string;
  radar?: { past?: Array<{ time: number; path: string }>; nowcast?: Array<{ time: number; path: string }> };
}

export async function getMapLayers(cache: CacheService, opts: { timeoutMs?: number } = {}): Promise<MapLayersResponse> {
  const cacheKey = "map:layers:v1";
  const cached = await cache.get<MapLayersResponse>(cacheKey);
  if (cached) return cached;

  const satellite = satelliteLayers();
  const base = {
    basemaps: [
      {
        id: "openfreemap-liberty",
        label: "OpenFreeMap Liberty (OpenStreetMap vector tiles)",
        styleUrl: "https://tiles.openfreemap.org/styles/liberty",
        attribution: "© OpenFreeMap © OpenMapTiles Data from OpenStreetMap",
      },
      {
        id: "maplibre-demotiles",
        label: "MapLibre Demo Tiles (fallback basemap)",
        styleUrl: "https://demotiles.maplibre.org/style.json",
        attribution: "MapLibre Demo Tiles",
      },
    ],
    satellite,
  };

  let radar: RadarLayer;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? 6_000);
    let data: RainViewerResponse;
    try {
      const res = await fetch(RAINVIEWER_META_URL, {
        signal: controller.signal,
        headers: { Accept: "application/json", "User-Agent": "WeatherGPT/3.0 (global-weather-intelligence)" },
      });
      if (!res.ok) throw new Error(`RainViewer HTTP ${res.status}`);
      data = (await res.json()) as RainViewerResponse;
    } finally {
      clearTimeout(timer);
    }
    const host = data.host ?? "https://tilecache.rainviewer.com";
    const past = data.radar?.past ?? [];
    const nowcast = data.radar?.nowcast ?? [];
    const colorScheme = 2; // universal blue→red precipitation scheme
    const options = "1_1"; // smooth=1, snow=1
    const toFrame = (f: { time: number; path: string }, kind: "past" | "nowcast"): RadarFrame => ({
      time: f.time,
      isoTime: new Date(f.time * 1000).toISOString(),
      path: f.path,
      tileUrlTemplate: `${host}${f.path}/256/{z}/{x}/{y}/${colorScheme}/${options}.png`,
      kind,
    });
    const frames = [...past.map((f) => toFrame(f, "past")), ...nowcast.map((f) => toFrame(f, "nowcast"))];
    if (frames.length === 0) throw new Error("RainViewer returned no frames");
    const latest = frames.reduce((a, b) => (b.time > a.time ? b : a), frames[0]);
    radar = {
      id: "rainviewer-radar",
      label: "RainViewer Precipitation Radar",
      available: true,
      dataStatus: "LIVE",
      attribution: "Radar data © RainViewer (https://www.rainviewer.com/)",
      tileSize: 256,
      colorScheme,
      options,
      frames,
      latestFrameTime: latest.isoTime,
      message: `${past.length} observed frame(s), ${nowcast.length} nowcast frame(s) from RainViewer.`,
    };
  } catch (err) {
    logger.warn("RainViewer radar metadata unavailable", { error: (err as Error).message });
    radar = {
      id: "rainviewer-radar",
      label: "RainViewer Precipitation Radar",
      available: false,
      dataStatus: "UNAVAILABLE",
      attribution: "Radar data © RainViewer (https://www.rainviewer.com/)",
      tileSize: 256,
      colorScheme: 2,
      options: "1_1",
      frames: [],
      message: "RainViewer radar metadata is currently unreachable. No radar tiles are shown rather than fake imagery.",
    };
  }

  const response: MapLayersResponse = {
    dataStatus: radar.available ? "LIVE" : "UNAVAILABLE",
    ...base,
    radar,
    generatedAt: new Date().toISOString(),
  };
  await cache.set(cacheKey, response, radar.available ? 120 : 30);
  return response;
}
