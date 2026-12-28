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

## Version 4.0: language model, agents, trained models

| Risk | Control | Test |
|---|---|---|
| The model, or text it read, tries to do more than allowed | Node checks the scope in a signed token that lasts ten minutes and names one session and one execution | `agents` |
| The model changes something by itself | It can only propose. Approval is a separate call that needs the person's session | `agents`, `e2e/agents` |
| Instructions hidden in a question, a document or a warning | Known patterns are refused; tool results are marked as data; there is no tool that opens an address or runs code | `ai_rag`, `agents` |
| Invented numbers, warnings, doses or promises of safety | Each sentence is checked before it is shown and removed if it fails | `agents` |
| Somebody reads another person's watches or executions | Every query names the session | `agents`, `services.integration` |
| Somebody uses up the free model requests | Limits per day for everybody, per session and per address, and per minute | `agents` |
| Somebody calls the AI or model service directly | A shared key, compared in constant time. The AI service lets nobody in when no key is set | `ai/tests`, `ml/test_ml.py` |
| Somebody starts the background checks | A token signed by GitHub for this repository, branch and workflow type, or a secret | `agents` |
| A changed model file | SHA-256 checksums are checked at loading; models are XGBoost files, not pickles | `ml/test_ml.py` |
| Keys in logs, code or the browser | Keys only in the environment. The change was searched for keys before it was published | `hosting` |

Remaining risks:

- On free hosting the AI service and the backend share one database user, because the plan has one. The code of the AI service
  only touches its checkpoint tables, but the database does not enforce it.
- Pattern checks do not find every injection. The limits on what a tool may do are the real protection.
- The number check finds invented numbers, not every wrong statement. Sources are shown so that answers can be checked.
- The Groq key was once sent through a chat. The owner should replace it.

## Personal data

| Data | Where | How long |
|---|---|---|
| Settings, saved and recent places | The browser | Until the person removes them |
| Saved answers for offline use | The browser | 7 days, or until places are forgotten |
| Device position | Rounded to about 100 m, sent to load weather, not stored with a session | |
| Chats, notification rules, push addresses | PostgreSQL, under an anonymous id | `RETENTION_DAYS` (90), or until "Delete all my data" |
| Questions to the AI model, with place and weather data | Sent to the model's host (Groq by default). [It does not keep them by default](https://console.groq.com/docs/your-data.md) but may log them for up to 30 days to investigate errors or abuse | Terms of the host |
| Watches, executions, approvals, named places | PostgreSQL, under the anonymous id | As chats; executions of the schedule 14 days |
| State of an answer in progress | PostgreSQL | Until the answer is done, at most two days |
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
