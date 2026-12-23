# WeatherGPT Production Deployment Guide

## Architecture Overview

```
┌─────────────────────────────────────────────────────────────────────────┐
│                           Vercel (Frontend)                             │
│                     https://weathergpt.vercel.app                       │
└─────────────────────────────────┬───────────────────────────────────────┘
                                  │ rewrites to ↓
                                  ▼
┌─────────────────────────────────────────────────────────────────────────┐
│                          Railway (Backend)                               │
│               https://weathergpt-backend.up.railway.app                 │
│                                                                         │
│  ┌─────────────┐  ┌─────────────┐  ┌─────────────┐  ┌──────────────┐ │
│  │   FastAPI   │  │  Express    │  │ PostgreSQL  │  │    Redis     │ │
│  │  (ML/AI)    │  │  (Node.js)  │  │             │  │   Cache      │ │
│  │  Port 8001  │  │   Port 3000  │  │   Port 5432 │  │  Port 6379   │ │
│  └─────────────┘  └─────────────┘  └─────────────┘  └──────────────┘ │
└─────────────────────────────────────────────────────────────────────────┘
```

## Prerequisites

1. **Railway Account** - Sign up at https://railway.app
2. **Vercel Account** - Sign up at https://vercel.com
3. **GitHub Account** - For connecting repositories
4. **Google Gemini API Key** - Get from https://aistudio.google.com/apikey

---

## Step 1: Railway Backend Deployment

### 1.1 Create Railway Project

```bash
# Install Railway CLI
npm install -g @railway/cli

# Login to Railway
railway login

# Initialize Railway project
cd weathergpt
railway init
```

### 1.2 Add PostgreSQL Plugin

```bash
# Add PostgreSQL to Railway project
railway add postgresql
```

### 1.3 Add Redis Plugin

```bash
# Add Redis to Railway project
railway add redis
```

### 1.4 Set Environment Variables

In Railway Dashboard → Variables, add:

```
NODE_ENV=production
PORT=3000
LOG_LEVEL=info
WEATHERGPT_DEMO_MODE=off
GEMINI_API_KEY=your_gemini_api_key_here
GEMINI_MODEL=gemini-2.5-flash
ML_INFERENCE_URL=http://weathergpt-ml.railway.app:8001
ML_MODEL_VERSION=xgb-rain-v1.2
CORS_ORIGINS=https://your-frontend.vercel.app
RATE_LIMIT_WINDOW_MS=60000
RATE_LIMIT_MAX_REQUESTS=60
CACHE_TTL_CURRENT_S=300
CACHE_TTL_FORECAST_S=900
CACHE_TTL_AQI_S=1800
CACHE_TTL_GEO_S=86400
CACHE_TTL_ALERTS_S=300
REQUEST_TIMEOUT_MS=20000
LLM_TIMEOUT_MS=30000
WORKER_INGEST_INTERVAL_MS=300000
```

### 1.5 Deploy Backend

```bash
# Deploy to Railway
railway up

# Or connect GitHub repo in Railway dashboard
```

### 1.6 Get Backend URL

After deployment, your backend URL will be:
`https://weathergpt-backend.up.railway.app`

---

## Step 2: ML Inference Service (Optional)

The ML service provides rain risk prediction. You can deploy it separately or skip it for MVP.

### 2.1 Deploy ML Service

```bash
# Navigate to ML directory
cd ml

# Create new Railway service for ML
railway init --service ml-inference
railway up
```

### 2.2 Set ML Environment Variables

```
MODEL_PATH=/app/models/rain_risk_model.pkl
CORS_ORIGINS=https://your-backend.up.railway.app
```

---

## Step 3: Vercel Frontend Deployment

### 3.1 Update Vercel Config

Update `vercel.json` with your Railway backend URL:

```json
{
  "rewrites": [
    {
      "source": "/api/v1/(.*)",
      "destination": "https://your-backend.up.railway.app/api/v1/$1"
    }
  ]
}
```

### 3.2 Deploy to Vercel

```bash
# Install Vercel CLI
npm install -g vercel

# Deploy
cd weathergpt
vercel --prod
```

### 3.3 Set Environment Variables in Vercel

In Vercel Dashboard → Settings → Environment Variables:

```
VITE_API_URL=https://your-backend.up.railway.app
```

---

## Step 4: Verify Deployment

### 4.1 Check Backend Health

```bash
curl https://your-backend.up.railway.app/api/v1/health
```

Expected response:
```json
{"status":"ok","timestamp":"2026-09-01T00:00:00.000Z"}
```

### 4.2 Check Backend Readiness

```bash
curl https://your-backend.up.railway.app/api/v1/ready
```

### 4.3 Test Weather API

```bash
curl "https://your-backend.up.railway.app/api/v1/weather?location=Pune"
```

### 4.4 Check Frontend

Open your Vercel URL: `https://your-frontend.vercel.app`

---

## Environment Variable Reference

| Variable | Description | Required |
|----------|-------------|----------|
| `NODE_ENV` | Environment mode | Yes (`production`) |
| `PORT` | Server port | Yes (`3000`) |
| `DATABASE_URL` | PostgreSQL connection string | Yes |
| `REDIS_URL` | Redis connection string | Yes |
| `GEMINI_API_KEY` | Google Gemini API key | Yes (for AI features) |
| `GEMINI_MODEL` | Gemini model to use | No (`gemini-2.5-flash`) |
| `ML_INFERENCE_URL` | ML service URL | No |
| `ML_MODEL_VERSION` | ML model version | No |
| `CORS_ORIGINS` | Allowed CORS origins | Yes |
| `RATE_LIMIT_WINDOW_MS` | Rate limit window | No (60000) |
| `RATE_LIMIT_MAX_REQUESTS` | Max requests per window | No (60) |
| `LOG_LEVEL` | Logging level | No (`info`) |

---

## Troubleshooting

### Backend won't start

1. Check Railway logs: `railway logs`
2. Verify DATABASE_URL is set correctly
3. Verify REDIS_URL is set correctly
4. Check if PORT is available

### CORS errors

1. Verify CORS_ORIGINS includes your Vercel URL
2. Include both `https://` and `http://localhost` for development

### LLM features not working

1. Verify GEMINI_API_KEY is set
2. Check Railway logs for API errors
3. Ensure API key has sufficient quota

### Demo mode is stuck

Set `WEATHERGPT_DEMO_MODE=off` to use live weather data.

---

## Docker Compose (Local Development)

For local production-like testing:

```bash
# Copy environment file
cp .env.example .env

# Edit .env with your values

# Start all services
docker-compose up -d

# View logs
docker-compose logs -f

# Stop services
docker-compose down
```

---

## Health Check Endpoints

| Endpoint | Description |
|----------|-------------|
| `/api/v1/health` | Basic liveness check |
| `/api/v1/ready` | Full readiness with dependencies |
| `/api/v1/metrics` | Application metrics |

---

## API Documentation

Once deployed, access Swagger docs at:
`https://your-backend.up.railway.app/api/v1/health`
