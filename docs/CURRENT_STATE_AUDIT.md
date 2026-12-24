# WeatherGPT — Current State Audit (v3.0 Global Weather Intelligence)

**Audit date:** 2026-12-24  
**Baseline:** `v2.4.0` India-focused codebase transitioning to `v3.0` global platform  
**Audit method:** file-by-file inspection plus live reachability checks and automated test/build runs. No behavior was assumed from documentation alone.

---

## 1. Verified stack

- **Frontend:** React 19, Vite 6, TypeScript, Tailwind CSS v4, Lucide icons, Motion. MapLibre GL JS `5.24.2` added for the world map.
- **Backend:** Node.js, Express 4, Zod v4, `ws`, `ioredis` (in-memory fallback), `pg` (+ `pgvector`), `@google/genai` optional LLM.
- **Location/time helpers:** `@photostructure/tz-lookup` `11.8.0` (pure JS, CC0) for coordinate → IANA timezone (used for reverse geocoding).
- **ML:** Python FastAPI + XGBoost service. The Node server calls `${ML_INFERENCE_URL}/risk/predict` from `services/riskEngine.ts › fetchMlPrediction()` when `ML_INFERENCE_URL` is set; if the service is unreachable it falls back to deterministic rule scoring (`modelVersion` then omits the ML version — never claimed as ML).
  - **Compatible server (verified):** `ml/serve.py` loads `ml/models/rain_risk_model.pkl` + `ml/models/model_meta.json` (`model_version: xgb-rain-real-20260901`, metadata says trained on Open-Meteo Archive data for Indian cities) and exposes `/health`, `/model`, `/risk/predict`; started manually on port 8001 (not booted by `npm run dev`).
  - **Legacy/incompatible:** `services/ml/serve.py` expects `{district_id, features}` and serves `/predict`, `/predict_batch`, `/model_card`; `services/ml/models/risk_rain_v1/` only contains `card_template.json` (no trained weights). It does not match the Node client contract.
  - ML output is one weighted input (40%) to `computeRisk()`; remaining 60% is deterministic thresholds, with official alert severity as a floor. Model metrics in `model_meta.json` are training self-reports, not independently re-validated.
- **Data/infra:** PostgreSQL + pgvector migrations, Redis cache with in-memory fallback, Prometheus metrics (`/api/v1/metrics`, `/api/v1/metrics/prometheus`), SSE alert stream (`/api/v1/alerts/stream`).

## 2. Verified external endpoints (probed 2026-12-24)

| Service | Probe | Result |
|---|---|---|
| Open-Meteo forecast | current temperature (London) | HTTP 200 |
| Open-Meteo forecast models | `ecmwf_ifs025`, `gfs_seamless`, `icon_seamless` daily query | HTTP 200 each |
| Open-Meteo geocoding | `/v1/search?name=London` | HTTP 200 |
| Open-Meteo air quality | `us_aqi,pm2_5` London | HTTP 200 |
| Open-Meteo marine | `wave_height` Mumbai | HTTP 200 |
| Nominatim reverse | `format=jsonv2&lat&lon` with `User-Agent` | HTTP 200 |
| RainViewer | `public/weather-maps.json` | HTTP 200 (past + nowcast frames) |
| NASA GIBS WMTS capabilities | `WMTSCapabilities.xml` | HTTP 200 (6.4 MB) |
| NASA GIBS tiles | `MODIS_Terra_CorrectedReflectance_TrueColor/.../default/default/.../0/0/0.jpeg` | HTTP 200; `.jpg` / fixed future date returned 404 — implementation now uses `.jpeg` + `default` time |
| OpenFreeMap style | `https://tiles.openfreemap.org/styles/liberty` | HTTP 200 |
| OSRM routing | Pune → Mumbai driving route | HTTP 200 |
| GDACS | event list API | HTTP 200 |

## 3. Implemented in this upgrade pass (verified in code)

