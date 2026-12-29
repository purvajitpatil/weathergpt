# Testing

```bash
npm run lint          # types
npm test              # unit and integration
npm run test:coverage # the same, and fails below the floor
npm run build && npx playwright install chromium && npm run test:e2e
npm run test:ml       # needs ml/requirements-train.txt
npm run test:ai       # needs ai/requirements.txt and pytest
```

The tests that use PostgreSQL and Redis are skipped unless `TEST_DATABASE_URL` and `TEST_REDIS_URL` are set. Use an
empty database: the tests write to it.

| File | What it covers |
|---|---|
| `backend.unit`, `globalUpgrade.unit` | Adapters, missing values, states, times, places, warnings, risk, farming |
| `copilot`, `ai_rag` | Tools, clarifying questions, invented numbers, prompt injection, reference search, 8 languages |
| `providers` | IMD's direct feed, MET Norway, rivers, sea, stations, disasters, air quality indices, outdoor advice, trips, start-up checks; all with fixed answers |
| `imd.severity`, `outage`, `realtime` | Warning colours, failing sources, live updates |
| `integration`, `services.integration`, `notifications` | API over HTTP, sessions and ownership, PostgreSQL, Redis, quiet hours, push |
| `frontend.unit` | Units, times, colours, translations, places in the browser |
| `e2e/journey` | The twelve steps from first visit to a remembered favourite, in Chromium |
| `e2e/states` | Location refused, unavailable, timed out, rough; every source down; offline; names of controls and overflow on all pages at phone width in Tamil |
| `agents` | Tool permissions, run tokens, approvals, monitoring rules, leases, notices that are told once, number check |
| `hosting` | Free plans only, no secrets in configuration files |
| `e2e/agents` | Browser, server and the real Python AI service together, with a stand-in for the model |
| `ai/tests` | Both model protocols, streaming, retries, limits, missing key, graph, continuing after a stop |
| `ml/test_ml.py` | Leakage rules, features, registry checksums, gates, rollback, service |
| `ml/test_hazards.py` | Model answers, missing inputs, withheld numbers, key check |

## Coverage

CI fails below these floors. They count lines that the unit and integration tests run, not what the browser tests reach.

| Part | Counted | Floor |
|---|---|---|
| Server (`src/server`, `shared`) | Everything; needs PostgreSQL and Redis | 74 % of lines, 59 % of branches |
| AI service (`ai/`) | Everything | 90 % |
| Model services (`ml/`) | What the services run. Download and training scripts are left out | 75 % |

The pages in `src/views` have no number: only the browser tests and `frontend.unit` cover them.

The browser job needs Python with `ai/requirements.txt`; name another interpreter with `PYTHON`.
The browser tests use the production build with fixed provider answers (`tests/e2e/fixture-providers.cjs`), so they
give the same result every day and call no outside service. Live services were checked by hand; see
API_PROVIDER_MATRIX.md.

Not tested: other browsers than Chromium, screen readers with real users, load.
