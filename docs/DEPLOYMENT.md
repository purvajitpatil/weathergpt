# Deployment

Nothing in this repository is known to be deployed. The images have not been built yet either: the development machine
had no Docker. What was checked is the same file layout with production packages and settings, started with PostgreSQL and
Redis. CI builds and starts the images for every pull request and on `master`.

## What you need

- PostgreSQL 16, Redis 7 and HTTPS. Browsers share a location only over HTTPS.
- A host that keeps a process running. WebSockets, warnings and notifications do not work on a host that starts a
  function per request.
- Outgoing HTTPS to the hosts in API_PROVIDER_MATRIX.md.

## One server with Docker

```bash
cp .env.production.example .env      # fill in SESSION_SECRET, POSTGRES_PASSWORD and OUTBOUND_USER_AGENT
docker compose up -d --build --wait
curl http://localhost:3000/api/v1/ready
```

Compose sets the database and Redis addresses itself. The application listens on 127.0.0.1 only; put a reverse proxy
with a certificate in front, pass WebSocket upgrades, and keep `TRUST_PROXY=1`.

## A hosting service

Create a managed PostgreSQL and Redis, one service from `Dockerfile` and, if wanted, a private one from
`ml/Dockerfile.ml`. Enter the values from `.env.production.example`. Health check: `/api/v1/ready`. `railway.json` holds
this for Railway.

Interface on another host: serve `dist/` there, send `/api/` to the application, and pass WebSockets if you can; without
them warnings refresh every few minutes. `vercel.json` does this, but the backend address in it has not been verified.
**Check it before you use it.**

## Database

Migrations run at start-up. To run them before a release: `npm run migrate`, or `node dist/migrate.cjs` in the image.
They only add tables and columns. Files that were applied are listed in `schema_migrations`.

Daily backup and restore test:

```bash
pg_dump --format=custom "$DATABASE_URL" > weathergpt-$(date +%F).dump
pg_restore --clean --if-exists --dbname "$TEST_RESTORE_URL" weathergpt-YYYY-MM-DD.dump
```

Redis holds only a cache and needs no backup.

## After each release

1. `/api/v1/ready` answers 200 with `"mode":"live"`.
2. The settings page lists the sources as answering.
3. A place shows "Live", the map shows values, and the radar shows a time from the last half hour.
4. Alerts for a place in India say when they were checked.
5. On a phone: allow the location, then switch to flight mode and reload. The page must say "Saved copy".

## Rollback

1. Start the previous image again. Migrations only add, so it runs on the newer database.
2. Restore the database only if data was damaged; everything since the backup is lost.
3. Browsers fetch the page fresh when online, so no action is needed for the interface.

If a source misbehaves, a setting is quicker: `GDACS_ENABLED=false`, `NDMA_SACHET_ENABLED=false`, `LLM_PROVIDER=none`.

## Monitoring

Prometheus reads `/api/v1/metrics/prometheus`. Logs are one JSON object per line.

| Watch | Alarm when |
|---|---|
| `/api/v1/ready` | Not 200 for 2 minutes |
| `weathergpt_dependency_up` | 0 for `database` or `cache` |
| `weathergpt_http_errors_total` | More than 1% of requests for 10 minutes |
| `weathergpt_http_latency_ms{quantile="0.95"}` | Above 5000 |
| Log message `Alert ingestion failed` | More than 6 in 30 minutes: warnings are now shown as not checked |
| Log message `Provider host rested` | Often for one host: a limit is reached |
