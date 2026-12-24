# WeatherGPT 2.0 — API Specification

**Base URL:** `/api/v1`  
**Content-Type:** `application/json`  
**Validation:** Zod v4 (`src/server/api.ts`)

---

## 1. Implemented Endpoints (Verified in `src/server/api.ts`)

| Method | Path | Description | Status |
|---|---|---|---|
| `GET` | `/api/v1/health` | Liveness check (`status`, `mode`, `uptime`) | Implemented |
| `GET` | `/api/v1/ready` | Readiness check (DB, Redis, providers) | Implemented |
| `GET` | `/api/v1/meta` | Service metadata, version, active mode | Implemented |
| `GET` | `/api/v1/locations/search?q=` | Geocoding search via Open-Meteo / alias index | Implemented |
| `GET` | `/api/v1/weather?q=&lat=&lon=` | Combined current + forecast + AQI + alerts | Implemented |
| `GET` | `/api/v1/weather/current` | Current weather conditions with provenance | Implemented |
| `GET` | `/api/v1/weather/forecast` | 7-day daily + hourly forecast | Implemented |
| `GET` | `/api/v1/weather/hourly` | Hourly forecast slice | Implemented |
| `GET` | `/api/v1/risk` | Weather impact risk analysis | Implemented |
| `GET` | `/api/v1/metrics` | Runtime metrics summary | Implemented |
| `POST` | `/api/v1/voice/transcribe` | Voice transcription endpoint | Implemented (stub/check) |
| `POST` | `/api/v1/chat` | Conversational weather intelligence endpoint | Implemented |
| `POST` | `/api/v1/agriculture/advisory` | Crop-stage weather advisory (`crops.json`) | Implemented |
| `GET` | `/api/v1/alerts` | Active verified weather alerts | Implemented |
| `GET` | `/api/v1/alerts/nearby` | Geospatial alerts near lat/lon | Implemented |
| `GET` | `/api/v1/sources` | Provider & warning source health/status | Implemented |
| `GET` | `/api/v1/alerts/stream` | Server-Sent Events (SSE) live alert stream | Implemented |
| `WS` | `/api/v1/realtime` | WebSocket subscriptions (`weather_update`, `alerts_update`) | Implemented |

---

## 2. Planned Endpoints (Target WeatherGPT 2.0)

| Method | Path | Description | Priority |
|---|---|---|---|
| `GET` | `/api/v1/weather/history` | Historical weather & YoY comparison (Open-Meteo Archive / NASA POWER) | P0 |
| `GET` | `/api/v1/weather/air-quality` | Dedicated AQI & pollutant breakdown (Open-Meteo CAMS + OpenAQ) | P1 |
| `GET` | `/api/v1/locations/reverse-geocode` | Reverse geocoding from coordinates | P1 |
| `POST` | `/api/v1/assistant/feedback` | User thumbs up/down + accuracy feedback stored in `feedback_records` | P1 |
| `GET` | `/api/v1/assistant/conversations` | Paginated conversation history (authenticated) | P1 |
| `GET` | `/api/v1/assistant/conversations/:id` | Single conversation messages | P1 |
| `GET` | `/api/v1/system/status` | Public sanitized system/provider/model status | P1 |

---

## 3. Standard Response & Provenance Contract

Every weather/AI response includes explicit provenance:
```json
{
  "mode": "live",
  "dataStatus": "LIVE",
  "provider": "open-meteo",
  "retrievedAt": "2026-12-24T00:00:00.000Z",
  "timezone": "Asia/Kolkata",
  "availableVariables": ["temperature_2m", "relative_humidity_2m"],
  "missingVariables": []
}
```
Unavailable numeric fields are **never** replaced with `0`; they are omitted or `null` and listed in `missingVariables`.
