# WeatherGPT 3.0 — Implementation Roadmap

**Last updated:** 2026-12-24. Status reflects actual code in the repository, not intentions.

| Phase | Scope | Status | What is implemented / verified | Outstanding |
|---|---|---|---|---|
| **0** | Audit & architecture docs | **Complete** | `CURRENT_STATE_AUDIT.md`, `FEATURE_GAP_ANALYSIS.md`, `GLOBAL_WEATHER_ARCHITECTURE.md`, `API_PROVIDER_MATRIX.md`, `SECURITY_REVIEW.md`, `OPEN_SOURCE_RESEARCH.md` refreshed from inspected code + live endpoint probes | — |
| **1** | Geolocation, reverse geocoding, global search | **Mostly complete** | Explicit first-visit permission prompt in `LocationBar.tsx`; `navigator.geolocation.getCurrentPosition` with denied/timeout/unavailable/insecure handling; Nominatim worldwide reverse + timezone (`@photostructure/tz-lookup`) + postal code; `/locations/search` multi-result with optional `lang`; `/weather/by-coordinates`; favorites and recent-location persistence | Units toggle (°C/°F, km/h/mph); dedicated Nominatim outbound throttle |
| **2** | Global weather engine & normalized contracts | **Complete (backend)** | Optional fields incl. dew point, wind gusts, UV, visibility, pressure, sunrise/sunset; nulls preserved (no zero fill); `LIVE/STALE/PARTIAL/UNAVAILABLE/DEMO` via `dataStatus.ts`; `/weather/compare` real ECMWF/GFS/ICON runs + spread; honest AQI unavailable state | Frontend multi-model comparison view; unit-labelled display |
| **3** | World map, radar, satellite | **Complete (core)** | MapLibre GL JS lazy-loaded world map; RainViewer radar frames with playback/scrub and timestamps; NASA GIBS satellite layers (verified `.jpeg` + `default` time); `/map/layers`; layer attribution, valid time, basemap switch, honest UNAVAILABLE state; map click → weather inspect; wired into main Modal | Deck.gl wind/heat overlays (optional); frontend browser E2E test |
| **4** | Forecast analytics | **Partial** | `/weather/hourly`, `/weather/forecast`, `/weather/compare`, history endpoints exist with explicit statuses | Rich frontend charts and historical YoY charts |
| **5** | Air quality & global hazards | **Partial** | Open-Meteo CAMS AQI normalized + null-safe with UNAVAILABLE; OpenAQ v3 adapter exists; GDACS API verified reachable | Merge OpenAQ ground stations with distance/attribution; GDACS hazard ingestion + `/hazards` endpoint separated from official warnings |
| **6** | AI copilot & global RAG | **Partial** | Evidence-chain grounded chat with deterministic fallback + optional Gemini; safety validator; verified India corpus + prompt guard | Explicit LLM tool/function calling over compare/route/agriculture; WMO/NOAA/ECMWF/FAO/WHO corpus |
| **7** | ML risk & explainability | **Partial** | Rule risk engine + optional ML inference URL (`fetchMlPrediction` → `ml/serve.py /risk/predict`); multi-hazard `computeMultiHazardRisk`; risk includes `modelVersion`/`calibratedProbability` when ML responds; `ml/serve.py` startup entrypoint fixed and verified locally (`xgb-rain-real-20260901`, metadata reports Open-Meteo Archive training on Indian cities) | Auto-start ML sidecar or containerize it; retrain/validate globally (current metadata is India-only); add multi-hazard ML models with reproducible evaluation; per-prediction explainability |
| **8** | Travel route & agriculture | **Partial → backend travel done** | `/travel/route` real OSRM route + origin/destination weather + deterministic advisories; `/agriculture/advisory` deterministic crop engine + dataStatus | Frontend travel planner UI; global crop catalogue expansion |
| **9** | Notifications, personalization, multilingual | **Partial** | Alert SSE stream + modal details; 8 language options (en/hi/mr/ta/te/bn/gu/kn); browser speech recognition; server `/voice/transcribe` honestly returns 501 | Push notification delivery, quiet hours, server-side ASR/TTS |
| **10** | Security, tests, deployment | **Partial** | `tsc --noEmit` clean; **80/80 Vitest tests pass** (8 files) including 15 new provider/status/map-metadata tests; `npm run build` succeeds (MapLibre in separate lazy chunk ~286 kB gzip); security headers, RBAC, rate limiter exist | Playwright E2E, Docker/CI execution verified, load tests, deployment |

## Test & build verification (this pass)
- `npx tsc --noEmit` → 0 errors.
- `npm test` → 8 test files, **80 tests passed** (was 64/65 with a 5s timeout flake; `vitest.config.ts` now sets 30s test/hook timeout).
- `npm run build` → succeeds; client bundle split automatically by Vite: main `325.74 kB` (93.25 kB gzip), maplibre-gl `1,059.53 kB` (286.43 kB gzip, lazy-loaded), server `dist/server.cjs` 280.3 kB.
- Note: build printed an existing warning that `.env` contains `NODE_ENV=production`; Vite still built successfully. Clean that env entry for production builds.

## New/changed files this pass
- Server: `src/server/services/dataStatus.ts`, `src/server/services/mapLayers.ts`, `src/server/providers/osrm.ts`; updated `core/models.ts`, `providers/openMeteo.ts`, `providers/geocoding.ts`, `providers/types.ts`, `services/locationService.ts`, `engine.ts`, `api.ts`.
- Frontend: rewrote `src/components/LiveWeatherMap.tsx`; updated `src/lib/api.ts`, `src/types.ts`, `src/components/Modals.tsx`, `src/components/AssistantAnswerCard.tsx`, `src/components/OutdoorView.tsx`, `src/App.tsx`.
- Tests/config: `vitest.config.ts`, `package.json`, `tests/globalUpgrade.unit.test.ts`.
