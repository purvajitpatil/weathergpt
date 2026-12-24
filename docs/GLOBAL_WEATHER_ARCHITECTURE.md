# WeatherGPT 3.0 — Global Weather Architecture

```mermaid
flowchart TB
    Client["React 19 PWA<br/>LocationBar (Geolocation consent) · MapLibre GL JS map"] -->|"REST /api/v1 + WS + SSE"| Gateway["Express 4 API Gateway<br/>security headers · CORS · rate limit · requestId"]

    subgraph LocationEngine["Global Location Intelligence"]
        Geo["Browser Geolocation API<br/>(explicit user click only)"]
        Search["Open-Meteo Geocoding<br/>(multi-result disambiguation, lang)"]
        RevGeo["Nominatim reverse + tz-lookup<br/>+ known-city fallback"]
    end

    subgraph WeatherEngine["Global Weather & Map Data"]
        OM["Open-Meteo Forecast / AQI / Archive<br/>models: best_match · ecmwf_ifs025 · gfs_seamless · icon_seamless"]
        Other["Open-Meteo Marine · Flood (GloFAS) · Elevation"]
        NASA["NASA POWER (history) · NASA GIBS (satellite tiles)"]
        RV["RainViewer weather-maps.json<br/>(radar observed + nowcast frames)"]
        OSRM["OSRM public demo<br/>(real driving routes)"]
        OpenAQ["OpenAQ v3 adapter<br/>(ground stations, not yet merged)"]
    end

    subgraph Intelligence["Orchestration & AI"]
        Engine["WeatherGPTEngine.gatherData<br/>routed fetch · cache · dataStatus"]
        Risk["Rule risk engine + optional ML service"]
        Evidence["Evidence chain + Safety validator"]
        LLM["Optional Gemini gateway<br/>(strictly evidence-grounded)"]
    end

    Client --> Gateway
    Gateway --> LocationEngine
    Gateway --> Engine
    Engine --> OM
    Engine --> Other
    Engine --> NASA
    Gateway --> RV
    Gateway --> OSRM
    Engine --> Risk
    Risk --> Evidence
    Evidence --> LLM
```

## Request flow (weather dashboard)

1. Client resolves coordinates (browser geolocation or manual/global search) and calls `GET /api/v1/weather/by-coordinates?lat=&lon=` or `GET /api/v1/weather?location=`.
2. Backend resolves/reverse-geocodes the location (cached 24h), then `engine.gatherData()` fetches:
   - current observation (Open-Meteo, `timezone=auto`)
   - 3-day hourly/daily forecast
   - air quality (Open-Meteo CAMS)
   - flood + elevation (live mode, supplementary)
   - active alerts for the location
3. `services/dataStatus.ts` derives `componentStatus { current, forecast, aqi }` and an overall `dataStatus`:
   - `LIVE` — fresh provider data, all core fields present
   - `STALE` — `validUntil` passed
   - `PARTIAL` — data present but a core field missing (missing fields stay `null`/`undefined`)
   - `UNAVAILABLE` — no data obtained
   - `DEMO` — deterministic fixture data (never presented as real)
4. Risk engine combines weather + alerts + optional ML probability; if ML is not reachable, `modelVersion` accurately reports rule-based scoring.
5. Response includes provenance blocks per source plus `dataStatus`/`componentStatus`.

## Map data flow (`GET /api/v1/map/layers` + `LiveWeatherMap`)

- Server fetches RainViewer `public/weather-maps.json` (cached 120s) and builds tile templates for every observed/nowcast frame.
- Server returns NASA GIBS WMTS templates verified against GIBS capabilities: `.jpeg` tiles with `default` time dimension (`.../default/default/GoogleMapsCompatible_Level9/{z}/{y}/{x}.jpeg`) for MODIS Terra True Colour, VIIRS SNPP True Colour, MODIS 7-2-1.
- If RainViewer is unreachable, `radar.available=false`, `dataStatus=UNAVAILABLE`; the UI shows a message and renders only the basemap (no fake radar).
- Client lazy-loads MapLibre GL JS, adds only the selected real layer as a raster source, shows attribution and valid/imaged time, and supports frame scrubbing/playback for radar.

## Travel flow (`GET /api/v1/travel/route`)

1. Resolve `from`/`to` via `LocationService`.
2. DEMO mode → `503 route_unavailable_in_demo` with `dataStatus: UNAVAILABLE` (no fabricated route).
3. Live mode → OSRM route (GeoJSON geometry, distance, duration) in parallel with weather/alerts for both endpoints.
4. Deterministic advisories are generated only from present observation fields (gusts, visibility, heat, UV, precipitation, destination rain probability).
5. OSRM failure → `503 route_unavailable` with `dataStatus: UNAVAILABLE`.

## Core invariants

1. **Never assume location silently** — first visit asks permission; manual search is always available.
2. **Never fabricate missing values** — missing stays `null`/`undefined`; UI renders "—"; AQI missing shows "Unavailable".
3. **Never label model output as observation** — Open-Meteo is tagged `observationType: "model_grid"`; GIBS/RainViewer attribution shown.
4. **Never substitute DEMO silently** — responses carry `mode` + `dataStatus`; MAP/route endpoints refuse to fabricate in demo mode.
5. **Never equate hazards/ML with official warnings** — official warning source status is tracked separately (`warningsInfo`).

## Known limitations

- Open-Meteo hosted API is CC-BY 4.0 for non-commercial use; commercial deployment needs an API key/plan.
- Nominatim public endpoint: ≤1 request/second, cached server-side 24h; production should use a self-hosted instance or commercial geocoder.
- OSRM public demo server is best-effort without SLA; production should self-host OSRM.
- RainViewer public metadata API availability/coverage can vary; the UI handles unavailability explicitly.
