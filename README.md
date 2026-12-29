# WeatherGPT

**Weather, air quality, official warnings and maps for any place on Earth, with an AI assistant that shows its sources and agents that watch the weather for you.**

[![CI](https://github.com/purvajitpatil/weathergpt/actions/workflows/ci.yml/badge.svg?branch=master)](https://github.com/purvajitpatil/weathergpt/actions/workflows/ci.yml)
![Version 4.0](https://img.shields.io/badge/version-4.0-1b64be)
![Node 22](https://img.shields.io/badge/node-%E2%89%A5%2022.12-3c873a)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6)

![Overview for Pune](screenshots/overview.png)

> WeatherGPT is not an official warning service. In an emergency, follow your local authorities.

**Contents:** [Screens](#screens) · [Features](#features) · [Quick start](#quick-start) · [Settings](#settings) ·
[How it works](#how-it-works) · [Assistant](#assistant) · [Languages](#languages-and-voice) ·
[Agents](#agents) · [Trained models](#trained-models) · [Farming](#farming) · [Data sources](#data-sources) · [API](#api) ·
[Project structure](#project-structure) · [Testing](#testing) · [Deployment](#deployment) ·
[Security and privacy](#security-and-privacy) · [Limits](#known-limits) · [Documents](#documents) · [Licence](#licence-and-credits)

**Open the app: https://weathergpt-azure-mu.vercel.app**

## Screens

| World map | Intelligence |
|---|---|
| ![Weather map with temperatures over India](screenshots/map.png) | ![Risk levels and trained models for Pune](screenshots/intelligence.png) |
| **Assistant** | **Official warnings** |
| ![Assistant answering a question about a walk](screenshots/assistant.png) | ![Alerts page for Pune](screenshots/alerts.png) |

<img src="screenshots/mobile-hindi-dark.png" alt="Phone view in Hindi, dark theme" width="260">

## Features

| Area | What you get |
|---|---|
| **Places** | Your position when you ask for it, or any place by name or coordinates. Same-name places are listed, never guessed. Recent, saved and default places |
| **Forecast** | Now, the next hours and 7 days, as charts and tables. ECMWF, GFS and ICON side by side with how far they disagree. Up to a year of history |
| **World map** | Flat map or globe. Temperature, rain, clouds, wind, humidity, pressure and air quality. Radar for the past two hours, NASA satellite pictures, warning areas, disaster events. Click anywhere for the weather there |
| **Air quality** | US AQI and six pollutants from a model. Measured values from nearby stations with a free OpenAQ key |
| **Warnings** | Official warnings with issuer, area, times, instructions and a link to the original. Disaster events worldwide, kept apart from warnings |
| **AI assistant** | An open language model (gpt-oss) with 27 weather tools. Ask in 8 languages, typed or spoken. Every number is looked up, and the sources are listed |
| **My Agents** | "Tell me if rain is likely in Pune tomorrow evening": the app shows the exact terms, you approve, it checks in the background |
| **Trained models** | Rain, heavy rain, strong wind, temperature correction, confidence and unusual temperatures, tested against the forecast at stations they had never seen |
| **Decisions** | Weather along a trip at the time you pass, field advice for 8 crops, the best time for sport or a walk, up to five places compared |
| **Notifications** | Rain, heat, air quality, warnings and trips, with your own limits and quiet hours |
| **Everywhere** | Phone and desktop, light and dark, installable, keyboard use. Without a connection you see saved copies with their time |

### What the app promises

1. A missing value is shown as missing, never as zero.
2. Every answer has a state: **LIVE**, **STALE**, **PARTIAL**, **UNAVAILABLE** or **DEMO**. Example data appears only if you turn it on.
3. A model value is called an estimate, not a measurement.
4. "No warnings" is said only when every source for that place was checked.
5. An official warning, a disaster event and a risk score are three different things and look different.
6. Your place comes from you or your device after you agree. It is never guessed from your internet address.

## Quick start

You need [Git](https://git-scm.com/) and [Node.js](https://nodejs.org/) 22.12 or later. No key, database or account is required.

```bash
git clone https://github.com/purvajitpatil/weathergpt
cd weathergpt
npm install
npm run dev
```

Open http://localhost:3000.

| Command | Does |
|---|---|
| `npm run dev` | Starts the app for development |
| `npm run build` | Builds the production version into `dist/` (the website itself in `dist/web/`) |
| `npm start` | Runs the production version. Needs `NODE_ENV=production` and `SESSION_SECRET` |
| `npm run lint` | Checks types |
| `npm test` | Runs unit and integration tests |
| `npm run test:e2e` | Runs the browser tests (build first) |
| `npm run test:ml`, `npm run test:ai` | Run the Python tests of the models and of the AI service |
| `npm run migrate` | Applies database migrations. The app also does this when it starts |

To see the app with fixed example data, marked DEMO everywhere, set `WEATHERGPT_DEMO_MODE=on` in `.env`.

## Settings

Copy `.env.example` to `.env`. Every setting is explained there; these matter most.

| Setting | Needed for | Without it |
|---|---|---|
| `SESSION_SECRET` | Production, at least 32 characters | The app does not start in production |
| `DATABASE_URL` | Keeping chats and notification rules | They last until the app stops |
| `REDIS_URL` | A cache shared by several processes | A cache in memory |
| `OPENAQ_API_KEY` | Air quality from measuring stations (free key) | Model values only |
| `AI_SERVICE_URL`, `AI_SERVICE_KEY`, and a model key such as `GROQ_API_KEY` (free) on the AI service | The AI assistant and creating agents by asking | Rule-based answers, labelled as such |
| `ML_INFERENCE_URL` | Trained models | Rules only |
| `DURABLE_DATABASE_URL` | A lasting database when the first one expires | `DATABASE_URL` is used |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | Push notifications (`npx web-push generate-vapid-keys`) | Notices inside the app |
| `CAP_FEEDS` | Official warnings of more countries | India only |
| `OPEN_METEO_API_KEY` | Commercial use of Open-Meteo | The free, non-commercial tier |

Keys stay on the server. Never commit `.env`.

## How it works

```mermaid
flowchart LR
  B[Browser<br/>React, MapLibre, service worker] -->|REST, WebSocket| A[Application<br/>Node, Express]
  B -->|map and picture tiles| T[OpenFreeMap, RainViewer, NASA GIBS]
  A --> C[(Redis cache)]
  A --> P[(PostgreSQL)]
  A --> M[Model service<br/>FastAPI, XGBoost]
  M --> N[NOAA GFS forecast]
  A --> W[Weather<br/>Open-Meteo, then MET Norway]
  A --> O[Warnings and events<br/>NDMA SACHET, CAP feeds, GDACS]
  A --> G[Places and routes<br/>Open-Meteo, Nominatim, OSRM]
  A <-->|tools, signed run token| I[AI service<br/>FastAPI, LangGraph]
  I --> L[Language model<br/>gpt-oss on Groq, or another]
  S[Schedule] --> A
```

One process serves the interface and the API and checks warnings every five minutes. Each outside service has its own
adapter. If a service fails, the app retries, then rests it for a while and uses the next one. If nothing is left, it
says "Unavailable".

| Part | Built with |
|---|---|
| Interface | React 19, TypeScript, Tailwind CSS 4, Vite 6, MapLibre GL 5 |
| Server | Node 22, Express 4, Zod, WebSocket |
| Storage | PostgreSQL 16, Redis 7 |
| Models | Python 3.13, FastAPI, XGBoost |
| AI service | Python 3.13, FastAPI, LangGraph, OpenAI SDK |
| Tests | Vitest, Playwright, pytest |

More in [Architecture](docs/WEATHERGPT_40_ARCHITECTURE.md).

## Assistant

1. Rules work out the place, the time and the topic. If a name fits several places, it asks you.
2. A specialist (weather, travel, farming, air, risk, disasters, model comparison or personal) calls its tools. The model
   may ask for more.
3. The answer appears sentence by sentence. A sentence with a number that no tool returned is removed, and the answer says so.

Without a model, or when its free limit is reached, the app says so and offers a rule-based summary, labelled as such.
More: [Language model](docs/LLM_INTEGRATION.md).

Things to try:

- Will it rain tomorrow in Mumbai?
- उद्या पुण्यात पाऊस पडेल का?
- Kal Nashik mein baarish hogi kya?
- Compare Mumbai and London
- Should I irrigate my soybean in Pune?
- Are there any weather warnings for Pune?
- Plan a three-day trip from Pune to Goa
- Tell me if the chance of rain in Pune goes above 60% tomorrow evening

## Agents

The assistant can only propose a watch. It starts when you approve its exact terms, and every check is listed under
My Agents. No language model takes part in a check. On the free hosting a schedule wakes the server about twice an hour and
can be late, so do not rely on it for safety. More: [Agents](docs/AGENTIC_WORKFLOWS.md).

## Languages and voice

English, Hindi, Marathi, Tamil, Telugu, Bengali, Gujarati and Kannada, for the interface and for the assistant.
Mixed questions in Latin letters work for common words. Voice input and reading aloud use the browser's own speech
functions, so support depends on your browser. The translations have not been checked by native speakers;
corrections in `src/locales/` are welcome.

## Trained models

Six models learned from archived NOAA forecasts and station measurements. The numbers are for stations and months they never saw.

| Model | Result | Against |
|---|---|---|
| Rain in 24 hours | Brier skill +0.072, ROC AUC 0.901 | The same forecast, calibrated |
| Heavy rain in 24 hours | Brier skill +0.022, many false alarms | The same forecast, calibrated |
| Strong wind in 24 hours | Brier skill +0.073, ROC AUC 0.892 | The same forecast, calibrated |
| Temperature correction | Mean error 1.77 °C instead of 2.01 °C | GFS at the height of the place |
| Confidence | The 80% interval held 80.6% of measurements | |
| Unusual temperature | 3.0% of days flagged, large shifts found in 77 to 83% | |

A model goes live only if it beats the forecast and the climatology. An estimate is never shown as an official warning.

```bash
pip install -r ml/requirements.txt
cd ml && uvicorn service:app --port 8001      # set ML_INFERENCE_URL=http://localhost:8001
```

[Data](docs/ML_DATA_PIPELINE.md) · [Results and limits](docs/ML_MODEL_EVALUATION.md) · [Registry](docs/MODEL_REGISTRY.md) ·
[Study of Aurora, GraphCast and GenCast](research/README.md)

## Farming

Advice for soybean, cotton, wheat, rice, sugarcane, onion, maize and pulses, by growth stage: irrigation, spraying,
harvest, heat, wind and heavy rain, each with its reason. It comes from fixed rules, not from a language model. It is
decision support, never names products or doses, and has not been reviewed by an agronomist.

## Data sources

| Data | Source | Key |
|---|---|---|
| Weather and forecast | [Open-Meteo](https://open-meteo.com/), then [MET Norway](https://api.met.no/) | No |
| Air quality model, sea, rivers, elevation | [Open-Meteo](https://open-meteo.com/) | No |
| Air quality stations | [OpenAQ](https://openaq.org/) | Free key |
| History | Open-Meteo archive, [NASA POWER](https://power.larc.nasa.gov/) | No |
| Radar | [RainViewer](https://www.rainviewer.com/) | No |
| Satellite pictures | [NASA GIBS](https://nasa-gibs.github.io/gibs-api-docs/) | No |
| Official warnings | [NDMA SACHET](https://sachet.ndma.gov.in/) for India, other CAP feeds by setting | No |
| Disaster events | [GDACS](https://www.gdacs.org/) | No |
| Places, map, routes | Open-Meteo, [OpenStreetMap](https://www.openstreetmap.org/copyright), [OpenFreeMap](https://openfreemap.org/), [OSRM](https://project-osrm.org/) | No |

**Commercial use:** RainViewer allows personal and educational use only, and the free Open-Meteo tier is
non-commercial. Terms, limits and what was tested live: [Outside services](docs/API_PROVIDER_MATRIX.md).

## API

Everything the interface shows is available under `/api/v1`.

```bash
curl "http://localhost:3000/api/v1/weather?location=Pune"
curl "http://localhost:3000/api/v1/alerts?lat=18.52&lon=73.86"
curl -X POST http://localhost:3000/api/v1/assistant/chat \
  -H "Content-Type: application/json" \
  -d '{"query": "Will it rain tomorrow in Mumbai?"}'
```

| Endpoint | Returns |
|---|---|
| `GET /weather`, `/weather/forecast`, `/weather/history`, `/weather/compare` | Weather for one place |
| `GET /weather/air-quality`, `/weather/marine`, `/weather/flood` | Air, sea, rivers |
| `GET /locations/search?q=` | Places worldwide |
| `GET /map/layers`, `/map/grid` | Map data |
| `GET /alerts`, `/hazards` | Official warnings, disaster events |
| `POST /travel/analyze`, `/agriculture/analyze`, `/assistant/chat` | Trip, farm and assistant answers |
| `GET /health`, `/ready`, `/providers/health`, `/metrics/prometheus` | Operation |

Weather answers carry `dataStatus` and `sources`. A name that fits several places gives status 409 with the candidates.
Full reference: [API](docs/API.md).

## Project structure

```
server.ts               start-up
src/views, components   pages and shared parts of the interface
src/lib, src/locales    settings, formatting, texts in 8 languages
src/server/routes       endpoints
src/server/providers    one adapter per outside service
src/server/services     places, warnings, map, trips, farming, notifications
src/server/assistant    question understanding, tools, answers
src/server/agent        agent tools, permissions, monitoring, worker
src/server/rag          library of official publications
db/migrations           database
ai/                     AI service: language model and agent graph
ml/                     training, model registry, model service
research/               study of global AI weather models, not used by the app
public/                 icons, manifest, service worker
tests/                  unit, integration and browser tests
docs/                   documents
```

## Testing

```bash
npm run lint && npm test
npm run build && npx playwright install chromium && npm run test:e2e
pip install -r ml/requirements-train.txt && npm run test:ml
pip install -r ai/requirements.txt pytest && npm run test:ai
```

The browser tests go through the whole journey, from allowing the location to a favourite that is still there after a
reload, and cover refused permissions, failing sources, offline use and phone width. They use fixed provider answers, so
they need no outside service. Tests that need PostgreSQL and Redis are skipped unless you name them; see
[Testing](docs/TESTING.md). CI runs everything, builds the Docker images, and fails when line coverage falls below 74 % for
the server, 90 % for the AI service or 75 % for the model services.

## Deployment

```bash
cp .env.production.example .env    # fill in SESSION_SECRET, POSTGRES_PASSWORD, AI_SERVICE_KEY and OUTBOUND_USER_AGENT
docker compose up -d --build --wait
```

This starts the app, a worker, the AI service, the model service, PostgreSQL and Redis. Put a proxy with HTTPS in front, because browsers share a
location only over HTTPS. The host must keep a process running. Other hosts, migrations, backups, rollback and
monitoring: [Deployment](docs/DEPLOYMENT.md) and [what is new in 4.0](docs/DEPLOYMENT_40.md).

The public app runs on free plans of Vercel (website), Render (server, AI service, models, cache) and Neon (database). After
a quiet period the first visit takes about a minute. The app may not be used commercially on these plans.

## Security and privacy

- No account. Settings and places stay in your browser; the position is rounded to about 100 metres.
- Chats and notification rules are kept under an anonymous id and deleted after 90 days, or at once from the settings page.
- Signed sessions, checked input, rate limits, a content security policy, and no keys in the browser.

Details: [Security and privacy](docs/SECURITY_REVIEW.md).

## Known limits

- Official warnings are connected for India only.
- Station air quality, IMD's direct feed and real push messages were tested with stand-ins, not live.
- Radar covers only countries that share their data, and there is no radar forecast.
- MET Norway, which takes over when Open-Meteo fails, gives no rain probability for most of the world.

The full list is in the [implementation report](docs/IMPLEMENTATION_REPORT.md).

## Documents

| Document | Content |
|---|---|
| [Implementation report](docs/IMPLEMENTATION_REPORT.md) | What is done in 4.0, tests, limits |
| [Architecture](docs/WEATHERGPT_40_ARCHITECTURE.md) | How it fits together ([3.0](docs/GLOBAL_WEATHER_ARCHITECTURE.md)) |
| [Language model](docs/LLM_INTEGRATION.md) · [Agents](docs/AGENTIC_WORKFLOWS.md) | Providers, limits, permissions, monitoring |
| [Training data](docs/ML_DATA_PIPELINE.md) · [Evaluation](docs/ML_MODEL_EVALUATION.md) · [Registry](docs/MODEL_REGISTRY.md) | The trained models |
| [Licences](docs/THIRD_PARTY_LICENSE_AUDIT.md) | Software, data and models |
| [API](docs/API.md) | All endpoints |
| [Deployment](docs/DEPLOYMENT.md) | Hosting, database, rollback, monitoring |
| [Testing](docs/TESTING.md) | What is tested and what is not |
| [Outside services](docs/API_PROVIDER_MATRIX.md) | Keys, limits, terms |
| [Security and privacy](docs/SECURITY_REVIEW.md) | Controls and stored data |
| [4.0 audit](docs/WEATHERGPT_40_AUDIT.md) · [4.0 plan](docs/WEATHERGPT_40_IMPLEMENTATION_PLAN.md) | Before the work |
| [Final report](docs/FINAL_REPORT.md) · [3.0 models](docs/ML.md) · [Audit](docs/CURRENT_STATE_AUDIT.md) · [Gaps](docs/FEATURE_GAP_ANALYSIS.md) · [Roadmap](docs/IMPLEMENTATION_ROADMAP.md) · [Open-source research](docs/OPEN_SOURCE_RESEARCH.md) | Records of the 3.0 upgrade |
| [Archive](docs/archive/README.md) | Documents from version 2, including the Smart India Hackathon material |

## Contributing

1. Create a branch.
2. Make the change with a test.
3. Run `npm run lint`, `npm test` and the browser tests.
4. Open a pull request.

If you add a data source, state its terms in [Outside services](docs/API_PROVIDER_MATRIX.md) and keep the
[promises](#what-the-app-promises) above.

## Licence and credits

A prototype for the Smart India Hackathon. The code is under the [MIT licence](LICENSE). The weather
data, maps and outside services keep their own terms, and several free plans are for non-commercial use only; see
[Licences](docs/THIRD_PARTY_LICENSE_AUDIT.md).

Weather data by [Open-Meteo](https://open-meteo.com/) and [MET Norway](https://api.met.no/) (CC BY 4.0). Map data ©
OpenStreetMap contributors (ODbL), map by OpenFreeMap. Satellite pictures and history by NASA. Radar by RainViewer.
Warnings by NDMA, disaster events by GDACS, station data by OpenAQ and its data owners.
