# WeatherGPT 2.0 — Project Audit

**Audit Date:** 2026-12-24  
**Repository:** `weathergpt` (`v2.4.0` in `package.json`)  
**Target Product:** WeatherGPT 2.0 — National Weather Intelligence & Forecasting Platform (Primary: India, Future: Global)

---

## 1. Executive Summary

WeatherGPT is currently a **React 19 + Vite 6 + Express 4 + TypeScript** modular monolith with a companion **Python FastAPI + XGBoost ML inference service** (`ml/serve.py`, `services/ml/serve.py`).

Significant foundational work has already been completed in Stage 1 (bug fixes, real Open-Meteo integration, explicit `LIVE`/`DEMO` mode separation, deterministic query understanding, safety validator, and 55 passing unit/integration tests). However, several gaps remain between the current implementation and the **WeatherGPT 2.0** production specification.

---

## 2. Technology Stack Inventory (Current vs Target)

| Layer | Current Implementation | Target / Master Prompt | Status |
|---|---|---|---|
| **Frontend** | React 19, Vite 6, Tailwind CSS v4, Lucide icons, Motion | Next.js App Router (or React SPA), TypeScript strict, Tailwind, shadcn/ui, Recharts, MapLibre GL JS, TanStack Query, Zod, PWA | React SPA works and builds cleanly (`dist/`). Missing Recharts, MapLibre GL JS, PWA manifest/SW, and several dedicated views. |
| **Backend** | Node.js + Express 4 (`server.ts`, `src/server/api.ts`), Zod v4, `ws` | Python FastAPI or Express modular monolith with OpenAPI, rate limiting, auth | Express API is clean and modular; OpenAPI spec and auth/RBAC are not yet wired. |
| **Database** | PostgreSQL 16 + `pgvector` schema (`db/schema.sql`, `db/migrations/001..004`) | PostgreSQL + migrations | SQL migrations exist (`001`–`004`), but PostgreSQL is not running locally and `Migration run incomplete` warns on startup. |
| **Cache / Queue** | `ioredis` + `bullmq` (`src/server/cache.ts`, `src/server/workers/`) | Redis + worker queues | Falls back to in-memory cache when Redis is unavailable (`Connection is closed`). |
| **Weather Providers** | Open-Meteo (`openMeteo.ts`), Geocoding (`geocoding.ts`), OpenAQ (`openAq.ts`), NASA POWER (`nasaPower.ts`), GloFAS Flood (`floodApi.ts`), Elevation (`elevationApi.ts`), NDMA SACHET (`ndmaSachet.ts`), IMD (`imd/warning.ts`) | Open-Meteo (Forecast, Archive, AQI, Geocoding) + verified official warnings | Open-Meteo forecast/current/AQI/geocoding work in LIVE mode. NASA POWER historical & IMD direct polling need full API wiring. |
| **AI / LLM** | `llmGateway.ts` (Gemini 2.5 Flash, Hugging Face router, Ollama, NoOp fallback) | Hugging Face / OpenAI-compatible / Fallback + structured JSON + tool calling + prompt injection defense | `gemini-2.5-flash` configured in `.env`. Streaming & tool-calling interfaces exist; Hugging Face intent classifier & RAGAS eval are missing. |
| **RAG** | `src/server/rag/` (`embeddingService.ts`, `ragService.ts`, `rerankerService.ts`) using `BAAI/bge-m3` + pgvector FTS | Sentence Transformers + Qdrant (or pgvector) + curated IMD/NDMA/Agri corpus + RAGAS | Code exists in `src/server/rag/`, disabled (`RAG_ENABLED=false`) without running Postgres+pgvector or Qdrant. |
| **ML Risk Engine** | `ml/serve.py` (FastAPI + XGBoost `xgb-rain-real-20260901`, `ml/models/rain_risk_model.pkl`) | XGBoost multi-target risk models + SHAP + MLflow + Pandera | Single rain-risk XGBoost model trained on Open-Meteo Archive data (`roc_auc: 0.863`, `pr_auc: 0.6645`, `brier_score: 0.159`). Missing SHAP, MLflow, Pandera, and separate risk models (wind, outdoor, agri, travel). |
| **CI/CD & Infra** | `Dockerfile`, `ml/Dockerfile.ml`, `docker-compose.yml`, `.github/workflows/ci.yml` | Docker, Compose, GitHub Actions, Prometheus/Grafana, OpenTelemetry | `ci.yml` exists (uses `working-directory: weathergpt` which may fail if repo root is `weathergpt`). |

