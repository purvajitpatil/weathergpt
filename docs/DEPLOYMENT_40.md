# Deploying version 4.0

What changes against [DEPLOYMENT.md](DEPLOYMENT.md), which still holds for the rest. A push to `master` deploys: Vercel at
once, Render after the checks have passed. Everything runs on free plans.

| Part | Host | New in 4.0 |
|---|---|---|
| Website | Vercel | New interface |
| `weathergpt-api` | Render | Agents, monitoring, the tick for the schedule |
| `weathergpt-ai` | Render | **New service**: LangGraph and the language model |
| `weathergpt-hazards` | Render | Six trained models and the registry |
| Checks while nobody visits | GitHub Actions | **New**: `.github/workflows/schedule.yml` |

## Steps

1. Checks on the pull request are green. They also build all images and start the whole system.
2. `GROQ_API_KEY` is set on `weathergpt-api`. The blueprint passes it on to `weathergpt-ai`.
3. Merge. Render reads `render.yaml`, creates `weathergpt-ai` and generates its shared key.
4. Migration `006_agents.sql` runs at start. It only adds tables.
5. Go through "Check after a release".

## A database that lasts

Render deletes the free database on **27 January 2027**. A free [Neon](https://neon.com/pricing) project does not expire:

1. Copy the **direct** connection string, without `-pooler` in the host name. Leases need a session that stays the same.
2. Enter it on `weathergpt-api` as `DURABLE_DATABASE_URL`. At the next start the backend creates the tables there and copies
   what the old database holds, once.
3. The blueprint passes it on to `weathergpt-ai`, so that agents can continue after a restart.
4. Check `/api/v1/ready` and that an old chat is still there. Keep the old database until then.

To go back, remove the variable. What was written in the meantime stays in the new database.

## Free hours

Render gives 750 hours a month for all free services together. The schedule wakes the backend for about 15 minutes twice an
hour, which is about 365 hours. The AI and model services wake only for questions. **Do not add a service that keeps them
awake**, or the account runs out of hours and everything stops until the next month.

## Check after a release

```bash
API=https://weathergpt-api-wrcm.onrender.com/api/v1
curl $API/ready                 # database and cache answer
curl $API/agents/status         # "configured": true, the model, the last monitoring pass
curl $API/ml/health             # loaded versions and the forecast run
```

1. Ask a question: the answer names the model and its sources.
2. Create a watch, approve it, press "Check now", and find the result under "My Agents".
3. Actions tab: "Scheduled checks" succeeds, also when started by hand.

## Going back

- **Everything:** Vercel "Instant Rollback" and Render "Rollback" to the previous deploy. 3.0 runs on the newer database.
- **Only the language model:** remove `AI_SERVICE_URL` on `weathergpt-api`. The rule-based assistant stays.
- **One trained model:** `python registry.py rollback` or `withdraw`, see [MODEL_REGISTRY.md](MODEL_REGISTRY.md).
- **Schedule:** disable the workflow in the Actions tab.

## One server with Docker

`docker compose up -d --build --wait` now also needs `AI_SERVICE_KEY` in `.env`. It starts a worker that runs all the time, so
this setup, unlike the free one, checks watches without depending on a schedule.
