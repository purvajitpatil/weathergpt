# WeatherGPT 4.0: implementation report

State of 28 December 2026. The last section says what is **not** done.

## Result by phase

| Phase | State | Evidence |
|---|---|---|
| 1 Audit | Done | [Audit](WEATHERGPT_40_AUDIT.md), [architecture](WEATHERGPT_40_ARCHITECTURE.md), [plan](WEATHERGPT_40_IMPLEMENTATION_PLAN.md), [licences](THIRD_PARTY_LICENSE_AUDIT.md) |
| 2 Interface | Done | Nine main pages, 8 languages, light and dark, phone and desktop |
| 3 Language model | Done. The real model (gpt-oss-120b on Groq) answers on the public site | [LLM_INTEGRATION.md](LLM_INTEGRATION.md) |
| 4 LangGraph | Done, state in PostgreSQL | [AGENTIC_WORKFLOWS.md](AGENTIC_WORKFLOWS.md) |
| 5 Tools and evidence check | Done, 27 tools | `src/server/agent/tools.ts` |
| 6 Monitoring | Done | As phase 4 |
| 7 Training data | Done, real forecasts and measurements | [ML_DATA_PIPELINE.md](ML_DATA_PIPELINE.md) |
| 8 Trained models | Six models, all passed their gate | [ML_MODEL_EVALUATION.md](ML_MODEL_EVALUATION.md) |
| 9 Registry and model service | Done | [MODEL_REGISTRY.md](MODEL_REGISTRY.md) |
| 10 Research on Aurora, GraphCast, GenCast | Done as a study of published forecasts. The models were not run | [research/README.md](../research/README.md) |
| 11 Knowledge search | Extended and measured. A vector database was not needed: 23 of 24 new questions found by words alone (16 before) | `tests/ai_rag.test.ts` |
| 12 Deployment | Live since 28 December 2026, with a database that does not expire (Neon) | [DEPLOYMENT_40.md](DEPLOYMENT_40.md) |

## Checks

| Command | Result |
|---|---|
| `npm run lint` | No errors |
| `npm test`, with PostgreSQL and Redis | 188 passed (122 before) |
| `npm run build` | Succeeds |
| `npm run test:e2e` (Chromium) | 33 passed (21 before), four of them through the real Python AI service with a stand-in model |
| `npm run test:ml` | 28 passed (8 before) |
| `npm run test:ai` | 30 passed (new) |
| `npm audit --omit=dev` | No known vulnerabilities |

No test was deleted or switched off.

### On the public site, 28 December 2026

| What | Result |
|---|---|
| Real language model through the website | Questions in English and Hindi about rain, a walk and a trip were answered with tool data, in about 5 to 15 seconds with all services awake |
| A watch asked for in a sentence | Proposed with exact terms, started after approval, checked against a fresh forecast. Another session could not touch it |
| Trained models | All six loaded, predictions from the GFS run of the same day |
| GitHub schedule | Accepted by its signed token, by hand and once by itself (29 December, 04:58 UTC). Warnings, rules and watches checked |
| Move to Neon | Tables created on PostgreSQL 18 and the old chats, runs and watches copied; an earlier chat and a running watch were still there |
| Private endpoints without a key or session | Refused with 401 |
| Open-Meteo | Refused our server's shared address. MET Norway answered, so the comparison of forecast models was unavailable |

The live test found mistakes, now fixed:

- "Pune goes above" was read as a place, and trip times were given to the model in UTC.
- A rain amount was shown as a chance of rain, and rain questions did not ask our own rain model.
- Shortly after midnight in India the model could give the wrong date for "tomorrow".
- After 15 quiet minutes the assistant and the trained models did not wake up. Render does not start a sleeping free service
  for a request from another Render service. The website now starts them from outside ([how](DEPLOYMENT_40.md#services-that-sleep)).

## Set up

```bash
npm ci && npm run dev                                                        # website and backend, port 3000
pip install -r ml/requirements.txt && cd ml && uvicorn service:app --port 8001
pip install -r ai/requirements.txt && cd ai && uvicorn service:app --port 8002
```

| Backend | AI service |
|---|---|
| `ML_INFERENCE_URL=http://localhost:8001` | `AGENT_API_URL=http://localhost:3000/api/v1/internal` |
| `AI_SERVICE_URL=http://localhost:8002`, `AI_SERVICE_KEY` | The same `AI_SERVICE_KEY`, and `GROQ_API_KEY` or another provider |

Every variable is explained in `.env.example`. Migrations run at start (`npm run migrate` runs them alone); 4.0 adds
`006_agents.sql`, which only creates tables. Everything at once: `docker compose up -d --build --wait`.

## Known limits

- **Free hosting.** Services sleep after 15 minutes; the first question after a pause can take a minute or more. Checks of
  watches depend on GitHub's schedule. In its first
  eleven and a half hours GitHub started it by itself **only once** instead of about 23 times. That one run woke the sleeping
  server and checked the watches. Otherwise they are checked when somebody opens the site. Do not rely on it for safety.
- **Language model.** The free plan allows about 100 requests a day for all visitors together. After that the rule-based
  assistant answers and says so.
- **Database.** Neon's free plan holds 1 GB and makes no backups of its own beyond a short history. Export what must not be lost.
- **Models.** They cover 6 to 60 hours. The heavy rain model is only slightly better than the forecast and gives many false
  alarms. The 2025 test set was looked at several times; 2022 is the untouched check.
- **Rules, not models:** heat, travel, outdoor and farm assessments. There is no data on outcomes.
- Official warnings are connected for India only.
- The translations were not checked by native speakers.
- Browser tests ran in Chromium only. No load test and no outside penetration test were made.
- Non-commercial use only, because of Open-Meteo's free plan, RainViewer and Vercel Hobby. The code itself is under the MIT licence.
