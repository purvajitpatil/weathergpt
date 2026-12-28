# WeatherGPT 2.0 — Deployment Guide

## 1. Local Development Setup

### Prerequisites
- Node.js 20+ (`npm`)
- Python 3.12+ (for ML service in `ml/`)
- Docker Desktop (for PostgreSQL 16 + pgvector and Redis 7)

### Environment Variables
Copy `.env.example` to `.env` (never commit `.env`):
- `WEATHERGPT_DEMO_MODE`: `off` (live only), `on` (fixtures), `auto` (live with explicit demo fallback)
- `DATABASE_URL`: PostgreSQL connection string
- `REDIS_URL`: Redis connection string
- `LLM_PROVIDER`: `gemini` | `huggingface` | `ollama` | `none`
- `GEMINI_API_KEY` / `HF_API_KEY`: Provider credentials
- `NDMA_SACHET_ENABLED`: `true` to poll official NDMA SACHET CAP feed
- `RAG_ENABLED`: `true` once PostgreSQL + pgvector is running and seeded

### Run Commands
```powershell
# 1. Start PostgreSQL & Redis (requires Docker Desktop)
docker compose up -d postgres redis

# 2. Install & run main app (Node/Express + Vite)
npm install
npm run dev

# 3. Run ML inference service (separate terminal)
cd ml
pip install -r requirements.txt
uvicorn serve:app --host 0.0.0.0 --port 8001
```

### Verification Commands
```powershell
npm run lint    # TypeScript check (tsc --noEmit)
npm test        # Vitest suite (55 tests)
npm run build   # Production Vite + esbuild bundle
```

---

## 2. Docker Compose Full Stack

`docker-compose.yml` defines 5 services:
- `app` (Node.js/Express + built Vite frontend, port `3000`)
- `ml-inference` (Python FastAPI + XGBoost, port `8001`)
- `worker` (`npx tsx scripts/worker.ts` for background alert/weather ingestion)
- `postgres` (`postgres:16-alpine`, auto-runs `db/schema.sql`)
- `redis` (`redis:7-alpine`, 128MB LRU)

```powershell
WEATHERGPT_DEMO_MODE=off docker compose up -d --build
```

---

## 3. Production Deployment Profiles

### Profile A: Portfolio / Managed PaaS
- **App + Worker**: Render / Railway (`Dockerfile`, `railway.json` already present)
- **ML Inference**: Render Web Service (`ml/Dockerfile.ml`)
- **Database**: Managed PostgreSQL with `pgvector` extension enabled (Neon / Supabase / Render PG)
- **Cache**: Managed Redis (Upstash / Render Redis)
- **Production Rules**: Set `NODE_ENV=production`, `WEATHERGPT_DEMO_MODE=off`, strict `CORS_ORIGINS`, and `ML_API_KEY`.

### Profile B: Scalable Cloud (AWS)
- **Compute**: AWS ECS Fargate (App, Worker, ML Inference behind Application Load Balancer)
- **Data**: Amazon RDS for PostgreSQL (`pgvector`), Amazon ElastiCache for Redis
- **Observability**: CloudWatch / OpenTelemetry + Prometheus + Grafana

---

## 4. Rollback Procedure
1. Keep previous Docker image tags (`weathergpt:<git-sha>`).
2. Database migrations in `db/migrations/` must remain backwards-compatible (additive columns/tables).
3. To roll back, redeploy the previous image tag and verify `/api/v1/health` and `/api/v1/ready`.
