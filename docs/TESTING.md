# WeatherGPT Testing

## Commands

```bash
npm test           # Run all tests (Vitest) — 8 files, 85 tests as of 2026-12-24
npm run test:watch # Watch mode
npm run lint       # TypeScript typecheck (tsc --noEmit)
npm run build      # Vite build + esbuild server bundle
```

## Test Suites

| File | Focus |
|---|---|
| `backend.unit.test.ts` | Query understanding, risk scoring, safety validator, agriculture engine, evidence chain |
| `integration.test.ts` | Engine pipeline in DEMO mode: greeting without weather data, deterministic heavy-rain answer, demo mislabel rejection, agriculture advisory |
| `globalUpgrade.unit.test.ts` | Data-state logic (`LIVE/STALE/PARTIAL/UNAVAILABLE/DEMO`), Open-Meteo null preservation + model forwarding, Nominatim fallback + `placeQueryVariants`, timezone lookup, OSRM, map layers, defensive `mapChatToStructured`, `mapAqi` location |
| `outage.test.ts` | Outage honesty: provider 500/malformed JSON, missing-input multi-hazard risk, LLM failure fallback, API error paths |
| `ai_rag.test.ts`, `imd.severity.test.ts`, `realtime.test.ts`, `validatorV2.test.ts` | RAG, IMD severity mapping, realtime hub, safety validator v2 |

## Environment

Unit/integration tests run with `DEMO_MODE=on`/mocked fetch for deterministic results. No network, Redis, or PostgreSQL required.

## CI

GitHub Actions workflow (`.github/workflows/ci.yml`):
1. `npm ci`
2. `npm run lint`
3. `npm test` (DEMO_MODE=on)
4. `npm run build`

## Not Automatically Tested

- Live provider network calls (verified manually via HTTP probes; see `API_PROVIDER_MATRIX.md`)
- Redis/PostgreSQL persistence (not available in this environment; in-memory fallback in use)
- Live ML service round-trip (`ml/serve.py` verified manually: `/health`, `/risk/predict`, and `/api/v1/risk?location=…` reporting `modelVersion: xgb-rain-real-20260901`)
- Frontend component/browser tests (verified manually via headless Chrome against the built bundle)

## Manual Verification

```bash
# Start server
DEMO_MODE=on npm run dev

# Health
curl http://localhost:3000/api/v1/health
curl http://localhost:3000/api/v1/ready

# Weather
curl "http://localhost:3000/api/v1/weather?location=Pune"

# Chat
curl -X POST http://localhost:3000/api/v1/chat \
  -H "Content-Type: application/json" \
  -d '{"query":"Will it rain in Pune tomorrow?","location":"Pune"}'
```
