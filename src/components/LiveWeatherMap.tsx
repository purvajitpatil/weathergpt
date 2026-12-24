/**
 * WeatherGPT — Interactive world weather map (MapLibre GL JS).
 *
 * Real, verifiable layers only:
 *  - Vector basemap (OpenFreeMap "Liberty", fallback MapLibre demo tiles)
 *  - RainViewer precipitation radar frames (observed + nowcast) with playback
 *  - NASA GIBS satellite imagery (MODIS/VIIRS true colour, MODIS 7-2-1)
 *  - Current-location marker from live weather payload
 *
 * No synthetic/fake radar or satellite imagery is drawn. When a layer's
 * metadata is unavailable the UI says so and shows the basemap only.
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import 'maplibre-gl/dist/maplibre-gl.css';
import type { Map as MlMap, RasterTileSource } from 'maplibre-gl';
import {
  Layers,
  Play,
  Pause,
  Satellite,
  CloudRain,
  MapPin,
  AlertTriangle,
  Radio,
  RefreshCw,
} from 'lucide-react';
import type { LocationWeather, AlertItem, DataStatus } from '../types';
import { api, type MapLayersPayload } from '../lib/api';

interface LiveWeatherMapProps {
  weather: LocationWeather;
  alerts: AlertItem[];
  onSelectCoordinates?: (lat: number, lon: number) => void;
}

export type MapLayerType = 'radar' | 'satellite' | 'none';

const DEFAULT_STYLE = 'https://tiles.openfreemap.org/styles/liberty';
const FALLBACK_STYLE = 'https://demotiles.maplibre.org/style.json';

const STATUS_STYLES: Record<DataStatus, string> = {
  LIVE: 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30',
  PARTIAL: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  STALE: 'bg-amber-500/15 text-amber-300 border-amber-500/30',
  UNAVAILABLE: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
  DEMO: 'bg-purple-500/15 text-purple-300 border-purple-500/30',
};

function fmtCoord(v: number | undefined): string {
  return typeof v === 'number' && Number.isFinite(v) ? v.toFixed(3) : '—';
}

export const LiveWeatherMap: React.FC<LiveWeatherMapProps> = ({ weather, alerts, onSelectCoordinates }) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<MlMap | null>(null);
  const selectCbRef = useRef(onSelectCoordinates);
  selectCbRef.current = onSelectCoordinates;

  const [ml, setMl] = useState<typeof import('maplibre-gl') | null>(null);
  const [mapReady, setMapReady] = useState(false);
  const [styleEpoch, setStyleEpoch] = useState(0);
  const [mapError, setMapError] = useState<string | null>(null);
  const [layers, setLayers] = useState<MapLayersPayload | null>(null);
  const [layersError, setLayersError] = useState<string | null>(null);
  const [layersLoading, setLayersLoading] = useState(true);
  const [activeLayer, setActiveLayer] = useState<MapLayerType>('radar');
  const [satelliteId, setSatelliteId] = useState<string>('nasa-gibs-modis-truecolor');
  const [frameIndex, setFrameIndex] = useState<number>(0);
  const [playing, setPlaying] = useState(false);
  const [basemapIdx, setBasemapIdx] = useState(0);
  const [failedTiles, setFailedTiles] = useState(false);
  const [cursor, setCursor] = useState<{ lat: number; lon: number } | null>(null);

  const centerLat = typeof weather.latitude === 'number' ? weather.latitude : 20;
  const centerLon = typeof weather.longitude === 'number' ? weather.longitude : 78.96;
  const status: DataStatus = weather.dataStatus ?? (weather.dataMode === 'demo' ? 'DEMO' : weather.temp !== undefined ? 'LIVE' : 'UNAVAILABLE');

  // ── 1. Load real layer metadata from our backend ───────────────────────────
  const loadLayers = useMemo(
    () => async () => {
      setLayersLoading(true);
      setLayersError(null);
      try {
        const payload = await api.mapLayers();
        setLayers(payload);
      } catch (err) {
        setLayersError((err as Error).message || 'Layer metadata unavailable');
      } finally {
        setLayersLoading(false);
        setFailedTiles(false);
      }
    },
    []
  );

  useEffect(() => {
    void loadLayers();
  }, [loadLayers]);

  // ── 2. Initialise MapLibre (lazy-loaded) ───────────────────────────────────
  useEffect(() => {
    let cancelled = false;
    let map: MlMap | null = null;
    (async () => {
      try {
        const mod = await import('maplibre-gl');
        if (cancelled || !containerRef.current) return;
        setMl(mod);
        map = new mod.Map({
          container: containerRef.current,
          style: DEFAULT_STYLE,
          center: [centerLon, centerLat],
          zoom: 4,
          attributionControl: false,
        });
        map.addControl(new mod.NavigationControl({ visualizePitch: true }), 'top-right');
        map.addControl(new mod.ScaleControl({ unit: 'metric' }), 'bottom-left');
        map.addControl(new mod.AttributionControl({ compact: true }), 'bottom-right');

        map.on('load', () => {
          if (!cancelled) {
            setMapReady(true);
            setStyleEpoch((e) => e + 1);
          }
        });
        map.on('style.load', () => {
          if (!cancelled) setStyleEpoch((e) => e + 1);
        });
        map.on('click', (e) => {
          selectCbRef.current?.(Math.round(e.lngLat.lat * 10000) / 10000, Math.round(e.lngLat.lng * 10000) / 10000);
        });
        map.on('mousemove', (e) => {
          setCursor({ lat: e.lngLat.lat, lon: e.lngLat.lng });
        });
        map.on('error', (e) => {
          const msg = (e as { error?: Error }).error?.message ?? 'Map resource failed to load';
          // Attempt fallback basemap once if the preferred style is unreachable
          if (map && msg && !mapError && (map as unknown as { _fallbackTried?: boolean })._fallbackTried !== true) {
            try {
              const src = map.getStyle()?.sources ?? {};
              if (!src || Object.keys(src).length === 0 || /openfreemap|liberty/i.test(msg)) {
                (map as unknown as { _fallbackTried?: boolean })._fallbackTried = true;
                map.setStyle(FALLBACK_STYLE);
              }
            } catch {
              /* ignore */
            }
          }
          if (msg && /tile|source|style/i.test(msg)) setFailedTiles(true);
        });
        mapRef.current = map;
      } catch (err) {
        if (!cancelled) setMapError((err as Error).message || 'Could not initialise MapLibre');
      }
    })();
    return () => {
      cancelled = true;
      map?.remove();
      mapRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ── 3. Fly to selected location & update marker ────────────────────────────
  const popupHtml = useMemo(() => {
    const rows = [
      ['Temperature', weather.temp !== undefined ? `${weather.temp}°C` : '—'],
      ['Condition', weather.condition || '—'],
      ['Humidity', weather.humidity !== undefined ? `${weather.humidity}%` : '—'],
      ['Wind', weather.windSpeed !== undefined ? `${weather.windSpeed} km/h` : '—'],
      ['Gusts', weather.windGust !== undefined ? `${weather.windGust} km/h` : '—'],
      ['Pressure', weather.pressure !== undefined ? `${weather.pressure} hPa` : '—'],
      ['UV index', weather.uvIndex !== undefined ? String(weather.uvIndex) : '—'],
      ['AQI (US)', weather.aqi !== undefined ? String(weather.aqi) : 'Unavailable'],
    ];
    const safe = (s: string) => s.replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c] ?? c));
    return `<div style="font-family:Manrope,system-ui,sans-serif;min-width:190px">
      <div style="font-weight:700;font-size:12px;margin-bottom:4px">${safe(weather.city || 'Selected location')}</div>
      <div style="font-size:10px;opacity:.7;margin-bottom:6px">${safe(weather.dataSourceLabel ?? '')} · ${safe(status)}</div>
      ${rows.map(([k, v]) => `<div style="display:flex;justify-content:space-between;gap:12px;font-size:11px;padding:1px 0"><span style="opacity:.7">${k}</span><span style="font-weight:600">${safe(v)}</span></div>`).join('')}
      <div style="font-size:9px;opacity:.6;margin-top:6px">Open-Meteo model grid data — not a station observation</div>
    </div>`;
  }, [weather, status]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !ml || !mapReady) return;
    if (typeof weather.latitude !== 'number' || typeof weather.longitude !== 'number') return;
    map.flyTo({ center: [weather.longitude, weather.latitude], zoom: Math.max(map.getZoom(), 5), duration: 800 });
    const el = document.createElement('div');
    el.style.cssText = 'width:18px;height:18px;border-radius:9999px;background:#2E7BFA;border:3px solid #fff;box-shadow:0 0 0 6px rgba(46,123,250,.28);cursor:pointer';
    const marker = new ml.Marker({ element: el })
      .setLngLat([weather.longitude, weather.latitude])
      .setPopup(new ml.Popup({ offset: 14, maxWidth: '260px' }).setHTML(popupHtml))
      .addTo(map);
    return () => {
      marker.remove();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ml, mapReady, weather.latitude, weather.longitude, popupHtml]);

  // ── 4. Radar frame playback ────────────────────────────────────────────────
  const radarFrames = layers?.radar.frames ?? [];
  const currentFrame = radarFrames.length > 0 ? radarFrames[Math.min(frameIndex, radarFrames.length - 1)] : undefined;

  useEffect(() => {
    if (!playing || activeLayer !== 'radar' || radarFrames.length < 2) return;
    const timer = setInterval(() => {
      setFrameIndex((i) => (i + 1) % radarFrames.length);
    }, 700);
    return () => clearInterval(timer);
  }, [playing, activeLayer, radarFrames.length]);

  useEffect(() => {
    // Reset to latest observed frame when metadata refreshes
    if (radarFrames.length === 0) {
      setFrameIndex(0);
      return;
    }
    const latestPastIdx = Math.max(0, radarFrames.filter((f) => f.kind === 'past').length - 1);
    setFrameIndex((i) => (i >= radarFrames.length ? latestPastIdx : i));
  }, [radarFrames.length]);

  // ── 5. Sync active tile layer with MapLibre style ──────────────────────────
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !mapReady || !layers) return;
    const RADAR_ID = 'weathergpt-rainviewer';
    const SAT_ID = 'weathergpt-gibs';
    const removeIfExists = (id: string) => {
      if (map.getLayer(id)) map.removeLayer(id);
      if (map.getSource(id)) map.removeSource(id);
    };
    try {
      removeIfExists(RADAR_ID);
      removeIfExists(SAT_ID);

      if (activeLayer === 'radar' && layers.radar.available && currentFrame) {
        map.addSource(RADAR_ID, {
          type: 'raster',
          tiles: [currentFrame.tileUrlTemplate],
          tileSize: 256,
          attribution: layers.radar.attribution,
        });
        map.addLayer({
          id: RADAR_ID,
          type: 'raster',
          source: RADAR_ID,
          paint: { 'raster-opacity': 0.72, 'raster-fade-duration': 250 },
        });
      } else if (activeLayer === 'satellite') {
        const sat = layers.satellite.find((s) => s.id === satelliteId);
        if (sat) {
          map.addSource(SAT_ID, {
            type: 'raster',
            tiles: [sat.tileUrlTemplate],
            tileSize: 256,
            maxzoom: sat.maxZoom,
            attribution: sat.attribution,
          });
          map.addLayer({
            id: SAT_ID,
            type: 'raster',
            source: SAT_ID,
            paint: { 'raster-opacity': sat.opacity, 'raster-fade-duration': 200 },
          });
        }
      }
    } catch (err) {
      console.warn('Map layer sync skipped:', (err as Error).message);
    }
  }, [mapReady, styleEpoch, layers, activeLayer, satelliteId, currentFrame?.tileUrlTemplate]);

  const applyBasemap = (idx: number) => {
    const map = mapRef.current;
    const basemap = layers?.basemaps[idx];
    if (!map || !basemap) return;
    setBasemapIdx(idx);
    try {
      map.setStyle(basemap.styleUrl);
    } catch {
      setMapError('Could not switch basemap');
    }
  };

  const activeSatellite = layers?.satellite.find((s) => s.id === satelliteId);
  const attributionText =
    activeLayer === 'radar' && layers?.radar.available
      ? layers.radar.attribution
      : activeLayer === 'satellite' && activeSatellite
      ? activeSatellite.attribution
      : '© OpenFreeMap © OpenMapTiles · Data © OpenStreetMap contributors';

  const validTimeLabel =
    activeLayer === 'radar' && currentFrame
      ? new Date(currentFrame.time * 1000).toUTCString()
      : activeLayer === 'satellite' && activeSatellite
      ? activeSatellite.date
      : 'Live basemap';

  const fmtTime = (iso: string) => {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '—' : d.toLocaleString(undefined, { hour: '2-digit', minute: '2-digit', day: '2-digit', month: 'short' });
  };

  return (
    <div className="bg-[#141B2E] border border-[#1F2A44] rounded-2xl overflow-hidden shadow-2xl flex flex-col h-[600px] relative">
      {/* Top Controls Bar */}
      <div className="p-3.5 border-b border-[#1F2A44] bg-[#0B1120]/90 flex flex-wrap items-center justify-between gap-3 z-10">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-lg bg-[#2E7BFA]/15 border border-[#2E7BFA]/30 flex items-center justify-center text-[#2E7BFA]">
            <Layers className="w-4 h-4" />
          </div>
          <div>
            <h2 className="text-sm font-bold text-[#F5F7FA] font-['Manrope'] flex items-center gap-2">
              World Weather Map
              <span className={`text-[10px] px-2 py-0.5 rounded-full border ${STATUS_STYLES[status]}`}>
                {status}
              </span>
            </h2>
            <p className="text-[11px] text-[#8B95A8]">
              MapLibre GL · RainViewer radar · NASA GIBS satellite · click anywhere to inspect
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          <button
            onClick={() => setActiveLayer('radar')}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
              activeLayer === 'radar' ? 'bg-[#2E7BFA] text-white shadow-md' : 'bg-[#0B1120] text-[#8B95A8] hover:text-[#F5F7FA] border border-[#1F2A44]'
            }`}
          >
            <CloudRain className="w-3.5 h-3.5" /> Radar
          </button>
          <button
            onClick={() => setActiveLayer('satellite')}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
              activeLayer === 'satellite' ? 'bg-[#2E7BFA] text-white shadow-md' : 'bg-[#0B1120] text-[#8B95A8] hover:text-[#F5F7FA] border border-[#1F2A44]'
            }`}
          >
            <Satellite className="w-3.5 h-3.5" /> Satellite
          </button>
          <button
            onClick={() => setActiveLayer('none')}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
              activeLayer === 'none' ? 'bg-[#2E7BFA] text-white shadow-md' : 'bg-[#0B1120] text-[#8B95A8] hover:text-[#F5F7FA] border border-[#1F2A44]'
            }`}
          >
            Basemap only
          </button>
          <button
            onClick={() => void loadLayers()}
            title="Refresh layer metadata"
            className="p-1.5 rounded-lg bg-[#0B1120] text-[#8B95A8] hover:text-white border border-[#1F2A44]"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${layersLoading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {/* Contextual sub-bar: satellite selector / radar timeline */}
      <div className="px-3.5 py-2 bg-[#0B1120]/70 border-b border-[#1F2A44] flex flex-wrap items-center gap-3 text-[11px] text-[#8B95A8] z-10">
        {activeLayer === 'radar' && (
          <>
            {layers?.radar.available && radarFrames.length > 0 ? (
              <>
                <button
                  onClick={() => setPlaying((p) => !p)}
                  className="flex items-center gap-1 px-2 py-1 rounded bg-[#2E7BFA]/20 text-[#afc6ff] border border-[#2E7BFA]/40"
                >
                  {playing ? <Pause className="w-3 h-3" /> : <Play className="w-3 h-3" />}
                  {playing ? 'Pause' : 'Play'}
                </button>
                <input
                  type="range"
                  min={0}
                  max={Math.max(0, radarFrames.length - 1)}
                  value={Math.min(frameIndex, Math.max(0, radarFrames.length - 1))}
                  onChange={(e) => {
                    setPlaying(false);
                    setFrameIndex(Number(e.target.value));
                  }}
                  className="accent-[#2E7BFA] w-40"
                  aria-label="Radar frame"
                />
                <span>
                  Frame {Math.min(frameIndex, radarFrames.length - 1) + 1}/{radarFrames.length}
                  {currentFrame?.kind === 'nowcast' ? ' · forecast (nowcast)' : ' · observed'} ·{' '}
                  <strong className="text-[#F5F7FA]">{fmtTime(currentFrame?.isoTime ?? '')}</strong>
                </span>
                {currentFrame?.kind === 'nowcast' && (
                  <span className="px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30">Nowcast</span>
                )}
              </>
            ) : (
              <span className="text-amber-300 flex items-center gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5" />
                {layersLoading
                  ? 'Loading RainViewer metadata…'
                  : layers?.radar.message ?? 'Radar metadata unavailable — no radar tiles shown.'}
              </span>
            )}
          </>
        )}
        {activeLayer === 'satellite' && (
          <>
            <select
              value={satelliteId}
              onChange={(e) => setSatelliteId(e.target.value)}
              className="bg-[#0B1120] border border-[#1F2A44] rounded px-2 py-1 text-[#F5F7FA]"
            >
              {(layers?.satellite ?? []).map((s) => (
                <option key={s.id} value={s.id}>{s.label}</option>
              ))}
            </select>
            {activeSatellite && (
              <span>
                {activeSatellite.description} · Date <strong className="text-[#F5F7FA]">{activeSatellite.date}</strong>
              </span>
            )}
          </>
        )}
        {layers && layers.basemaps.length > 0 && (
          <label className="ml-auto flex items-center gap-1.5">
            <span>Basemap</span>
            <select
              value={basemapIdx}
              onChange={(e) => applyBasemap(Number(e.target.value))}
              className="bg-[#0B1120] border border-[#1F2A44] rounded px-2 py-1 text-[#F5F7FA]"
            >
              {layers.basemaps.map((b, i) => (
                <option key={b.id} value={i}>{b.label}</option>
              ))}
            </select>
          </label>
        )}
      </div>

      {/* Map viewport */}
      <div className="flex-1 relative bg-[#070b14] min-h-[300px]">
        <div ref={containerRef} className="absolute inset-0" />

        {!mapReady && !mapError && (
          <div className="absolute inset-0 flex items-center justify-center text-xs text-[#8B95A8] bg-[#070b14]">
            <Radio className="w-4 h-4 mr-2 animate-pulse" /> Loading MapLibre GL…
          </div>
        )}
        {mapError && (
          <div className="absolute inset-0 flex items-center justify-center p-6 text-center text-xs text-rose-300 bg-[#070b14]">
            <div>
              <AlertTriangle className="w-6 h-6 mx-auto mb-2" />
              Map failed to initialise: {mapError}
            </div>
          </div>
        )}

        {/* Current location badge */}
        <div className="absolute top-3 left-3 z-10 bg-[#0B1120]/90 border border-[#1F2A44] rounded-xl p-3 shadow-xl backdrop-blur-md max-w-[260px] pointer-events-none">
          <div className="flex items-center gap-2 mb-1">
            <MapPin className="w-4 h-4 text-[#2E7BFA]" />
            <span className="text-xs font-bold text-[#F5F7FA] font-['Manrope'] truncate">
              {[weather.city, weather.state, weather.country].filter(Boolean).join(', ') || 'Selected location'}
            </span>
          </div>
          <div className="flex items-center justify-between text-[11px] text-[#8B95A8] border-t border-[#1F2A44]/60 pt-1.5 mt-1.5 gap-3">
            <span>Temp: <strong className="text-white">{weather.temp !== undefined ? `${weather.temp}°C` : '—'}</strong></span>
            <span>Humidity: <strong className="text-white">{weather.humidity !== undefined ? `${weather.humidity}%` : '—'}</strong></span>
            <span>Wind: <strong className="text-white">{weather.windSpeed !== undefined ? `${weather.windSpeed} km/h` : '—'}</strong></span>
          </div>
          <div className="text-[10px] text-[#8B95A8] mt-1.5 truncate">
            Source: {weather.dataSourceLabel ?? '—'}
            {weather.dataRetrievedAt ? ` · ${fmtTime(weather.dataRetrievedAt)}` : ''}
          </div>
        </div>

        {/* Alerts summary chip (no fabricated geometry) */}
        {alerts.length > 0 && (
          <div className="absolute top-3 right-14 z-10 bg-[#0B1120]/90 border border-rose-500/40 rounded-lg px-2.5 py-1.5 text-[11px] text-rose-200 shadow-lg flex items-center gap-1.5">
            <AlertTriangle className="w-3.5 h-3.5" /> {alerts.length} alert{alerts.length > 1 ? 's' : ''} in feed
          </div>
        )}

        {/* Layer attribution + valid time */}
        <div className="absolute bottom-3 left-3 z-10 bg-[#0B1120]/90 border border-[#1F2A44] rounded-lg px-3 py-2 text-[10px] text-[#8B95A8] shadow-lg backdrop-blur-md max-w-[70%]">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="font-semibold text-[#F5F7FA]">
              {activeLayer === 'radar' ? 'Radar' : activeLayer === 'satellite' ? 'Satellite' : 'Basemap'}
            </span>
            <span>Valid / imaged: <strong className="text-[#F5F7FA]">{validTimeLabel}</strong></span>
            <span>{attributionText}</span>
          </div>
          {cursor && (
            <div className="mt-1 font-mono">
              Cursor: {fmtCoord(cursor.lat)}, {fmtCoord(cursor.lon)} · click to inspect weather
            </div>
          )}
          {(layersError || failedTiles) && (
            <div className="mt-1 text-amber-300 flex items-center gap-1">
              <AlertTriangle className="w-3 h-3" />
              {layersError ? `Layer metadata error: ${layersError}` : 'Some map tiles failed to load — check network access.'}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