---

## 3. Build, Lint, and Test Verification

Verified directly in this audit session:
- **`npm run lint` (`tsc --noEmit`)**: **PASS** (0 errors)
- **`npm run build` (`vite build && esbuild server.ts`)**: **PASS** (`dist/index.html`, `dist/server.cjs` built in ~18.5s)
- **`npm test` (`vitest run`)**: **55/55 PASS** across 5 test files:
  - `tests/imd.severity.test.ts` (15 tests)
  - `tests/validatorV2.test.ts` (16 tests)
  - `tests/backend.unit.test.ts` (15 tests)
  - `tests/realtime.test.ts` (5 tests)
  - `tests/integration.test.ts` (4 tests)
- **Dev Server (`npm run dev`)**: Starts on port 3000 in `LIVE` mode (`demoMode: off`), WebSocket `/api/v1/realtime` active.

---

## 4. Identified Weaknesses, Gaps & Risks

### Critical / High Priority
1. **Local Infrastructure Offline**: PostgreSQL (`pgvector`) and Redis are not running locally; Docker Desktop daemon is not started. Server falls back to in-memory cache and logs `Migration run incomplete`.
2. **ML Service Disconnected**: `ml/serve.py` (port 8001) is not running locally, and `serve.py` docstring still says `"trained on SYNTHETIC data"` even though `ml/models/model_meta.json` shows `xgb-rain-real-20260901` trained on real Open-Meteo Archive data. Also `services/ml/` duplicates `ml/`.
3. **Authentication & RBAC Removed/Unwired**: Dead Supabase auth files were removed during cleanup; `users` and `saved_locations` tables exist in `db/schema.sql`, but no active auth/session middleware or private-endpoint protection is wired in `api.ts`.
4. **Historical Weather API Gap**: `GET /api/v1/weather/history` is missing from `src/server/api.ts`; `nasaPower.ts` and `openMeteoHistorical.ts` are not exposed via a dedicated history endpoint.
5. **RAG Knowledge Base Empty/Disabled**: `RAG_ENABLED=false` in `.env.example`; no verified IMD/NDMA/ICAR knowledge documents have been ingested into pgvector or Qdrant yet, and no RAGAS evaluation dataset exists.
6. **Observability Missing**: `/api/v1/metrics` exists, but Prometheus metrics format, OpenTelemetry tracing, and Grafana dashboards are not implemented.

### Medium Priority
7. **Frontend Views & Libraries**:
   - `Recharts` and `MapLibre GL JS` are not installed; `LiveWeatherMap.tsx` and charts need verification against real tile/data providers.
   - PWA (`manifest.json`, service worker, offline cached warnings) is not implemented.
   - Multilingual support covers EN/HI/MR (+ Hinglish) in `queryUnderstanding.ts`, but TA/TE/BN/GU/KN are not yet implemented end-to-end.
8. **CI/CD Path Mismatch**: `.github/workflows/ci.yml` sets `working-directory: weathergpt`, which assumes a nested folder structure and will fail if the repository root is the project folder itself.
9. **Duplicate Directories**: Both `ml/` and `services/ml/` exist; these should be consolidated into one canonical ML service directory.

---

## 5. Security Audit Findings

- **`.env` Protection**: `.gitignore` excludes `.env` and `.env.production` (verified in `AUDIT.md`). `.env.example` contains placeholders only.
- **CORS**: Configurable via `CORS_ORIGINS` env var; empty defaults to same-origin.
- **Rate Limiting**: Implemented in `src/server/api.ts` (`60` req / `60s` default).
- **LLM Safety**: `validatorV2.ts` and `safetyValidator.ts` enforce numeric grounding and prevent lowering official warnings.
- **Gaps**: No authentication/session tokens for private user endpoints (`/alerts` subscriptions, saved locations, admin console), no request body size limit audit, and no automated secret-scanning / dependency audit in CI beyond basic `grep`.
