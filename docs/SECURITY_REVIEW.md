# WeatherGPT 3.0 — Security Review

## 1. Verified controls in code

- **Security headers middleware** (`api.ts`): `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `X-XSS-Protection: 1; mode=block`, `Referrer-Policy: strict-origin-when-cross-origin`, `X-Powered-By` removed.
- **CORS allowlist**: `CORS_ORIGINS` list; wildcard only when explicitly configured empty (review for production).
- **Rate limiting**: per-IP fixed-window counter via cache (`RATE_LIMIT_MAX_PER_WINDOW` / `RATE_LIMIT_WINDOW_MS`), fails open on cache failure (availability trade-off); headers `X-RateLimit-Limit` / `X-RateLimit-Remaining`.
- **Auth & RBAC**: HMAC-SHA256 signed session tokens (`SESSION_SECRET`), `timingSafeEqual` comparison for `ADMIN_API_KEY`, `/api/v1/admin/*` protected by `requireAdmin`; verified in tests (401 without token, 403 with user token, 200 with admin token).
- **Request validation**: Zod schemas for chat, advisory, feedback, history range/source, coordinates (`lat` ∈ [-90, 90], `lon` ∈ [-180, 180]), travel `from`/`to`, language regex in location search/reverse. Error responses use sanitized codes/messages (no stack traces).
- **SSRF / injection surface (new endpoints)**:
  - `/locations/search` and `/travel/route` pass user text to fixed provider base URLs (Open-Meteo / Nominatim / OSRM) — no user-supplied host/URL is fetched.
  - `/map/layers` fetches only the hard-coded RainViewer metadata URL.
  - `@photostructure/tz-lookup` is pure JS (no native code execution/build scripts) and operates on validated numeric coordinates.
- **Prompt safety**: `safetyValidator`, `promptGuard`, evidence wrapping, and deterministic fallback exist from v2.4; the LLM only receives structured evidence and never official-warning authority.
- **Secrets**: provider keys remain server-side (`.env.example` only holds placeholders). `.env` should not be committed.

## 2. Privacy & data-state honesty

- Geolocation is requested only after an explicit user click ("Use my current location"); no background `watchPosition`.
- Saved location/favorites live in browser `localStorage` only; coordinates are only sent to our own API to resolve weather.
- External providers receive coordinates as required to return weather/geocoding; attribution and provider URLs are exposed in provenance.
- Every weather response now carries `dataStatus` and `componentStatus`. Missing measurements are never zero-filled (`OpenMeteoProvider.finite()` guard + frontend mappers). Demo fixtures are always labeled `DEMO`.
- `/weather/compare`, `/map/layers`, `/travel/route` return explicit `UNAVAILABLE`/503 instead of fabricated results when providers fail or DEMO mode is active.

## 3. Risks & recommended hardening (not yet implemented)

1. **Nominatim rate policy**: public instance requires ≤1 request/second and a valid identifying User-Agent. Current mitigation is 24h cache + global API rate limit; add a dedicated outbound queue/throttle and cache-first lookup for production.
2. **OSRM public demo server**: best-effort, no SLA and not intended for production load. Self-host OSRM for scale and to avoid dependency on a shared community server.
3. **MapLibre remote styles/tiles**: the browser fetches third-party tile hosts (OpenFreeMap, MapLibre demo tiles, RainViewer, NASA GIBS). Add a strict Content-Security-Policy for production that allowlists only these hosts (`img-src`, `connect-src`, `style-src` considerations for MapLibre WebGL/blob workers).
4. **Rate limiter identifies client by `X-Forwarded-For` first hop** — only trust this header behind a controlled reverse proxy; otherwise clients can spoof it. Configure trust proxy explicitly.
5. **CORS default**: ensure `CORS_ORIGINS` is non-empty in production so only the real frontend origin receives CORS headers.
6. **Error logging**: warnings log provider error messages and location label; avoid logging secrets or raw tokens. `.env` should be excluded from version control and builds.
7. **Build warning**: `.env` contained `NODE_ENV=production`; sanitize environment files used at build time.
8. **No automated security scanning** (dependency audit / SAST / Playwright E2E) was executed in this pass beyond `tsc`, Vitest, and production build.

## 4. Test coverage related to security/consistency
- Existing integration/unit tests cover auth/RBAC, rate-limit presence, safety validator, risk engine, query understanding, agriculture engine, and evidence service.
- New tests (`tests/globalUpgrade.unit.test.ts`, 15 tests) cover: honest data states (LIVE/STALE/PARTIAL/UNAVAILABLE/DEMO), null preservation from provider, model forwarding, geocoding language/count/timezone/postal code, OSRM success/failure without fabrication, and map metadata UNAVAILABLE behavior.
