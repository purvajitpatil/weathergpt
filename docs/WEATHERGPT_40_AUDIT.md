# WeatherGPT 4.0: audit before the work

Audited on 2026-12-28 at commit `002ed59` (version 3.0, `master`, running in production). Branch: `feature/weathergpt-4.0`.
The working tree was clean, so there were no local changes to keep.

## Baseline

| Check | Result before any change |
|---|---|
| `npm run lint` | No errors |
| `npm test`, with PostgreSQL and Redis | 122 passed, 0 failed, 0 skipped |
| `npm run build` | Succeeds |
| `npm run test:e2e` (Chromium) | 21 passed |
| `npm run test:ml` | 8 passed |
| CI on `master` | Green |
| `https://weathergpt-api-wrcm.onrender.com/api/v1/ready` | 200, database and Redis answering, `llmAvailable: false` |

There were no failures before the work.

## What exists and is kept

| Area | State in 3.0 | Decision for 4.0 |
|---|---|---|
| Interface | React 19, Tailwind 4, MapLibre, 13 pages, 8 languages, offline mode | Keep, regroup the navigation, one set of design tokens |
| API | Express, Zod validation, signed anonymous sessions, rate limits | Keep and extend |
| Weather | Open-Meteo, then MET Norway, with cache, circuit breaker, provenance and freshness states | Keep |
| Air, sea, rivers, history, routes, events | One adapter per service | Keep |
| Official warnings | NDMA SACHET (India), other CAP feeds by setting | Keep. No source covers the rest of the world |
| Assistant | 17 typed tools, number check, injection filter, rule-based answers | Keep the tools and checks, put a real model and a durable graph in front |
| Notifications | Rules every five minutes inside the web process | Keep the rules, add durable monitoring tasks |
| Database | `conversations`, `messages`, `session_items`, `warnings`, `ml_predictions` and others | Reuse. Add tables only for tasks, executions, approvals, notification events and the model registry |
| Reference library | 18 checked entries, keyword search | Keep, extend, measure whether vectors would help |

## Gaps against the 4.0 brief

| # | Finding | Severity |
|---|---|---|
| 1 | **No language model answers.** The gateway exists but no key was ever set, so every answer came from fixed sentences. The interface said so, but it is not an AI assistant | High |
| 2 | If a model fails, the 3.0 assistant falls back to fixed sentences without an error. The brief asks for a clear configuration error instead | High |
| 3 | No streaming, no token or cost record, no daily budget | Medium |
| 4 | No agent state: a question that is interrupted is lost, nothing can wait for an approval | High |
| 5 | Notification rules live in the web process. On the free host it sleeps after 15 minutes, so **nothing is checked while nobody visits** | High |
| 6 | The hazard models see only the weather *now*, not a forecast. They were trained on reanalysis instead of station measurements. The heavy rain model has no skill in unseen cities and is withheld | High |
| 7 | No comparison with the forecast itself was made for these models, so their value over the forecast was unknown | High |
| 8 | No model registry, no rollback, model files are overwritten by training | Medium |
| 9 | No forecast error, uncertainty or anomaly model | Medium |
| 10 | 13 pages in one list; the assistant is eighth | Medium |
| 11 | The free PostgreSQL database on Render is deleted on **27 January 2027** | High |
| 12 | Open-Meteo refuses Render's shared address on many days; then there is no rain probability | Medium |
| 13 | No licence file in the repository | Owner's decision |

## Limits that come from outside

- Hosting is free by the owner's decision. Render gives 750 instance hours a month to **all** services of the workspace
  together, services sleep after 15 minutes, and there is no free background worker.
- The owner chose a free open-source language model instead of the paid OpenAI API. The code supports both.
- Open-Meteo (free tier), RainViewer and Vercel Hobby exclude commercial use.
