# WeatherGPT 3.0 — AI & ML Architecture

## 1. Design Principle: Deterministic Facts, AI Narration

WeatherGPT separates **factual computation** from **natural-language generation**:
1. **Query Understanding (`src/server/services/queryUnderstanding.ts`)**: Deterministic extraction of intent, place (`extractPlace()`, replaced pronoun context), temporal range, and language (`en`, `hi`, `mr`, `ta`, `te`, `bn`, `gu`, `kn`).
2. **Evidence Gathering**: Live Open-Meteo forecast/AQI, Open-Meteo Flood, NDMA SACHET alerts when configured, deterministic crop rules (`agricultureEngine.ts`), deterministic risk rules, and an optional XGBoost rain-risk probability.
3. **LLM Gateway (`src/server/gateway/llmGateway.ts`)**: Used only for non-deterministic intents (forecast narration, warnings, agriculture explanation) when an LLM is configured and actually succeeds. A failure or safety rejection returns the grounded deterministic fallback and reports `llmUsed: false`. Providers: `geminiProvider.ts` (default `gemini-2.5-flash`), `hfInferenceProvider.ts`, `ollamaProvider.ts`, `NoOpProvider`.
4. **Safety Validator (`src/server/safety/validatorV2.ts`)**: Rejects fabricated numbers, contradictions with observations, demo/live mislabels, and downgraded warning severity.
5. **Deterministic answers (no LLM)**: greetings, current conditions, temperature, probability-of-rain/precipitation, AQI, and simple event-weather intents are answered directly from fetched observations. If the LLM is unavailable, fails, or is rejected, a deterministic grounded fallback is returned for other intents too.

---

## 2. RAG Pipeline (`src/server/rag/`)

```mermaid
flowchart LR
    Docs["Verified Docs (IMD / NDMA / ICAR)"] --> Chunk["Chunker (900 chars, 150 overlap)"]
    Chunk --> Embed["Embeddings (BAAI/bge-m3, 1024-dim)"]
    Embed --> Store["PostgreSQL + pgvector (knowledge_chunks)"]
    Query["User Query"] --> Hybrid["Hybrid Search (Vector Cosine + Postgres FTS)"]
    Store --> Hybrid
    Hybrid --> Rerank["Reranker (BAAI/bge-reranker-v2-m3)"]
    Rerank --> Context["Evidence Context + Citations"]
    Context --> LLM["LLM Gateway"]
```

- **Current State**: Implemented in code (`embeddingService.ts`, `ragService.ts`, `rerankerService.ts`) with `db/migrations/004_rag_knowledge_base.sql`. Currently disabled (`RAG_ENABLED=false`) pending PostgreSQL startup and verified document ingestion.
- **Security**: Retrieved text is wrapped as untrusted data; system instructions cannot be overridden by retrieved chunks.

---

## 3. Where ML Is Actually Used

ML is used in **one place only**: the rain-risk probability inside the risk engine.

```
GET /api/v1/weather?location=…   ─┐
GET /api/v1/risk?location=…      ─┼─► WeatherGPTEngine.gatherData()
GET /api/v1/risk/analyze?location ─┘        │
                                             ▼
                              computeRisk() in services/riskEngine.ts
                                             │
                        fetchMlPrediction() ─┴─► POST ${ML_INFERENCE_URL}/risk/predict
                                                   (ml/serve.py, default :8001)
                                             │
                   0.4 × ML calibrated probability
                 + 0.6 × deterministic threshold rules
                 + official alert severity floor
                                             │
                         risk.modelVersion = xgb-rain-real-20260901   (only if ML responded)
                         risk.calibratedProbability = ML probability   (only if ML responded)
                                             │
                    if ML unreachable / times out (6s):
                         deterministic rules only, modelVersion + calibratedProbability omitted
```

- **Not used for**: weather forecasts, AQI, alerts, location resolution, chat intent classification, language detection, or LLM narration. Those are provider data, deterministic rules, or the LLM gateway (generative AI, not ML inference in this codebase).
- **Multi-hazard risk** (`GET /risk/analyze` → `computeMultiHazardRisk`): heavy-rain hazard uses `ml_plus_rules` with drivers `["ML rain probability N%"]` when ML responded; other hazards (outdoor, wind, agriculture, travel) are deterministic rules. Missing inputs are reported in `missingInputs`, never zero-filled.
- **Chat**: `/chat` does not call ML separately; it reuses the risk object produced by the same `computeRisk()` pipeline for the resolved location.
- **Transparency**: `GET /api/v1/system/status` reports `data.ml = { reachable, modelVersion, trainingData }`.

## 4. ML Risk Prediction Engine (`ml/serve.py`)

- **Canonical server**: `ml/serve.py` (FastAPI, `uvicorn`, port `ML_PORT` or `8001`; currently started manually — not booted by `npm run dev`).
- **Endpoints**: `POST /risk/predict`, `GET /health`, `GET /model`.
- **Input contract** (`RiskPredictRequest`): `location`, `temp_celsius`, `feels_like_celsius?`, `humidity_percent?`, `wind_speed_kmh?`, `pressure_hpa?`, `cloud_cover_percent?`, `visibility_km?`, `dew_point_celsius?`, `uv_index?`, `hour_of_day?`, `day_of_week?`, `month?`, `lat?`, `lon?`.
- **Output**: `rain_risk_score` (0–100), `calibrated_probability` (0–1), `risk_level`, `model_version`, `data_source_note`, `contributing_factors`, `predicted_at`.
- **Active Model (`ml/models/model_meta.json`)**:
  - **Version**: `xgb-rain-real-20260901`
  - **Algorithm**: `XGBClassifier` (XGBoost) loaded from `ml/models/rain_risk_model.pkl`
  - **Training Source**: metadata states `real (Open-Meteo Archive API, Indian cities)`; `is_real_data: true`. Global skill is not validated.
  - **Features (14)**: `temp_celsius`, `feels_like_celsius`, `humidity_percent`, `wind_speed_kmh`, `pressure_hpa`, `cloud_cover_percent`, `visibility_km`, `dew_point_celsius`, `uv_index`, `hour_of_day`, `day_of_week`, `month`, `lat`, `lon`
  - **Training self-reported metrics (`14,055` test samples, `24.47%` positive rate)** — not independently re-validated in this pass:
    - `ROC-AUC`: `0.8630`
    - `PR-AUC`: `0.6645`
    - `Brier Score`: `0.1590`
    - `Accuracy`: `0.7947` | `Precision`: `0.7920` | `Recall`: `0.2181` | `F1`: `0.3420`
    - **Top Feature Importances**: `cloud_cover_percent` (0.4612), `dew_point_celsius` (0.1921), `humidity_percent` (0.0591).
- **Legacy/incompatible**: `services/ml/serve.py` is an older prototype expecting `{district_id, features}` and serving `/predict`, `/model_card`; `services/ml/models/risk_rain_v1/` has only `card_template.json`. The Node server does not call it.
- **Planned Upgrades**: SHAP per-prediction explanations, MLflow tracking, Pandera schema validation, globally trained models, and separate models for heavy rain (`>=64.5mm`), heat stress, wind, and travel disruption.
