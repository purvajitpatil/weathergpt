# Current state audit

Audited on 2026-12-28 against `master` at `91e4b48`. This replaces the audit of 2026-12-24, which described several
parts as working that did not work when they were run. "Now" describes the `weathergpt-3.0` branch.

## What was checked

Every source folder, the package files, the Python service, all database migrations, the tests, Docker and CI files,
the deployment settings and the interface in a real browser. Each outside service was called.

## Findings and what was done

| Area | Found | Now |
|---|---|---|
| Interface | One large page. TypeScript ran without React types and without strict mode, which hid errors. | 13 pages with their own addresses, strict types, light and dark, keyboard and phone layouts |
| Location | Asked for permission correctly, but same-name places could be picked without asking | Names with several matches always lead to a choice. Denied, timed out, rough and insecure positions each have their own message |
| Weather source | Only Open-Meteo. When it refused calls, the app had nothing | MET Norway takes over. Per-host circuit breaker, retries, request sharing, health counters |
| Data states | Present on the server, not always shown. "LIVE" could stand on old satellite pictures | Shown on every page, including saved copies |
| Forecast days | Time zones were mixed up in places | All times are wall time at the place, tested across zones |
| Database | A migration needed PostGIS or pgvector and stopped every later migration on plain PostgreSQL 16 | Two migrations that run on plain PostgreSQL. The unused ones are in `db/optional` |
| Hazard model | The published accuracy could not be reproduced. The model knew Indian cities only | Replaced by three models trained on 40 cities worldwide, with honest held-out results (see ML.md) |
| Assistant | Answers from one fixed data bundle | 17 tools, sources with each answer, numbers checked against tool results |
| Reference library | Texts for India, some not traceable to a document | 18 entries, each traced to an official publication with address and retrieval date |
| Official warnings | NDMA feed off by default and pointed to an address that did not serve the feed | Reads the live national feed and each CAP document, and matches warnings by their official outline |
| OpenAQ | Adapter not used | Used for nearby stations when a key is set |
| Conversations | Anyone who knew an id could read a chat | Each chat belongs to a signed, anonymous session |
| Notifications | Interface only | Server rules, quiet hours, web push |
| Docker | Started TypeScript sources with a development tool. A second worker service and a volume that hid the models | One application image running the built files, one model image |
| CI | Ran on branches `main` and `develop`, which do not exist, so it never ran | Runs on `master` and on every pull request |

## Not in the repository

There is no licence file. Until the owner adds one, others have no right to reuse the code.
