# WeatherGPT 4.0: architecture

```mermaid
flowchart LR
  B[Browser<br/>React] -->|HTTPS, server-sent events| N[Node API<br/>sessions, tools, policy]
  N -->|signed run token| A[AI service<br/>FastAPI, LangGraph]
  A -->|tool calls with the run token| N
  A -->|Responses API| L[Language model<br/>Groq, OpenAI, Cloudflare or Ollama]
  N --> M[ML service<br/>FastAPI, XGBoost]
  M --> G[NOAA GFS<br/>public bucket]
  N --> W[Weather, air, warning,<br/>map and place services]
  N --> P[(PostgreSQL<br/>chats, tasks, executions)]
  A --> P2[(PostgreSQL<br/>graph checkpoints)]
  K[Worker] --> P
  K --> W
  S[Schedule<br/>GitHub Actions] -->|every 30 minutes| K
  N --> R[(Redis<br/>cache, limits)]
```

## Who does what

| Part | Path | Owns |
|---|---|---|
| Node API | `src/server` | Sessions, permissions, every weather tool, monitoring tasks, notifications, storage |
| AI service | `ai/` | Talking to the model, the graph, its checkpoints. Has no weather adapters and no access to the application's tables |
| ML service | `ml/` | Reading GFS, features, inference, the model registry |
| Worker | `src/server/agent/worker.ts` | Claims due tasks from PostgreSQL and runs them. Inside the web process or as its own process (`worker.ts`) |
| Research | `research/` | Aurora, GraphCast and GenCast. Never called by the product |

## Decisions

1. **The tools stay in Node.** The adapters, caches and provenance are there and tested. The AI service receives tool
   schemas and asks Node to run a tool. This also makes Node the only place that decides what is allowed.
2. **The model is never the authority.** For each question Node signs a token that names the session, the place, the
   execution and the allowed tools, valid for ten minutes. A tool call without it is refused. A tool that changes
   something also needs an approval row that only the person can create, through the public API.
3. **One graph, specialist nodes.** Eight specialists share one graph. A specialist is a set of tools and
   instructions, not a service.
4. **Rules before the model.** Language, intent, place and dates are found by the existing rules. The model picks tools
   and writes the answer. Monitoring checks never call a model. This keeps a question at about two model requests.
5. **Every sentence is checked before it is shown.** Node holds each streamed sentence until its numbers have been
   found in the tool results. A sentence that fails is removed, and the answer says so.
6. **PostgreSQL is the queue.** Tasks are claimed with `FOR UPDATE SKIP LOCKED` and a lease. Redis holds only what may
   be lost.
7. **Models are trained on what the service will see.** Training and inference read the same fields of the same NOAA GFS
   files with the same code (`ml/gfs.py`). Labels are station measurements, not reanalysis.
8. **No change of base technology.** React, Express, FastAPI, PostgreSQL and Redis stay.

## Failure behaviour

| What fails | What the person sees |
|---|---|
| No model key | "The AI model is not configured", and an offer of the rule-based summary, labelled as such |
| Model limit reached | The limit and when it resets, same offer |
| AI service down or asleep | "The AI service is starting" or an error. Weather pages are not affected |
| ML service down, model withdrawn, place outside its coverage | "Unavailable" with the reason. Never a number |
| Process stops during an answer | The execution continues from its last checkpoint at the next start |
| Process stops during a monitoring check | The lease ends and another run takes the task; the notice key prevents a second message |
