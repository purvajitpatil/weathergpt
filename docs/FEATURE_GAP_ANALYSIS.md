# WeatherGPT 3.0 — Feature Gap Analysis

**Updated:** 2026-12-24. "Done" means implemented in code and covered by typecheck/tests as noted; "Partial" means a working path exists but does not yet meet the full v3.0 goal.

| # | Capability | v2.4 baseline | v3.0 status this pass | Remaining gap | Priority |
|---|---|---|---|---|---|
| 1 | First-visit geolocation UX | Hardcoded `DEFAULT_CITY = 'Pune'`; no geolocation flow | **Done** — `LocationBar` explicit permission prompt ("Use my current location" / "Search manually"); browser Geolocation API with denied / timeout / unavailable / insecure-context errors; last location persisted | Optional: move default-city fallback behind explicit "Search manually" state | P0 |
| 2 | Global reverse geocoding | 24 Indian city aliases only | **Done** — Nominatim worldwide (cached, User-Agent, ≤1 req/s policy) + IANA timezone via `@photostructure/tz-lookup` + district/postal code; known-city fallback | Consider server-side rate limiter dedicated to Nominatim (currently cache + global API rate limit) | P0 |
| 3 | Global search & disambiguation | Single resolved location | **Done** — `/locations/search` returns up to 8 deduplicated candidates with state/country; optional `lang` forwarded to geocoder | Unit preference (metric/imperial) toggle not implemented | P0 |
| 4 | Normalized global weather | Core current + 5 daily fields; zeros risk | **Done** — model fields extended (dew point, gusts, visibility, pressure, UV, sunrise/sunset, precipitation hours); `finite()` guards preserve nulls; data state derivation (`LIVE/STALE/PARTIAL/UNAVAILABLE/DEMO`) | Hourly charts API exists (`/weather/hourly`); rich UI charts still partial | P1 |
| 5 | Multi-model comparison | None | **Done** — `/weather/compare` fetches ECMWF IFS 025, GFS seamless, ICON seamless forecasts with real model param; returns per-model daily + inter-model spread; no synthetic blend | Frontend comparison view not yet added | P1 |
| 6 | Interactive world map & radar/satellite | Mocked SVG canvas centered on Pune | **Done** — MapLibre GL JS world map (lazy loaded), OpenFreeMap basemap with MapLibre demo fallback, RainViewer radar frames (observed + nowcast, play/pause/scrub), NASA GIBS satellite layers (MODIS true colour, VIIRS true colour, MODIS 7-2-1), attribution + valid time, click-to-inspect, honest UNAVAILABLE state | Weather data point overlays beyond current location; deck.gl wind layer optional | P1 |
| 7 | Global air quality | Open-Meteo CAMS model AQI; OpenAQ adapter unimplemented wiring | **Partial** — AQI fields null-safe, explicit UNAVAILABLE, PM2.5/PM10/NO2/O3/CO/SO2 in model; OpenAQ v3 adapter exists but not merged into responses | Merge OpenAQ station measurements with distance display, clearly separated from CAMS model data | P2 |
| 8 | Global hazard feeds | NDMA SACHET (India) + demo alerts | **Partial** — GDACS API verified reachable (HTTP 200); NDMA source remains India-specific; alerts clearly separated from warnings | Dedicated `/hazards` ingestion for GDACS with event geometry, type separation (cyclone/flood/earthquake), and official-warning status | P2 |
| 9 | AI copilot tool-calling | Single-shot evidence-grounded chat with deterministic fallback + safety validation | **Partial** — Chat grounded in structured evidence; explicit multi-tool calling loop not implemented | Tool-calling for compare/route/agriculture/aqi, with LLM-grounded explanations | P2 |
| 10 | Verified global RAG corpus | Verified India docs (5) | **Partial** — prompt guard + RAG service exist | Add WMO/NOAA/ECMWF/FAO/WHO documents and verify citations | P2 |
| 11 | ML multi-hazard risk | Risk engine + XGBoost rain model (`services/ml`, `ml/`) | **Partial** — engine calls ML service when `ML_INFERENCE_URL` configured; otherwise rule-based with honest `modelVersion`; no verified training/evaluation run this pass | Start ML service in deployment, add trained multi-hazard models with provenance/limitations documented | P2 |
| 12 | Travel route weather | None | **Done (backend)** — `/travel/route` real OSRM route + origin/destination weather + alerts + deterministic advisories; UNAVAILABLE/503 in demo or failure | Frontend route planner view not yet added | P2 |
| 13 | Agriculture advisory | Crop rule engine (`crops.json`) + endpoint | **Existing** — `/agriculture/advisory` returns deterministic advisory + dataStatus; corpus is India-centric | Global crop catalogue expansion | P2 |
| 14 | Notifications & quiet hours | Alerts SSE + modal | **Partial** — SSE stream and alert modals exist | Push delivery, thresholds, quiet hours | P3 |
| 15 | Multilingual + voice | 8 languages in UI; browser speech recognition; server voice endpoint returns 501 | **Partial** — language list/handling exists; server ASR not integrated | Real server ASR/TTS or documented browser-only support | P3 |
| 16 | Security, tests, deployment | 64/65 baseline (1 timeout flake) | **Partial** — timeout fixed; 15 new unit tests added; security headers/RBAC/rate limit verified in code | Playwright E2E, container/CI validation, load test | P3 |

## Honest status legend
- **Done:** implemented and exercised by typecheck/tests.
- **Partial:** real code path exists but goal not fully met; gaps listed.
- **Not done:** no code path yet (none claimed as done).
