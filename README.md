# WeatherGPT

**Weather, air quality, official warnings and maps for any place on Earth, with an assistant that shows where its answers come from.**

[![CI](https://github.com/purvajitpatil/weathergpt/actions/workflows/ci.yml/badge.svg?branch=master)](https://github.com/purvajitpatil/weathergpt/actions/workflows/ci.yml)
![Version 3.0](https://img.shields.io/badge/version-3.0-1b64be)
![Node 22](https://img.shields.io/badge/node-%E2%89%A5%2022.12-3c873a)
![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6)

![Overview for Pune](screenshots/overview.png)

> WeatherGPT is not an official warning service. In an emergency, follow your local authorities.

**Contents:** [Screens](#screens) · [Features](#features) · [Quick start](#quick-start) · [Settings](#settings) ·
[How it works](#how-it-works) · [Assistant](#assistant) · [Languages](#languages-and-voice) ·
[Hazard models](#hazard-models) · [Farming](#farming) · [Data sources](#data-sources) · [API](#api) ·
[Project structure](#project-structure) · [Testing](#testing) · [Deployment](#deployment) ·
[Security and privacy](#security-and-privacy) · [Limits](#known-limits) · [Documents](#documents) · [Licence](#licence-and-credits)

**Open the app: https://weathergpt-azure-mu.vercel.app**

## Screens

| World map | Rain radar |
|---|---|
| ![World map with temperatures over Europe](screenshots/map.png) | ![Rain radar over Europe in the dark theme](screenshots/radar.png) |
| **Assistant** | **Official warnings** |
| ![Assistant answering a question about rain](screenshots/assistant.png) | ![Official warning for Jaipur](screenshots/alerts.png) |

<img src="screenshots/mobile-hindi-dark.png" alt="Phone view in Hindi, dark theme" width="260">

## Features

| Area | What you get |
|---|---|
| **Places** | Your position when you ask for it, or any place by name or coordinates. Same-name places are listed, never guessed. Recent, saved and default places |
| **Forecast** | Now, the next hours and 7 days, as charts and tables. ECMWF, GFS and ICON side by side with how far they disagree. Up to a year of history |
| **World map** | Flat map or globe. Temperature, rain, clouds, wind, humidity, pressure and air quality. Radar for the past two hours, NASA satellite pictures, warning areas, disaster events. Click anywhere for the weather there |
| **Air quality** | US AQI and six pollutants from a model. Measured values from nearby stations with a free OpenAQ key |
| **Warnings** | Official warnings with issuer, area, times, instructions and a link to the original. Disaster events worldwide, kept apart from warnings |
| **Assistant** | Ask in 8 languages, typed or spoken. Every number is looked up, and the sources are listed |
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
| `HF_API_KEY` or `GEMINI_API_KEY` | Answers worded by a language model | Fixed sentences with the same data |
| `ML_INFERENCE_URL` | Hazard models | Rules only |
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
  A --> M[Hazard models<br/>FastAPI, XGBoost]
  A --> W[Weather<br/>Open-Meteo, then MET Norway]
  A --> O[Warnings and events<br/>NDMA SACHET, CAP feeds, GDACS]
  A --> G[Places and routes<br/>Open-Meteo, Nominatim, OSRM]
  A -.optional.-> L[Language model]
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
| Tests | Vitest, Playwright, pytest |

More in [Architecture](docs/GLOBAL_WEATHER_ARCHITECTURE.md).

## Assistant

The assistant answers from 17 tools: current weather, forecasts, history, air quality, warnings, map data, sea, rivers,
comparison, trips, farming, outdoor advice, model agreement, places and a small library of official publications.

1. It works out the place, the time and the topic. If a name fits several places, it asks you.
2. It calls the tools.
3. It writes the answer and lists the sources. A language model's text is used only if every number in it came from a
   tool. Otherwise fixed sentences are used.

Things to try:

- Will it rain tomorrow in Mumbai?
- उद्या पुण्यात पाऊस पडेल का?
- Kal Nashik mein baarish hogi kya?
- Compare Mumbai and London
- Should I irrigate my soybean in Pune?
- Are there any weather warnings for Pune?

## Languages and voice

English, Hindi, Marathi, Tamil, Telugu, Bengali, Gujarati and Kannada, for the interface and for the assistant.
Mixed questions in Latin letters work for common words. Voice input and reading aloud use the browser's own speech
functions, so support depends on your browser. The translations have not been checked by native speakers;
corrections in `src/locales/` are welcome.

## Hazard models

Three models estimate rain (1 mm or more in 6 hours), heavy rain (20 mm or more in 24 hours) and strong wind (39 km/h or
more in 24 hours). They were trained on NASA POWER data for 40 cities worldwide and tested on later months and on cities
they had never seen.

| Model | ROC AUC, later months | ROC AUC, unseen cities | Skill, unseen cities |
|---|---|---|---|
| Rain | 0.910 | 0.851 | 0.24 |
| Heavy rain | 0.886 | 0.801 | 0.02 |
| Strong wind | 0.923 | 0.826 | 0.21 |

Skill compares a model with always giving the average rate: 0 is no better, 1 is perfect. The heavy rain model has
almost none in new cities, so the app withholds its number and says so. A score is never shown as an official warning.

```bash
pip install -r ml/requirements.txt
cd ml && python serve.py          # port 8001; set ML_INFERENCE_URL=http://localhost:8001
```

Data, all results and limits: [Hazard models](docs/ML.md).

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
src/server/rag          library of official publications
db/migrations           database
ml/                     training, model files, model service
public/                 icons, manifest, service worker
tests/                  unit, integration and browser tests
docs/                   documents
```

## Testing

```bash
npm run lint && npm test
npm run build && npx playwright install chromium && npm run test:e2e
pip install -r ml/requirements-train.txt && npm run test:ml
```

The browser tests go through the whole journey, from allowing the location to a favourite that is still there after a
reload, and cover refused permissions, failing sources, offline use and phone width. They use fixed provider answers, so
they need no outside service. Tests that need PostgreSQL and Redis are skipped unless you name them; see
[Testing](docs/TESTING.md). CI runs everything and builds the Docker images.

## Deployment

```bash
cp .env.production.example .env    # fill in SESSION_SECRET, POSTGRES_PASSWORD and OUTBOUND_USER_AGENT
docker compose up -d --build --wait
```

This starts the app, the hazard models, PostgreSQL and Redis. Put a proxy with HTTPS in front, because browsers share a
location only over HTTPS. The host must keep a process running. Other hosts, migrations, backups, rollback and
monitoring: [Deployment](docs/DEPLOYMENT.md).

The public app runs on free plans of Vercel (website) and Render (server, database, cache, hazard models). After a quiet
period the first visit takes about a minute. The free database ends on 27 January 2027; the app then goes on without
keeping chats and notification rules. The app may not be used commercially on these plans.

## Security and privacy

- No account. Settings and places stay in your browser; the position is rounded to about 100 metres.
- Chats and notification rules are kept under an anonymous id and deleted after 90 days, or at once from the settings page.
- Signed sessions, checked input, rate limits, a content security policy, and no keys in the browser.

Details: [Security and privacy](docs/SECURITY_REVIEW.md).

## Known limits

- Official warnings are connected for India only.
- Station air quality, answers by a language model, IMD's direct feed and real push messages were tested with stand-ins, not live.
- Radar covers only countries that share their data, and there is no radar forecast.
- MET Norway, which takes over when Open-Meteo fails, gives no rain probability for most of the world.

The full list is in the [final report](docs/FINAL_REPORT.md).

## Documents

| Document | Content |
|---|---|
| [Final report](docs/FINAL_REPORT.md) | Acceptance results, tests, limits, next steps |
| [Architecture](docs/GLOBAL_WEATHER_ARCHITECTURE.md) | How it fits together |
| [API](docs/API.md) | All endpoints |
| [Deployment](docs/DEPLOYMENT.md) | Hosting, database, rollback, monitoring |
| [Testing](docs/TESTING.md) | What is tested and what is not |
| [Outside services](docs/API_PROVIDER_MATRIX.md) | Keys, limits, terms |
| [Hazard models](docs/ML.md) | Data, results, limits |
| [Security and privacy](docs/SECURITY_REVIEW.md) | Controls and stored data |
| [Audit](docs/CURRENT_STATE_AUDIT.md) · [Gaps](docs/FEATURE_GAP_ANALYSIS.md) · [Roadmap](docs/IMPLEMENTATION_ROADMAP.md) · [Open-source research](docs/OPEN_SOURCE_RESEARCH.md) | Records of the 3.0 upgrade |
| [Archive](docs/archive/README.md) | Documents from version 2, including the Smart India Hackathon material |

## Contributing

1. Create a branch.
2. Make the change with a test.
3. Run `npm run lint`, `npm test` and the browser tests.
4. Open a pull request.

If you add a data source, state its terms in [Outside services](docs/API_PROVIDER_MATRIX.md) and keep the
[promises](#what-the-app-promises) above.

## Licence and credits

Private: a prototype for the Smart India Hackathon. There is no open-source licence, so ask the owner before reusing the code.

Weather data by [Open-Meteo](https://open-meteo.com/) and [MET Norway](https://api.met.no/) (CC BY 4.0). Map data ©
OpenStreetMap contributors (ODbL), map by OpenFreeMap. Satellite pictures and history by NASA. Radar by RainViewer.
Warnings by NDMA, disaster events by GDACS, station data by OpenAQ and its data owners.
