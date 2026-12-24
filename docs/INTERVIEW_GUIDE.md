# WeatherGPT 2.0 — Technical Interview & Walkthrough Guide

## 1. Technical Project Summary
WeatherGPT 2.0 is a production-grade AI weather intelligence and forecasting platform built for India (with global Open-Meteo coverage). It combines live meteorological APIs (Open-Meteo Forecast, ERA5 Archive, CAMS Air Quality, OpenAQ, NASA POWER, NDMA SACHET CAP), a deterministic query-understanding & safety-validation engine, hybrid RAG over verified IMD/NDMA/ICAR/CPCB documents (`pgvector` + FTS + in-memory fallback), an XGBoost rain-risk ML service (`xgb-rain-real-20260901`), and multi-hazard risk scoring.

---

## 2. Resume-Ready Bullet Points
- Architected **WeatherGPT 2.0**, a full-stack TypeScript/React + Node.js/Express + Python FastAPI weather intelligence platform integrating Open-Meteo, OpenAQ, NASA POWER, and NDMA SACHET CAP feeds with circuit breakers, retries, and Redis/in-memory caching.
- Built a **zero-fabrication AI & RAG pipeline** with deterministic intent/location/timezone (`Asia/Kolkata`) extraction, hybrid `bge-m3` vector + keyword retrieval over verified IMD/NDMA/ICAR/CPCB guidance, prompt-injection defense, and a 4-lock safety validator.
- Trained and served an **XGBoost rain-risk classifier** (`xgb-rain-real-20260901`) on Open-Meteo ERA5 historical data (`ROC-AUC: 0.863`, `PR-AUC: 0.6645`, `Brier Score: 0.159` on 14,055 held-out samples) alongside a 5-domain hazard risk analyzer.
- Implemented HMAC-SHA256 session/admin RBAC, PostgreSQL conversation persistence, WebSocket/SSE real-time alert streams, Prometheus latency/error metrics (`p50`/`p95`/`p99`), and PWA offline alert caching, backed by 65+ automated tests and GitHub Actions CI.

---

## 3. Two-Minute Project Presentation
"WeatherGPT 2.0 solves a critical problem in consumer weather apps and generic LLM chatbots: generic chatbots hallucinate temperatures, coerce missing data to zero, or soften official severe weather warnings. In WeatherGPT, **facts are always computed deterministically before any LLM runs**. When a user asks a question in English, Hindi, or Marathi—like *'Can I spray my soybean crop in Pune tomorrow?'*—our query engine extracts the place, resolves `Asia/Kolkata` time, fetches live Open-Meteo forecast/AQI data and NDMA SACHET warnings, runs ICAR crop-stage rules and our XGBoost rain-risk model, and retrieves citations from verified IMD/ICAR documents. The LLM only narrates that verified evidence, and our 4-lock safety validator blocks any numeric hallucination or warning downgrade."

---

## 4. Five-Minute Technical Walkthrough
1. **API & Resilience (`src/server/api.ts`, `providers/`)**: Versioned `/api/v1` REST API + SSE `/alerts/stream` + WebSocket `/realtime`. Every external provider uses timeouts, retries, and circuit breakers.
2. **Data Integrity (`engine.ts`, `openMeteoHistorical.ts`)**: Missing values stay `undefined` (rendered `"unavailable"`), never `0`. `LIVE` and `DEMO` modes are explicitly labeled and never silently mixed.
3. **AI & RAG (`queryUnderstanding.ts`, `ragService.ts`, `promptGuard.ts`, `validatorV2.ts`)**: Deterministic intent/place/time extraction, curated IMD/NDMA/ICAR/CPCB corpus, prompt-injection sanitization, and untrusted-evidence wrapping.
4. **ML & Multi-Hazard Risk (`ml/serve.py`, `riskEngine.ts`)**: XGBoost rain classifier (`ROC-AUC 0.863`) + `computeMultiHazardRisk` for heavy rainfall, outdoor activity, wind operations, agriculture, and travel disruption.
5. **Observability & Security (`metrics.ts`, `middleware/auth.ts`)**: Request IDs, structured logs, Prometheus `/metrics/prometheus` (`p50`/`p95`/`p99`), rate limiting, and HMAC-SHA256 session/admin RBAC.

---

## 5. Key Architecture & Trade-Off Q&A (Sample Interview Questions)
1. **Why a modular monolith instead of microservices?** Lower operational overhead and latency while preserving clean module boundaries (`providers/`, `services/`, `rag/`, `gateway/`, `safety/`) and a separate Python ML sidecar (`ml/`).
2. **Why separate deterministic query understanding from LLM generation?** Prevents LLM latency/cost for intent/place/time parsing and guarantees the LLM cannot invent coordinates or weather values.
3. **How do you prevent RAG prompt injection?** Untrusted chunks are scanned by `inspectForPromptInjection()` and wrapped in `BEGIN_UNTRUSTED_EVIDENCE_DATA` delimiters (`promptGuard.ts`).
4. **How do you handle missing weather variables or provider outages?** Missing values remain `undefined` (`"unavailable"`), historical queries return `503` in demo mode rather than fabricating data, and LLM failures fall back to deterministic evidence summaries.
5. **How is the ML model evaluated?** On 14,055 held-out Open-Meteo Archive samples: `ROC-AUC = 0.863`, `PR-AUC = 0.6645`, `Brier Score = 0.159`.
6. **Why does `GET /api/v1/alerts` distinguish `checked` vs `unconfigured`?** Showing "0 warnings" when no official feed is configured misleads users; WeatherGPT surfaces `"Official warning coverage unavailable"` instead.
7. **How is admin access secured?** Constant-time `timingSafeEqual` check on `ADMIN_API_KEY` or HMAC-SHA256 `admin` role Bearer token (`requireAdmin`).
8. **How does offline PWA support work?** `public/sw.js` caches the app shell and uses network-first caching on `/api/v1/alerts` so the last-fetched warnings remain readable offline.
