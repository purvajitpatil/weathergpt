# Testing

```bash
npm run lint          # types
npm test              # unit and integration
npm run build && npx playwright install chromium && npm run test:e2e
npm run test:ml       # needs ml/requirements-train.txt
```

The six tests that use PostgreSQL and Redis are skipped unless `TEST_DATABASE_URL` and `TEST_REDIS_URL` are set. Use an
empty database: the tests write to it.

| File | What it covers |
|---|---|
| `backend.unit`, `globalUpgrade.unit` | Adapters, missing values, states, times, places, warnings, risk, farming |
| `copilot`, `ai_rag` | Tools, clarifying questions, invented numbers, prompt injection, reference search, 8 languages |
| `imd.severity`, `outage`, `realtime` | Warning colours, failing sources, live updates |
| `integration`, `services.integration`, `notifications` | API over HTTP, sessions and ownership, PostgreSQL, Redis, quiet hours, push |
| `frontend.unit` | Units, times, colours, translations, places in the browser |
| `e2e/journey` | The twelve steps from first visit to a remembered favourite, in Chromium |
| `e2e/states` | Location refused, unavailable, timed out, rough; every source down; offline; names of controls and overflow on 13 pages at phone width in Tamil |
| `ml/test_hazards.py` | Model answers, missing inputs, withheld numbers, key check |

The browser tests use the production build with fixed provider answers (`tests/e2e/fixture-providers.cjs`), so they
give the same result every day and call no outside service. Live services were checked by hand; see
API_PROVIDER_MATRIX.md.

Not tested: other browsers than Chromium, screen readers with real users, load.
