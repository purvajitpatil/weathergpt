# Implementation record

State on 2026-12-28, branch `weathergpt-3.0`.

| Phase | Done | Outstanding |
|---|---|---|
| 0 Audit | Repository, live services, tests, database, interface | |
| 1 Location | Device position, search, saved places, privacy controls | |
| 2 Weather engine | Two providers, states, caching, circuit breaker | Live check of Open-Meteo forecasts from the production address |
| 3 World map | Flat map and globe, 7 value layers, place panel | |
| 4 Forecast and history | Charts with tables, 3 models side by side, up to a year of history | |
| 5 Air, radar, satellite, hazards | All, each with source and time | OpenAQ key; warning feeds of other countries |
| 6 Assistant | 17 tools, sources, 18 reference entries | Try it with a real language model key |
| 7 Hazard models | Three models with held-out tests, drivers and limits | Retrain yearly |
| 8 Trips and farming | Both, plus outdoor advice | Review by an agronomist |
| 9 Notifications and languages | Rules, quiet hours, push, 8 languages, voice | Review by native speakers |
| 10 Security, tests, deployment | Security review, tests, images, CI, guides | Build the images, deploy, check the running system |

The last item is why version 3.0 is not finished by its own acceptance criteria. See FINAL_REPORT.md.
