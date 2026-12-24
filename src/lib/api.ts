/**
 * WeatherGPT — typed API client (frontend).
 *
 * Talks to the v1 backend API and maps responses into the UI's view models.
 * The `mode` field (LIVE vs DEMO) from the server drives honest labeling.
 */
import type { AssistantStructuredData, LocationWeather, AlertItem, AQIData, DataStatus } from '../types';

export type DataMode = 'live' | 'demo';

export interface ApiMeta {
  mode: DataMode;
  sources: string[];
  retrievedAt?: string;
  model?: string;
  demoModeConfigured?: string;
}

// ─── server payloads (subset used by the UI) ─────────────────────────────────

export interface ServerLocation {
  name: string;
  district?: string;
  state?: string;
  country?: string;
  countryCode?: string;
  postalCode?: string;
  timezone?: string;
  latitude: number;
  longitude: number;
  fullLabel: string;
  source: string;
  isDemo: boolean;
}

export interface ServerObservation {
  temperatureC?: number;
  feelsLikeC?: number;
  dewPointC?: number;
  humidityPercent?: number;
  pressureHpa?: number;
  windSpeedKmh?: number;
  windGustKmh?: number;
  windDirectionDeg?: number;
  precipitationMm?: number;
  precipitationProbability?: number;
  visibilityKm?: number;
  cloudCoverPercent?: number;
  uvIndex?: number;
  weatherText?: string;
  observationType?: 'model_grid' | 'station' | 'fixture';
  provenance: { sourceLabel: string; sourceUrl?: string; retrievedAt: string; validUntil?: string; isDemo: boolean };
}

export interface ServerDailyPoint {
  date: string;
  tempMaxC?: number;
  tempMinC?: number;
  precipitationProbabilityMax?: number;
}

export interface ServerForecast {
  daily: ServerDailyPoint[];
  provenance: { sourceLabel: string; retrievedAt: string; validUntil?: string; isDemo: boolean };
}

export interface ServerAqi {
  usAqi?: number;
  pm25?: number;
  pm10?: number;
  no2?: number;
  o3?: number;
  co?: number;
  so2?: number;
  aqiStandard?: string;
  provenance: { sourceLabel: string; retrievedAt: string; isDemo: boolean };
}

export interface ServerAlert {
  id: string;
  severity: 'red' | 'orange' | 'yellow' | 'green';
  title: string;
  description: string;
  instructions?: string[];
  affectedAreas: string[];
  issuedAt: string;
  expiresAt: string;
  source: string;
  provenance: { isDemo: boolean };
}

export interface ServerRisk {
  riskScore: number;
  riskLevel: string;
  reasonCodes: string[];
  calibratedProbability?: number;
  officialAlertSeverity?: string;
  isDemo: boolean;
}

export interface WeatherDataPayload {
  mode: DataMode;
  location: ServerLocation;
  current?: ServerObservation;
  forecast?: ServerForecast;
  aqi?: ServerAqi;
  alerts: ServerAlert[];
  risk?: ServerRisk;
  dataStatus?: DataStatus;
  componentStatus?: { current: DataStatus; forecast: DataStatus; aqi: DataStatus };
  sources: { label: string; retrievedAt?: string; validUntil?: string; isDemo: boolean }[];
}

export interface MapLayersPayload {
  dataStatus: DataStatus;
  basemaps: Array<{ id: string; label: string; styleUrl: string; attribution: string }>;
  radar: {
    id: string;
    label: string;
    available: boolean;
    dataStatus: DataStatus;
    attribution: string;
    frames: Array<{ time: number; isoTime: string; path: string; tileUrlTemplate: string; kind: 'past' | 'nowcast' }>;
    latestFrameTime?: string;
    message: string;
  };
  satellite: Array<{
    id: string;
    label: string;
    available: boolean;
    attribution: string;
    tileUrlTemplate: string;
    date: string;
    maxZoom: number;
    opacity: number;
    description: string;
  }>;
  generatedAt: string;
}

export interface ChatDataPayload {
  conversationId?: string;
  messageId?: string;
  query: string;
  understanding: { intent: string; language: string };
  /** Absent when the question named no resolvable place (early honest reply). */
  location?: ServerLocation;
  current?: ServerObservation;
  alerts?: ServerAlert[];
  risk?: ServerRisk;
  dataStatus?: DataStatus;
  timeRange?: { label: string; startISO?: string; endISO?: string };
  chat: {
    answer: string;
    language: string;
    severity: string;
    recommendation: string;
    disclaimer?: string;
    followUpSuggestions: string[];
    statistics: {
      rainChance?: number; tempMax?: number; tempMin?: number; wind?: number;
      humidity?: number; cloudCover?: number; pressure?: number; uvIndex?: number;
    };
  };
  evidence?: unknown[];
  sources?: { label: string; retrievedAt?: string; validUntil?: string; isDemo: boolean }[];
  mode: DataMode;
  llmUsed: boolean;
}

