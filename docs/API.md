# WeatherGPT API Reference (v1)

Base URL: `/api/v1`

## Error Format

```json
{
  "error": {
    "code": "location_unresolved",
    "message": "Could not resolve the requested location.",
    "requestId": "req-abc123"
  }
}
```

## Endpoints

### GET /health

Liveness probe.

**Response:** `{ "status": "ok", "timestamp": "..." }`

### GET /ready

Readiness with dependency status.

**Response:**
```json
{
  "ok": true,
  "mode": "live",
  "weatherProvider": "open-meteo",
  "cache": { "ok": true, "backend": "redis" },
  "llmAvailable": true,
  "warningsConfigured": false
}
```

### GET /meta

System metadata for UI labeling.

### GET /weather?location=Pune

Dashboard bundle: current, forecast, AQI, alerts, risk.

### GET /weather/current?location=Pune

Current conditions and AQI only.

### GET /weather/forecast?location=Pune

Multi-day forecast.

### GET /weather/hourly?location=Pune

Hourly forecast points.

### POST /chat

**Body:**
```json
{
  "query": "Will it rain tomorrow evening in Pune?",
  "location": "Pune",
  "language": "mr"
}
```

**Response includes:** `understanding`, `location`, weather data, `evidence`, `chat` answer, `sources`, `llmUsed`, `mode`, `dataStatus`, `componentStatus`, `validationIssues`, `timeRange`.

- A place named in `query` takes precedence over the `location` hint (e.g. `"Will it rain tomorrow in Mumbai?"` with `location: "Pune"` answers for Mumbai).
- Greetings (`"hii"`, `"hello"`) are answered deterministically without weather data or LLM calls.
- Unresolved places return HTTP 200 with `dataStatus: "UNAVAILABLE"`, `location`/`current`/`forecast`/`aqi`/`risk` omitted, `alerts: []`, `sources: []`, `evidence: []`, `llmUsed: false`, and an explanatory `chat.answer` — never an HTTP 500 or fabricated data.
- `llmUsed` is `true` only when LLM-generated text actually passed the safety validator. If the LLM is unconfigured, fails upstream, or is rejected, the grounded deterministic fallback is returned with `llmUsed: false` (failure reason recorded in `validationIssues`).
- `risk.modelVersion` is the ML model version (`xgb-rain-real-20260901`) only when the ML inference service at `ML_INFERENCE_URL` responded; otherwise it is omitted and scoring is deterministic rules only.

### GET /alerts?location=Pune

Active alerts filtered by location. Respects `expiresAt`.

### GET /risk?location=Pune

Risk assessment with contributing factors.

### POST /agriculture/advisory

**Body:**
```json
{
  "crop": "soybean",
  "stage": "flowering",
  "location": "Pune",
  "irrigationAvailable": false
}
```

### GET /weather/by-coordinates?lat=18.52&lon=73.85

Global dashboard bundle for arbitrary coordinates: reverse-geocodes, fetches current/forecast/AQI/alerts/risk. Response `data` includes `dataStatus` and `componentStatus: { current, forecast, aqi }` with values `LIVE | STALE | PARTIAL | UNAVAILABLE | DEMO`.

### GET /weather/compare?location=London&models=ecmwf_ifs025,gfs_seamless,icon_seamless

Multi-model forecast comparison (live mode only, max 4 models). Returns per-model 3-day daily summaries, inter-model `agreement` (temperature/precipitation spread), and `dataStatus` (`LIVE`, `PARTIAL`, `UNAVAILABLE`). Returns `503 compare_unavailable_in_demo` in demo mode — never fabricated.

### GET /locations/search?q=pune&lang=mr

Returns up to 8 deduplicated location candidates (`name`, `state`, `district`, `country`, `countryCode`, `timezone`, coordinates). `lang` selects geocoder language. If Open-Meteo returns no matches, falls back to OSM Nominatim forward search (serialized ≤1 req/s, identifying User-Agent); administrative suffixes are progressively simplified (e.g. `"Pen Taluka, Maharashtra"` → `"Pen, Maharashtra"` → `"Pen"`).

### GET /locations/reverse-geocode?lat=51.5074&lon=-0.1278&lang=en

Worldwide reverse geocoding via Nominatim + IANA timezone (cached 24h).

### GET /map/layers

Real map layer metadata:
- `basemaps[]` — OpenFreeMap Liberty + MapLibre demo fallback style URLs with attribution
- `radar` — RainViewer frames (`tileUrlTemplate`, `time`, `kind: past|nowcast`), `available`, `dataStatus`, `latestFrameTime`; when unreachable `available=false`, `dataStatus=UNAVAILABLE`, frames empty
- `satellite[]` — NASA GIBS WMTS templates (`.jpeg`, `default` time) for MODIS Terra True Colour, VIIRS SNPP True Colour, MODIS 7-2-1

### GET /travel/route?from=Pune&to=Mumbai

Live mode only. OSRM driving route (`distanceMeters`, `durationSeconds`, GeoJSON geometry), origin/destination weather + alerts, and deterministic advisories derived from available observations. DEMO mode or OSRM failure returns `503` with `dataStatus: UNAVAILABLE` (no fabricated route).

### GET /risk/analyze?location=Pune

Multi-hazard risk analysis (heavy rain, outdoor, wind, agriculture, travel) with `dataStatus`/`componentStatus`.

### POST /assistant/feedback · POST /auth/session · GET /assistant/conversations · GET /admin/overview

Feedback capture, session token issuance, conversation history, and admin-protected overview (requires admin token or `ADMIN_API_KEY`).

### Response data states

All weather-bearing endpoints expose explicit states: `LIVE` (fresh live data), `STALE` (validity window passed), `PARTIAL` (some requested fields missing — missing values are `null`/`undefined`, never zero-filled), `UNAVAILABLE` (no data; no estimate fabricated), `DEMO` (deterministic fixture data, clearly labeled).

### GET /sources

Data source transparency registry.

### GET /metrics

Basic system metrics (uptime, mode, cache, database status).

### POST /voice/transcribe

Returns 501 — server-side ASR not implemented. Use browser Web Speech API.

## Rate Limiting

- Default: 60 requests/minute per IP (configurable via `RATE_LIMIT_MAX_REQUESTS`)
- Headers: `X-RateLimit-Limit`, `X-RateLimit-Remaining`
- 429 on exceed

## Authentication

Public weather/chat endpoints are anonymous but rate-limited. Admin endpoints (`/api/v1/admin/*`) require an admin Bearer token (issued with `ADMIN_API_KEY` or role-based session token); session tokens are HMAC-SHA256 signed (`SESSION_SECRET`).
