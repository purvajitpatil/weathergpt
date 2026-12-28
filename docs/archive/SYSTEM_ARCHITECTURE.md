# WeatherGPT 2.0 — System Architecture

## 1. Architectural Style

WeatherGPT 2.0 follows a **Modular Monolith** pattern with **independently scalable background workers** and a **Python ML inference sidecar**. Domain logic, external provider adapters, AI orchestration, RAG retrieval, and API controllers are cleanly separated behind typed TypeScript interfaces.

---

## 2. High-Level Architecture Diagram

```mermaid
flowchart TB
    User["User (Web / Mobile PWA / Voice)"] --> Frontend["React 19 + Vite Frontend (Tailwind CSS)"]
    Frontend -->|"REST /api/v1 + SSE + WS"| Gateway["Express API Gateway (server.ts / api.ts)"]

    subgraph Core["Modular Monolith (src/server)"]
        Auth["Auth & Rate Limiter"]
        Orch["Weather Intelligence Orchestrator (engine.ts)"]
        QU["Query Understanding (Intent / Place / Time / Lang)"]
        WeatherSvc["Weather & AQI Service (fetcher.ts)"]
        AlertSvc["Alerts & Warning Gate (alertsService.ts)"]
        AgriSvc["Agriculture Engine (agricultureEngine.ts)"]
        RiskSvc["Risk Engine (riskEngine.ts)"]
        LLM["LLM Gateway (llmGateway.ts)"]
        RAG["RAG Service (ragService.ts)"]
        Safety["4-Lock Safety Validator (validatorV2.ts)"]
    end

    Gateway --> Auth --> Orch
    Orch --> QU
    Orch --> WeatherSvc
    Orch --> AlertSvc
    Orch --> AgriSvc
    Orch --> RiskSvc
    Orch --> RAG
    Orch --> LLM
    LLM --> Safety

    subgraph Providers["External Providers (Resilient: Timeout + Retry + Circuit Breaker)"]
        OM["Open-Meteo (Forecast, Archive, AQI, Geocoding, Marine)"]
        OAQ["OpenAQ v3 (Ground Sensors)"]
        NASA["NASA POWER (Agro-climatology)"]
        NDMA["NDMA SACHET CAP Feed"]
        IMD["IMD Direct (Flagged)"]
    end

    WeatherSvc --> OM
    WeatherSvc --> OAQ
    WeatherSvc --> NASA
    AlertSvc --> NDMA
    AlertSvc --> IMD

    subgraph Infra["Data & Compute Infrastructure"]
        PG[("PostgreSQL 16 + pgvector")]
        Redis[("Redis 7 (Cache + BullMQ)")]
        ML["FastAPI ML Service (:8001, XGBoost)"]
        Worker["Background Ingestion Worker (scripts/worker.ts)"]
    end

    Core --> PG
    Core --> Redis
    RiskSvc --> ML
    Worker --> Providers
    Worker --> PG
    Worker --> Redis
```

---

## 3. Data Integrity & Mode Separation

Every weather response enforces strict data provenance:
- **Explicit Modes**: `LIVE` (real provider data), `DEMO` (explicitly labeled fixture in `demo/weatherFixture.ts`), or `UNAVAILABLE` / `PARTIAL`.
- **Zero-Fabrication Rule**: Missing temperatures, rainfall probabilities, or AQI values are represented as `undefined`/`null` and rendered as `"unavailable"` — never coerced to `0`.
- **Warning Honesty**: `"No active warnings"` is only shown when `WarningsInfo.status === "checked"`. Otherwise, `"Official warning coverage unavailable"` (or `"stale"` / `"not_configured"`) is surfaced.
- **Timezones**: Internal timestamps are UTC ISO-8601; user-facing query resolution uses location timezone (`Asia/Kolkata`, `+05:30` for India).

---

## 4. Module Boundaries (`src/server/`)

| Module | Responsibility |
|---|---|
| `config.ts` | Environment validation and typed `AppConfig` |
| `providers/` | External API adapters (`WeatherProvider`, `GeolocationProvider`) with circuit breakers & retries |
| `services/fetcher.ts` | Caching, deduplication, and provider orchestration |
| `services/queryUnderstanding.ts` | Deterministic intent, location, temporal, and language extraction |
| `services/alertsService.ts` | Alert ingestion, deduplication, expiry, and geospatial matching |
| `services/agricultureEngine.ts` | Crop-stage rules (`config/crops.json`) for 6 Indian crops |
| `services/riskEngine.ts` | Deterministic + ML risk scoring |
| `gateway/` | `LLMProvider` abstraction (Gemini, Hugging Face Inference, Ollama, NoOp) |
| `rag/` | Document chunking, `bge-m3` embeddings, hybrid pgvector+FTS search, `bge-reranker-v2-m3` |
| `safety/` | `validatorV2.ts` & `warningGate.ts` to prevent hallucinations or downgraded warnings |
| `workers/` | BullMQ queues and periodic ingestion worker |
