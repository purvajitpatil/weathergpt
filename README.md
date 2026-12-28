# WeatherGPT

Weather, air quality, official warnings and maps for any place on Earth, with an assistant that shows where its answers
come from. Version 3.0.

![Overview](screenshots/overview.png)

| World map | Rain radar |
|---|---|
| ![World map with temperatures](screenshots/map.png) | ![Radar over Europe](screenshots/radar.png) |
| **Assistant** | **Official warnings** |
| ![Assistant](screenshots/assistant.png) | ![Warnings for Jaipur](screenshots/alerts.png) |

WeatherGPT is not an official warning service. In an emergency, follow your local authorities.

## What it does

- Finds your position when you ask it to, or any place by name or coordinates
- Hourly and daily forecasts, three weather models side by side, up to a year of history
- World map and globe with temperature, rain, clouds, wind, humidity, pressure and air quality, plus radar and satellite
- Official warnings (India at present; others through their CAP feed) and disaster events worldwide
- Assistant in 8 languages, typed or spoken, which looks up every number and names its sources
- Weather along a trip, for a crop, for an activity, or for several places at once
- Notifications with quiet hours, and saved copies when you are offline

Missing values are shown as missing, model values are called estimates, and old data is never called live.

## Start

Needs Node 22.12 or later. No key is required.

```bash
npm install
npm run dev          # http://localhost:3000
```

Settings are explained in [.env.example](.env.example). PostgreSQL, Redis, the hazard models and a language model are
optional in development.

## Documents

| | |
|---|---|
| [Final report](docs/FINAL_REPORT.md) | What works, test results, limits, next steps |
| [Architecture](docs/GLOBAL_WEATHER_ARCHITECTURE.md) | How it fits together |
| [API](docs/API.md) | Endpoints |
| [Deployment](docs/DEPLOYMENT.md) | Running it, rollback, monitoring |
| [Testing](docs/TESTING.md) | Tests and what they cover |
| [Outside services](docs/API_PROVIDER_MATRIX.md) | Keys, limits and terms |
| [Hazard models](docs/ML.md) | Data, results and limits |
| [Security and privacy](docs/SECURITY_REVIEW.md) | Controls and stored data |
| [Audit](docs/CURRENT_STATE_AUDIT.md), [gaps](docs/FEATURE_GAP_ANALYSIS.md), [roadmap](docs/IMPLEMENTATION_ROADMAP.md), [open-source research](docs/OPEN_SOURCE_RESEARCH.md) | Records of the 3.0 upgrade |

## Data credits

[Open-Meteo](https://open-meteo.com/) and [MET Norway](https://api.met.no/) (CC BY 4.0), NASA POWER and NASA GIBS,
RainViewer, OpenStreetMap contributors (ODbL), OpenFreeMap, OSRM, NDMA SACHET, GDACS, OpenAQ.

RainViewer and the free Open-Meteo tier do not allow commercial use.
