# API

Base path `/api/v1`. Answers are `{ "data": …, "meta": { "mode", "retrievedAt" } }`. Errors are
`{ "error": { "code", "message", "requestId" } }`.

A place is given as `?lat=&lon=` or `?location=name`. A name that fits several places gives `409` with the candidates.
In a request body a place is a name or `{ "latitude", "longitude", "name"? }`.
Weather answers carry `dataStatus` (LIVE, STALE, PARTIAL, UNAVAILABLE, DEMO) and `sources`. A missing value is absent or
`null`, never zero. When a source fails and nothing is left to show, the status is `503`.

| Method and path | Purpose |
|---|---|
| `GET /locations/search?q=&lang=` | Places by name or coordinates |
| `GET /locations/reverse-geocode?lat=&lon=`, `GET /location/current?lat=&lon=` | Name, region, time zone and elevation of a position |
| `GET /weather` (also `/weather/by-coordinates`) | Everything for one place |
| `GET /weather/current`, `/forecast`, `/hourly`, `/daily` (all under `/weather`) | Parts of it |
| `GET /weather/air-quality` | Model index and, with a key, nearby stations |
| `GET /weather/history?range=&source=` | `yesterday`, `7d`, `30d`, `90d`, `1y`; `auto`, `open-meteo`, `nasa-power` |
| `GET /weather/compare` | ECMWF, GFS and ICON side by side |
| `GET /weather/marine`, `/weather/flood` | Sea state, river discharge |
| `GET /weather/nearby?radiusKm=` | Points around a place |
| `GET /weather/outdoor?activity=` | How suitable the weather is |
| `GET /weather/global` | Large cities |
| `POST /weather/compare-locations` | `{ locations: [2 to 5 places] }` |
| `GET /map/layers`, `GET /map/grid?west=&south=&east=&north=&layer=weather or air` | Radar and satellite pictures, grid values |
| `GET /alerts`, `/alerts/nearby`, `/alerts/outlines`, `/alerts/stream` | Official warnings; the last is a server-sent event stream |
| `GET /hazards?radiusKm=` | Disaster events (GDACS). Not local warnings |
| `GET /risk/analyze` | Rule and model risk with reasons |
| `POST /travel/analyze` | `{ from, to, mode?, departure? }`, up to six days ahead |
| `GET /agriculture/crops`, `POST /agriculture/analyze` | `{ crop, stage?, soil?, location, irrigationAvailable? }` |
| `POST /assistant/chat` | `{ query, location?, language?, conversationId?, units? }`. Rule-based answer |
| `GET /agents/status` | Is a language model connected, which one, when watches were last checked |
| `POST /ml/<model>` | `{ location }`. A trained model: `rain-risk`, `heavy-rain-risk`, `wind-risk`, `temperature-correction`, `forecast-confidence`, `anomaly-detection` |
| `GET /ml/models`, `/ml/models/:id`, `/ml/health` | Model cards with test results, state of the model service |
| `GET /health`, `/ready`, `/system/status`, `/providers/health`, `/sources`, `/metrics`, `/metrics/prometheus` | Operation |

## With a session

`POST /auth/session` returns an anonymous token. Send it as `Authorization: Bearer …`. `DELETE /auth/session` deletes
everything stored under it.

| Method and path | Purpose |
|---|---|
| `GET /assistant/conversations`, `/assistant/conversations/:id` | Your earlier chats |
| `POST /assistant/stream` | Same input. Answer of the language model as server-sent events: progress, checked sentences, sources |
| `GET /agents/overview`, `GET /agents/executions/:id` | Watches, proposals and executions |
| `POST /agents/executions/:id/resume` | Continue an execution that was interrupted |
| `POST /agents/tasks`, `PUT` and `DELETE /agents/tasks/:id`, `POST /agents/tasks/:id/check` | Watches |
| `POST /agents/approvals/:id` | Approve or refuse a proposal of the assistant |
| `GET`, `PUT` and `DELETE /agents/profile` | Named places and preferences |
| `POST /assistant/feedback` | `{ messageId, rating: "up" or "down", comment? }` |
| `GET /notifications` | Rules, notices, settings |
| `POST /notifications/rules`, `DELETE /notifications/rules/:id` | Rule types: `rain`, `heat`, `aqi`, `warning`, `trip` |
| `PUT /notifications/settings` | Quiet hours, time zone, language |
| `POST /notifications/read`, `POST` and `DELETE /notifications/push` | Mark as read, push subscription |

`/internal/...` is for the AI service and the schedule only and answers 401 to anybody else.

`GET /admin/overview` needs `ADMIN_API_KEY`. `WebSocket /api/v1/realtime` sends `alerts_update` when warnings change.
Limits: 180 requests a minute per address, 20 for chat and new sessions; `X-RateLimit-*` headers show what is left.
Older paths (`/chat`, `/agriculture/advisory`, `/location/search`, `GET /travel/route`) still work.
