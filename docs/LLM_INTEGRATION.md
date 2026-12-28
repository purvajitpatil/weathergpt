# Language model

The assistant uses a real language model through the AI service in `ai/`. If no model is configured or it does not answer,
the interface says so and offers the rule-based summary, labelled as such. It never shows fixed sentences as AI.

## Which model

The owner decided on a free, open model. The default is **gpt-oss-120b** (Apache 2.0) on Groq's free plan.

| Provider | Setting | Interface | Cost |
|---|---|---|---|
| Groq (default) | `GROQ_API_KEY`, `GROQ_MODEL` | Responses API | Free plan |
| OpenAI | `OPENAI_API_KEY`, `OPENAI_MODEL` | Responses API | Paid |
| Cloudflare Workers AI | `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN` | Responses API | Free allowance |
| Ollama | `OLLAMA_BASE_URL`, `OLLAMA_MODEL` | Chat Completions | Own computer |
| Any compatible server | `CUSTOM_LLM_BASE_URL`, `CUSTOM_LLM_MODEL` | Chat Completions | Depends |

All go through the official OpenAI Python SDK (`ai/llm.py`). `LLM_PROVIDER` picks one; empty means the first with a key.
`LLM_FALLBACK_PROVIDERS` names others to try. A fallback is another real model, and the answer names the model that wrote it.

## Settings

| Variable | Default | Meaning |
|---|---|---|
| `AI_SERVICE_URL`, `AI_SERVICE_KEY` | none | Where the backend finds the AI service, and the shared key |
| `LLM_TIMEOUT_SECONDS` | 45 | Longest wait for one request |
| `LLM_MAX_OUTPUT_TOKENS` | 900 | Longest answer |
| `LLM_DAILY_REQUESTS` | 90 | Model requests a day for everybody together. Groq's free plan was reported at 100 |
| `LLM_SESSION_DAILY_QUESTIONS` | 15 | Questions a day for one session |
| `LLM_PRICE_INPUT_PER_MILLION`, `LLM_PRICE_OUTPUT_PER_MILLION` | none | With both set, `/health` and the execution record show a cost |

Keys exist only in the environment of the AI service. The browser never talks to it or to the provider.

## How an answer is made

1. Node checks the session and the limits, stores an execution, and signs a token for this one question.
2. The AI service asks Node to understand the question. Place, dates and topic come from rules, not from the model.
3. The specialist's usual tools run at once. The model may ask for more: at most 3 rounds and 8 calls.
4. The answer streams to Node. Node holds each sentence until its numbers are found in the tool results. Invented numbers,
   promises of safety, doses and warnings that nobody issued are removed, and the answer says that something was removed.
5. The browser gets progress, checked sentences, sources and the model's name over server-sent events.

## Failures

| Code | Cause | Shown |
|---|---|---|
| `llm_not_configured` | No key or model | "The AI model is not configured" |
| `llm_rate_limited`, daily limit | Provider or own limit | The limit and when to try again |
| `llm_timeout`, `llm_unavailable` | No answer after two attempts | An error and a retry |
| `llm_auth_failed` | The provider refused the key | The owner has to check the key |

Network errors, 429 and 5xx are tried twice with a random wait of at most 8 seconds. A wrong key is not retried.

## What was tested

`ai/tests` cover both protocols, streaming, tool calls, structured output, retries, limits and missing keys, against a
stand-in server that speaks the protocol. Whether a **real** model was reached is stated in
[IMPLEMENTATION_REPORT.md](IMPLEMENTATION_REPORT.md).
