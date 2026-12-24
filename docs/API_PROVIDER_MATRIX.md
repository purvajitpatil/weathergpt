# WeatherGPT 3.0 — API Provider Matrix

**Verified:** 2026-12-24. "Verified" = live HTTP probe returned 200 from this environment; it does not guarantee production SLAs.

| Provider | Purpose | Auth / Key | License / Attribution | Status in repo | Live probe |
|---|---|---|---|---|---|
| **Open-Meteo Forecast** | Global current, hourly, daily forecast; model selection | None for non-commercial; API key for commercial | CC-BY 4.0 — attribution in provenance | Active `providers/openMeteo.ts`; model param forwarded | 200 (best_match; `ecmwf_ifs025`, `gfs_seamless`, `icon_seamless` each 200) |
| **Open-Meteo Geocoding** | Worldwide forward geocoding | None | CC-BY 4.0 / GeoNames-derived | Active `providers/geocoding.ts`; `language`, `count` supported | 200 |
| **Open-Meteo Air Quality** | Global CAMS AQI + pollutants | None | CC-BY 4.0 | Active `openMeteo.ts` (`getAirQuality`) | 200 |
| **Open-Meteo Archive** | Historical reanalysis (ERA5) | None | CC-BY 4.0 | Active `openMeteoHistorical.ts` → `/weather/history` | Not re-probed this pass |
| **Open-Meteo Marine** | Waves, swell, wave period | None | CC-BY 4.0 | Implemented `openMeteoMarine.ts` (not yet routed in API) | 200 |
| **Open-Meteo Flood (GloFAS)** | River discharge forecast | None | CC-BY 4.0 | Active `floodApi.ts` used by engine in live mode | Not re-probed this pass |
| **Open-Meteo Elevation** | Terrain elevation | None | CC-BY 4.0 | Active `elevationApi.ts` used for risk modifier | Not re-probed this pass |
| **OSM Nominatim** | Global reverse geocoding + forward-search fallback for villages/talukas not indexed by Open-Meteo | None; requires identifying `User-Agent`, ≤1 req/s (serialized in `geocoding.ts`) | ODbL © OpenStreetMap contributors | Active `geocoding.ts` (`reverse`, `nominatimSearch`), cached 24h in `locationService.ts` | 200 |
| **ML Inference (`ml/serve.py`)** | Optional XGBoost rain-risk probability | Local service, no auth; set `ML_INFERENCE_URL` | Model artifact in repo; metadata: trained on Open-Meteo Archive (Indian cities) | Node calls `/risk/predict` (`fetchMlPrediction`); falls back to rules if unreachable | Local 200 when started on :8001 (not auto-started by `npm run dev`) |
| **OpenStreetMap / OpenFreeMap** | Basemap rendering | None (OpenFreeMap; OSM tile policy applies to OSM tiles) | ODbL / OpenFreeMap attribution | Basemap in `/map/layers` + `LiveWeatherMap.tsx` | OpenFreeMap style 200 |
| **MapLibre Demo Tiles** | Fallback basemap | None | MapLibre | Fallback style URL in `LiveWeatherMap.tsx` / `/map/layers` | Style URL configured (not re-probed) |
| **RainViewer** | Radar precipitation frames (observed + nowcast) | None (public metadata API; rate-limited) | RainViewer attribution required | Active `services/mapLayers.ts` → `/map/layers`; cached 120s | 200 (`weather-maps.json`) |
| **NASA GIBS** | Satellite WMTS imagery | None | NASA EOSDIS GIBS attribution | Active `services/mapLayers.ts` + `LiveWeatherMap.tsx` | Capabilities 200; `.jpeg` + `default` time tiles 200 for 3 layers at probe zoom; `.jpg` / future date returned 404 (fixed) |
| **NASA POWER** | Historical agro-climatology | None | Public domain (NASA) | Active `nasaPower.ts` | Not re-probed this pass |
| **OpenAQ v3** | Ground air-quality measurements | Optional `OPENAQ_API_KEY` | Attribution / third-party terms | Implemented `openAq.ts`; not yet merged into `/weather/air-quality` | Not re-probed this pass |
| **GDACS** | Global disaster alerts (cyclone, flood, earthquake) | None | UN/EC JRC GDACS attribution | API verified reachable; ingestion endpoint NOT yet implemented | 200 (event list JSON) |
| **NDMA SACHET** | India CAP official warnings | Behind `NDMA_SACHET_ENABLED` | Government of India | Active `ndmaSachet.ts` (India only) | Not re-probed this pass |
| **OSRM demo server** | Real driving routes | None (best-effort public server) | ODbL data © OpenStreetMap contributors; OSRM BSD | Active `providers/osrm.ts` → `/travel/route` | 200 (Pune → Mumbai) |
| **Open-Meteo (self-host)** | Optional self-hosted forecast stack | Self-hosted | AGPL-3.0 (software) | Not configured in repo | N/A |
| **Google Gemini (`@google/genai`)** | Optional LLM explanation layer | `GEMINI_API_KEY` | Google API terms | Active `gateway/llmGateway.ts` when key set | Not probed (no key assumed) |

## Environment variables relevant to providers
- `WEATHERGPT_DEMO_MODE` (`on` / `off` / `auto`) — controls demo fallback behavior.
- `OPENAQ_API_KEY` — enables authenticated OpenAQ v3 requests.
- `NDMA_SACHET_ENABLED` — enables NDMA SACHET ingestion.
- `GEMINI_API_KEY`, `GEMINI_MODEL` (or configured default) — optional LLM.
- `ML_INFERENCE_URL` — optional XGBoost inference service URL.
- `SESSION_SECRET`, `ADMIN_API_KEY`, `DATABASE_URL`, `REDIS_URL`, `CORS_ORIGINS`, `RATE_LIMIT_MAX`, `RATE_LIMIT_WINDOW_MS`.

## Rate-limit and caching notes
- Open-Meteo current: cached 300s; forecast 900s; AQI 1800s (fetcher defaults).
- Geocoding: 24h cache; RainViewer metadata: 120s (30s when unavailable).
- Nominatim: server-side cache avoids duplicate lookups; add a dedicated outbound throttle before high-traffic production use.
- OSRM: public demo server is not for production load — self-host for scale.
