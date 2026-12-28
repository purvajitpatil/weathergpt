# Security and privacy review

Reviewed on 2026-12-28. `npm audit` reported no known vulnerabilities on that day. This was a review by the developer,
not an outside penetration test.

## Fixed in this version

| Problem | Fix |
|---|---|
| Anyone could read a chat whose id they knew | Chats belong to a session; every read checks it |
| A client could choose its own session id | The server creates random ids and signs them (HMAC-SHA256) |
| Production could start with a default signing secret | It refuses to start without 32 characters |
| `X-Forwarded-For` was always believed, so rate limits could be avoided | `TRUST_PROXY` says how many proxies to believe; the default is none |
| No content security policy | Scripts only from the app itself; map hosts are listed one by one |
| Any website could call the API | Other origins need `CORS_ORIGINS` |

## Controls

- **Input.** Every endpoint checks its input with a schema. SQL uses parameters only.
- **Secrets.** Read from the environment on the server. The only value sent to the browser is the public push key.
  `.env.example` holds no values.
- **Cross-site requests.** Sessions travel in a header, not in a cookie, so another site cannot use them.
- **Rate limits.** Per address for the API, with lower limits for chat and new sessions. If the cache is down, requests
  are allowed.
- **Admin.** One endpoint, closed unless `ADMIN_API_KEY` is set, compared in constant time.
- **Outgoing calls.** Hosts are fixed in the code or by the operator. Links inside a warning feed are followed only on the
  feed's own host over HTTPS. XML with its own entity definitions is rejected.
- **Assistant.** Questions and documents are treated as untrusted. A language model can only call read-only tools with
  checked arguments. Its text is used only if every number in it came from a tool; otherwise fixed sentences are used.
- **Push.** Subscriptions must point to an HTTPS address of a known push service.

## Personal data

| Data | Where | How long |
|---|---|---|
| Settings, saved and recent places | The browser | Until the person removes them |
| Saved answers for offline use | The browser | 7 days, or until places are forgotten |
| Device position | Rounded to about 100 m, sent to load weather, not stored with a session | |
| Chats, notification rules, push addresses | PostgreSQL, under an anonymous id | `RETENTION_DAYS` (90), or until "Delete all my data" |
| Request logs | Endpoint, status and duration; no coordinates and no questions | Set by the host |

Weather services receive the coordinates and the server's address, not the visitor's. Map and picture tiles are loaded
by the browser directly, so those hosts see the visitor's address. Voice input uses the browser's own service, which may
send audio to the browser's maker; the app says so.

## Checked on the public site, 28 December 2026

- HTTPS only, with the security headers above on pages and answers. Server files, source maps and settings are not
  published. Admin and private endpoints answer 401 without a key or session.
- An invented `X-Forwarded-For` sent through the website does not change who is counted. Somebody who calls the server's own
  address could invent one, so the address that connects has a second limit of 1,800 requests a minute.
- `/.well-known/security.txt` names the repository's issues page as contact. Those are public: turn on private vulnerability
  reporting in the GitHub settings and name that address instead.
- The hosts, Vercel and Render, see visitors' internet addresses, as every web host does.
- Free plans have no protection by us against a large flood of requests beyond what the hosts provide.

## Left to the operator

- HTTPS with a certificate, database backups, and rotation of keys.
- The session token is in local storage. Code injected into the page could read it; the content security policy is the
  main protection.
- There are no accounts, so a lost browser cannot be signed out from elsewhere. Changing `SESSION_SECRET` ends all sessions.
- Dependencies should be checked regularly. CI fails on a high-severity problem in production packages.
