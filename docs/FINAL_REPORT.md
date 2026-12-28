# WeatherGPT 3.0: final report

2026-12-28. Developed on the branch `weathergpt-3.0`. The software is built, tested and online:
https://weathergpt-azure-mu.vercel.app. **One criterion is only partly met: air quality from measuring stations needs an
OpenAQ key.**

## Acceptance test

| # | Criterion | Result | Evidence |
|---|---|---|---|
| 1 | Allow location and see weather there | Pass | Browser journey, steps 2 to 4 |
| 2 | Refuse and still search | Pass | `e2e/states`, permission refused |
| 3 | International search is right | Pass | Live search; two Londons lead to a choice (journey step 8) |
| 4 | World map | Pass | Journey step 6; looked at with live data |
| 5 | Select another place on the map | Pass | Journey step 7 |
| 6 | Valid times and units | Pass | Unit tests across time zones |
| 7 | AQI from actual measurements | **Partial** | The index comes from the CAMS model and says so. Stations need an OpenAQ key and were tested with recorded answers only |
| 8 | Genuine radar and satellite pictures with credit | Pass | Live RainViewer and NASA GIBS, each with its own time |
| 9 | Official warnings sourced and separate | Pass | Live NDMA feed. Only India is covered |
| 10 | Assistant uses tools and evidence | Pass | Copilot tests, journey step 9. A real language model was not tried |
| 11 | Model origin and limits shown | Pass | ML.md, model card, risk view |
| 12 | Missing is never zero | Pass | Unit tests; every source down in the browser |
| 13 | Offline and old data are obvious | Pass | `e2e/states`, offline reload |
| 14 | Phone and desktop | Pass | 13 pages at 360 px, screenshots at 1280 px |
| 15 | Tests pass | Pass | Below |
| 16 | Production build | Pass | `npm run build` |
| 17 | Security review documented | Pass | SECURITY_REVIEW.md |
| 18 | Deployment verified | Pass | Checked on 28 December 2026 on the public address: location, live weather, map, radar, warnings, history, assistant, offline copy, security headers. Free plans have limits, see DEPLOYMENT.md |

## Tests run

| Suite | Result |
|---|---|
| Types (`tsc`, strict) | No errors |
| Unit and integration, with PostgreSQL 16 and Redis 7 | 115 passed, 0 skipped |
| Browser (Chromium) | 20 passed |
| Hazard models | 8 passed |
| `npm audit` | 0 known vulnerabilities |

## What is new

Device location and worldwide search; two weather providers; a world map with globe, seven value layers, radar,
satellite pictures, warning outlines and disaster events; charts, model comparison and history; an assistant with
17 tools that names its sources; three hazard models with honest test results; trip, farm and outdoor advice;
notifications with quiet hours; 8 languages and voice; offline use; private chats. FEATURE_GAP_ANALYSIS.md lists each
item with what is missing.

**Files.** `git diff --stat 91e4b48 weathergpt-3.0` lists them. Most removed lines are old training data, unused modules
and the former single-page interface. Older documents moved to `docs/archive`.

**Dependencies.** Added: `fast-xml-parser`, `web-push`, `ws`, `@playwright/test` and type packages. Removed:
`@google/genai`, `bullmq`, `pgvector`, `motion`, `autoprefixer`.

**New settings.** `OPEN_METEO_API_KEY`, `OPENAQ_API_KEY`, `OSRM_URL`, `GDACS_ENABLED`, `CAP_FEEDS`, `IMD_DISTRICT_IDS`,
`VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, `RETENTION_DAYS`, `TRUST_PROXY`, `OUTBOUND_USER_AGENT`,
`SESSION_SECRET` (now required in production). `.env.example` explains all of them.

## Services that need credentials

OpenAQ (free), Hugging Face or Gemini (optional), Open-Meteo (commercial use), IMD (approval of the server's address),
push keys (you create them yourself).

## Licences to watch

- RainViewer allows personal and educational use only. A commercial product needs another radar source.
- Open-Meteo's free tier is for non-commercial use.
- Credits for OpenStreetMap, Open-Meteo, MET Norway, NASA, GDACS and RainViewer must stay visible.
- The repository has no licence file.

## Known limits

- Official warnings cover India only. Elsewhere the app says that no source is connected.
- Open-Meteo refused forecast and history calls from the development address (its limit is per address), so with live
  data the app was seen running on MET Norway. Open-Meteo forecasts were tested with recorded answers.
- Translations were not checked by native speakers, and some notes from the server appear in English.
- Farm thresholds were not reviewed by an agronomist.
- Three reference repositories from the brief could not be opened and were not reviewed.
- Not tested: load, browsers other than Chromium, a real push message, a real language model.

## Next actions

1. Get a free OpenAQ key and enter it on Render as `OPENAQ_API_KEY`. That settles criterion 7.
2. Before 27 January 2027: replace the free database, or accept that chats and notification rules are no longer kept.
3. If wanted: a language model key, and push keys (you create them yourself).
4. Choose a licence. Without one, others may not reuse the code.