| Area | State | Evidence |
|---|---|---|
| First-visit geolocation permission UX | Implemented (`LocationBar.tsx`): explicit "Use my current location" / "Search manually", `navigator.geolocation.getCurrentPosition`, denied/timeout/unavailable/insecure handling | Code inspection |
| Global search + disambiguation | `/api/v1/locations/search` returns up to 8 deduplicated candidates (alias hit + Open-Meteo geocoding + Nominatim forward fallback), optional `lang` parameter; saved labels like "Pen Taluka, Maharashtra" resolve via Nominatim, with progressive simplification ("Pen, Maharashtra" → "Pen") | `api.ts`, `locationService.ts`, `geocoding.ts`, `tests/globalUpgrade.unit.test.ts` |
| Reverse geocoding | Nominatim worldwide + timezone (tz-lookup) + postal code/district; known-city fallback; cached 24h | `geocoding.ts`, `locationService.ts` |
| Normalized weather model | Optional current/hourly/daily fields incl. gusts, dew point, UV, visibility, pressure, sunrise/sunset; missing values left `undefined`/`null` | `core/models.ts`, `openMeteo.ts` |
| Explicit data states | `LIVE / STALE / PARTIAL / UNAVAILABLE / DEMO` derived per component (`current`, `forecast`, `aqi`) and overall | `services/dataStatus.ts`, `engine.ts` |
| Multi-model comparison | `GET /api/v1/weather/compare` queries ECMWF / GFS / ICON model runs live and reports inter-model spread; DEMO mode returns 503 `UNAVAILABLE` | `api.ts` |
| Real world map | `LiveWeatherMap.tsx` rewritten with lazy-loaded MapLibre GL JS; RainViewer radar frame playback + NASA GIBS satellite layers; per-layer attribution and valid time; honest UNAVAILABLE state | `LiveWeatherMap.tsx`, `services/mapLayers.ts`, `Modals.tsx`, `App.tsx` |
| Map metadata endpoint | `GET /api/v1/map/layers` returns basemaps, RainViewer frames, GIBS templates; `dataStatus` reflects live metadata reachability | `mapLayers.ts`, `api.ts` |
| Travel route weather | `GET /api/v1/travel/route?from=&to=` uses OSRM real route + weather/alerts at both ends + deterministic advisories; DEMO mode returns 503 (no fabricated route) | `providers/osrm.ts`, `api.ts` |
| Honest frontend data mapping | Removed zero-fallback bugs: missing AQI/temperature/humidity/PM fields stay `undefined` and render as "—"; `OutdoorView` no longer fabricates default temperature/wind/AQI | `src/lib/api.ts`, `types.ts`, `AssistantAnswerCard.tsx`, `OutdoorView.tsx` |
| Test reliability | Vitest default timeout raised to 30s (fixes timing-sensitive integration test under 5s default) | `vitest.config.ts` |

## 4. Still outstanding / partially implemented (honest)

- **Frontend unit/E2E tests:** Playwright E2E is not yet present; map component is verified by typecheck/build and API tests, not by browser automation.
- **Air quality:** OpenAQ v3 adapter exists; `/weather/air-quality` currently uses Open-Meteo CAMS model data (attributed as such). Ground-station OpenAQ readings are not yet merged into the response.
- **Hazards:** NDMA SACHET adapter + demo sources exist; GDACS events are reachable but not yet ingested as a separate global hazard feed endpoint.
- **AI copilot tool-calling:** Engine builds evidence deterministically and optionally calls the configured LLM with evidence; explicit LLM function/tool-calling loop over app tools is not yet implemented.
- **RAG corpus:** `verifiedCorpus` currently India-focused; WMO/NOAA/ECMWF/FAO/WHO documents are not yet loaded.
- **ML models:** XGBoost risk service is not part of the default `npm run dev` boot; `ml/serve.py` must be started separately (port 8001) with `ML_INFERENCE_URL=http://localhost:8001`. Its metadata reports training on Indian cities only, so global ML skill is unverified; rule-engine fallback covers all locations. Metrics quoted in older docs (AUC etc.) are historical training self-reports, not re-verified in this pass.
- **Chat fixes (verified live):** `/api/v1/chat` prefers a place named in the question over the UI location hint; unresolved-place replies return the full shape (`location` omitted, `sources: []`, `alerts: []`, `dataStatus: "UNAVAILABLE"`) and frontend mappers handle it without throwing. Greeting intent is answered deterministically without weather data. `/weather` now requests forecast daily H/L (`needForecast` includes `current_weather`, `location_weather`).
- **ML/latency/language UI claims:** removed unsupported "Gemini Tool-Calling", "RAG+LLM", "< 250ms latency", "Pincode & Ward level", "12+ Indian languages", "Built for Bharat" and "System Status: All Operational" strings; UI now states actual ML/LLM behaviour and 8 languages.
- **Notifications:** Alert SSE + UI modal exist; push notification delivery / quiet hours are not implemented.
- **Languages:** UI has 8 language options (`en, hi, mr, ta, te, bn, gu, kn`); server chat handles these codes; browser speech recognition support varies by browser/locale.
- **Units toggle:** temperature/wind unit preference is not yet implemented (values are metric: °C, km/h, mm, hPa).
- **Docker/CI:** existing docs describe Docker/CI but this pass did not validate container builds or deployment; no deployment is claimed.