async function get<T>(url: string): Promise<T> {
  const res = await fetch(url, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`GET ${url} → ${res.status}`);
  const json = (await res.json()) as { data?: T; meta?: ApiMeta } & T;
  return (json?.data ?? json) as T;
}

async function post<T>(url: string, body: unknown): Promise<{ data: T; meta?: ApiMeta }> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    let message = `${res.status}`;
    try {
      const err = (await res.json()) as { error?: { message?: string } };
      if (err.error?.message) message = err.error.message;
    } catch { /* fall back to status */ }
    throw new Error(`POST ${url} → ${message}`);
  }
  return (await res.json()) as { data: T; meta?: ApiMeta };
}

// ─── client ──────────────────────────────────────────────────────────────────

export const api = {
  meta(): Promise<ApiMeta> {
    return get(`/api/v1/meta`);
  },

  weather(location: string): Promise<WeatherDataPayload> {
    return get(`/api/v1/weather?location=${encodeURIComponent(location)}`);
  },

  weatherByCoordinates(lat: number, lon: number): Promise<WeatherDataPayload> {
    return get(`/api/v1/weather/by-coordinates?lat=${encodeURIComponent(String(lat))}&lon=${encodeURIComponent(String(lon))}`);
  },

  searchLocations(q: string): Promise<ServerLocation[]> {
    return get(`/api/v1/locations/search?q=${encodeURIComponent(q)}`);
  },

  reverseGeocode(lat: number, lon: number): Promise<ServerLocation> {
    return get(`/api/v1/locations/reverse-geocode?lat=${encodeURIComponent(String(lat))}&lon=${encodeURIComponent(String(lon))}`);
  },

  chat(query: string, location: string, language = 'en'): Promise<{ data: ChatDataPayload; meta?: ApiMeta }> {
    return post(`/api/v1/chat`, { query, location, language });
  },

  alerts(location?: string): Promise<{ alerts: ServerAlert[]; mode: DataMode; officialWarningsConfigured: boolean }> {
    const q = location ? `?location=${encodeURIComponent(location)}` : '';
    return get(`/api/v1/alerts${q}`);
  },

  mapLayers(): Promise<MapLayersPayload> {
    return get(`/api/v1/map/layers`);
  },

  travelRoute(from: string, to: string): Promise<{
    from: ServerLocation;
    to: ServerLocation;
    route: { distanceMeters: number; durationSeconds: number; geometry: { type: string; coordinates: [number, number][] }; provenance: { sourceLabel: string; retrievedAt: string } } | null;
    advisories: Array<{ code: string; severity: string; where: string; message: string }>;
    dataStatus: DataStatus;
  }> {
    return get(`/api/v1/travel/route?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
  },
};

// ─── mappers ─────────────────────────────────────────────────────────────────

export function mapWeatherToLocationWeather(data: WeatherDataPayload): LocationWeather {
  const cur = data.current;
  const daily = data.forecast?.daily?.[0];
  const aqi = data.aqi;
  const source = data.sources.find((s) => !s.isDemo) ?? data.sources[0];
  const sourceLabel = source?.label ?? '—';
  let aqiLabel: LocationWeather['aqiLabel'] = 'Unavailable';
  if (aqi?.usAqi !== undefined) {
    aqiLabel = 'Good';
    if (aqi.usAqi >= 301) aqiLabel = 'Hazardous';
    else if (aqi.usAqi >= 201) aqiLabel = 'Very Unhealthy';
    else if (aqi.usAqi >= 151) aqiLabel = 'Unhealthy';
    else if (aqi.usAqi >= 101) aqiLabel = 'USG';
    else if (aqi.usAqi >= 51) aqiLabel = 'Moderate';
  }

  // Missing values stay `undefined` (rendered as "—"), never zero-filled.
  return {
    city: data.location.name,
    state: data.location.state ?? '',
    country: data.location.country,
    temp: cur?.temperatureC !== undefined ? Math.round(cur.temperatureC) : undefined,
    feelsLike: cur?.feelsLikeC !== undefined ? Math.round(cur.feelsLikeC) : undefined,
    condition: cur?.weatherText ?? 'Unavailable',
    high: daily?.tempMaxC !== undefined ? Math.round(daily.tempMaxC) : undefined,
    low: daily?.tempMinC !== undefined ? Math.round(daily.tempMinC) : undefined,
    humidity: cur?.humidityPercent !== undefined ? Math.round(cur.humidityPercent) : undefined,
    windSpeed: cur?.windSpeedKmh !== undefined ? Math.round(cur.windSpeedKmh) : undefined,
    windGust: cur?.windGustKmh !== undefined ? Math.round(cur.windGustKmh) : undefined,
    pressure: cur?.pressureHpa !== undefined ? Math.round(cur.pressureHpa) : undefined,
    visibility: cur?.visibilityKm,
    uvIndex: cur?.uvIndex,
    precipitationMm: cur?.precipitationMm,
    aqi: aqi?.usAqi,
    aqiLabel,
    latitude: data.location.latitude,
    longitude: data.location.longitude,
    timezone: data.location.timezone,
    dataStatus: data.dataStatus ?? (data.mode === 'demo' ? 'DEMO' : cur ? 'LIVE' : 'UNAVAILABLE'),
    dataRetrievedAt: cur?.provenance.retrievedAt,
    dataValidUntil: cur?.provenance.validUntil,
    dataMode: data.mode,
    dataSourceLabel: sourceLabel,
    isDemo: cur?.provenance.isDemo ?? data.mode === 'demo',
  };
}

export function mapChatToStructured(data: ChatDataPayload): AssistantStructuredData {
  // Defensive: an honest "could not identify that place" reply has no
  // location/alerts/sources. Never throw here — the API answered.
  const sources = Array.isArray(data.sources) ? data.sources : [];
  const alerts = Array.isArray(data.alerts) ? data.alerts : [];
  const src = sources[0];
  const mode = data.mode;
  const current = data.current;
  const stats = data.chat?.statistics ?? {};
  const relevantAlert = alerts.find((a) => a.severity === 'red' || a.severity === 'orange');
  return {
    summaryText: data.chat?.answer ?? 'No answer was returned by the assistant.',
    stats: {
      rainChance: stats.rainChance,
      tempMax: stats.tempMax,
      tempMin: stats.tempMin,
      wind: stats.wind,
      humidity: stats.humidity,
      cloudCover: stats.cloudCover,
      pressure: stats.pressure,
      uvIndex: stats.uvIndex,
    },
    recommendation: data.chat?.recommendation ?? '',
    source: {
      name: src?.label ?? (data.location ? 'Source not reported' : 'No data source (location unresolved)'),
      updatedAt: src?.retrievedAt ? new Date(src.retrievedAt).toISOString() : '',
    },
    location: data.location?.fullLabel ?? 'Location not identified',
    followUpSuggestions: data.chat?.followUpSuggestions ?? [],
    mode,
    dataStatus: data.dataStatus,
    dataSourceLabel: src?.label,
    disclaimer: data.chat?.disclaimer,
    evidenceCount: data.evidence?.length ?? 0,
    llmUsed: data.llmUsed,
    mapData: mode === 'demo' || !data.location || !current
      ? undefined
      : {
          title: 'Precipitation Outlook',
          timeBadge: new Date(current.provenance.retrievedAt ?? Date.now()).toISOString(),
          location: data.location.fullLabel,
          precipitationType: (stats.rainChance ?? 0) >= 60 ? 'rain' : 'clouds',
        },
  };
}

const SEV_RANK: Record<string, AlertItem['severity']> = {
  red: 'critical',
  orange: 'warning',
  yellow: 'warning',
  green: 'advisory',
};

export function mapAlertsToItems(alerts: ServerAlert[]): AlertItem[] {
  return alerts.map((a) => ({
    id: a.id,
    severity: SEV_RANK[a.severity] ?? 'advisory',
    title: a.title,
    location: a.affectedAreas?.[0] ?? '',
    message: a.description,
    fullDetails: a.description,
    instructions: a.instructions,
    source: a.source,
    timestampRelative: timeAgo(a.issuedAt),
    issuedAt: a.issuedAt,
    expiresAt: a.expiresAt,
    affectedDistricts: a.affectedAreas,
  }));
}

export function mapAqi(aqi?: ServerAqi, locationName?: string): AQIData | null {
  if (!aqi) return null;
  const value = aqi.usAqi;
  let label: AQIData['label'] = 'Unavailable';
  if (value !== undefined) {
    label = 'Good';
    if (value >= 301) label = 'Hazardous';
    else if (value >= 201) label = 'Very Unhealthy';
    else if (value >= 151) label = 'Unhealthy';
    else if (value >= 101) label = 'USG';
    else if (value >= 51) label = 'Moderate';
  }
  return {
    value,
    label,
    location: locationName || '—',
    updatedAt: aqi.provenance.retrievedAt,
    pm25: aqi.pm25,
    pm10: aqi.pm10,
    no2: aqi.no2,
    o3: aqi.o3,
    co: aqi.co,
    so2: aqi.so2,
    advice:
      value === undefined
        ? 'Air quality data is currently unavailable. No estimate is shown.'
        : value <= 100
        ? 'Air quality is acceptable.'
        : 'Sensitive groups should limit outdoor exertion.',
  };
}

export function timeAgo(iso?: string): string {
  if (!iso) return '—';
  const ms = Date.now() - Date.parse(iso);
  const mins = Math.max(0, Math.round(ms / 60_000));
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs} hr ago`;
  return `${Math.round(hrs / 24)} days ago`;
}