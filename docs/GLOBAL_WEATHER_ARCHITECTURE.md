# Architecture

```mermaid
flowchart LR
  B[Browser<br/>React, MapLibre, service worker] -->|/api/v1, WebSocket| A[Application<br/>Node, Express]
  B -->|map and picture tiles| T[OpenFreeMap, RainViewer, NASA GIBS]
  A --> R[(Redis<br/>shared cache)]
  A --> P[(PostgreSQL<br/>chats, rules, warnings)]
  A --> M[Hazard models<br/>FastAPI, XGBoost]
  A --> W[Weather: Open-Meteo, then MET Norway]
  A --> O[Warnings: NDMA SACHET, other CAP feeds<br/>Events: GDACS]
  A --> G[Places: Open-Meteo, Nominatim<br/>Routes: OSRM]
  A -.optional.-> L[Language model]
```

Redis, PostgreSQL, the hazard models and the language model are optional in development. Without them the app uses
memory, rules and fixed sentences, and says so.

## Where things are

| Path | Content |
|---|---|
| `server.ts`, `src/server/app.ts` | Start-up, shutdown, security headers |
| `src/server/routes/` | Endpoints |
| `src/server/engine.ts` | Collects the data for one place |
| `src/server/providers/` | One adapter per outside service |
| `src/server/services/` | Places, warnings, map, trips, farming, notifications, data states |
| `src/server/assistant/` | Question understanding, tools, answer writing |
| `src/server/utils/http.ts` | Retries, circuit breaker and health for every outgoing call |
| `src/server/jobs.ts` | Warnings every 5 minutes, notifications, deletion of old data |
| `src/views/`, `src/components/`, `src/lib/` | Interface |
| `src/locales/` | Interface texts |
| `ml/` | Training, model files and the model service |

## Rules the code keeps

1. A missing value stays missing. It is never replaced by zero.
2. Every answer has a state: LIVE, STALE, PARTIAL, UNAVAILABLE or DEMO. DEMO appears only with `WEATHERGPT_DEMO_MODE=on`.
3. Weather from a model is called a model estimate, never a measurement.
4. "No warnings" is said only when every source for the place was checked in the last 30 minutes.
5. A disaster event, a hazard score and an official warning are three different things and look different.
6. Expired warnings are dropped on the server and again in the browser, because a saved copy can outlive one.
7. The place comes from the person or from their device after they agreed. Never from the internet address.

## One request

`GET /api/v1/weather?lat=…&lon=…` resolves the place (cached 24 hours), then loads current weather, forecast and air
quality side by side. Identical requests in flight are shared. Cache keys contain the provider, coordinates, variables
and range. A failed part makes the answer PARTIAL; the rest is still sent. Active warnings are matched by their official
outline where there is one, otherwise by district and state names.

## Several server processes

Warnings are kept per process. Notifications and data deletion use PostgreSQL locks so that only one process does them.
Rate limits are shared through Redis.
