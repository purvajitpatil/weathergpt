"""One interface to a language model, on the official OpenAI SDK.

Two ways to talk to a server are supported: the Responses API (OpenAI, Groq, Cloudflare) and Chat Completions (Ollama
and most others). Failures become LlmError with a code the interface can explain. There is no made-up answer.
"""
from __future__ import annotations

import asyncio
import json
import logging
import random
import time
from collections.abc import AsyncIterator
from dataclasses import dataclass, field

import openai

from settings import ProviderSettings, Settings

log = logging.getLogger("weathergpt.ai")
ATTEMPTS = 2
MAX_WAIT_S = 8


class LlmError(Exception):
    def __init__(self, code: str, message: str, retry_after: int | None = None, provider: str | None = None):
        super().__init__(message)
        self.code, self.message, self.retry_after, self.provider = code, message, retry_after, provider


@dataclass
class ToolCall:
    id: str
    name: str
    arguments: dict


@dataclass
class Usage:
    requests: int = 0
    input_tokens: int = 0
    output_tokens: int = 0
    model: str | None = None

    def add(self, other: "Usage") -> None:
        self.requests += other.requests
        self.input_tokens += other.input_tokens
        self.output_tokens += other.output_tokens
        self.model = other.model or self.model


@dataclass
class Final:
    text: str = ""
    tool_calls: list[ToolCall] = field(default_factory=list)
    usage: Usage = field(default_factory=Usage)
    request_id: str | None = None


# Messages in a neutral form:
#   {"role": "system"|"user"|"assistant", "content": str}
#   {"role": "tool_call", "id": str, "name": str, "arguments": dict}
#   {"role": "tool", "id": str, "content": str}

def to_responses(messages: list[dict]) -> tuple[str, list[dict]]:
    system = "\n\n".join(m["content"] for m in messages if m["role"] == "system")
    items = []
    for m in messages:
        if m["role"] in ("user", "assistant"):
            items.append({"role": m["role"], "content": m["content"]})
        elif m["role"] == "tool_call":
            items.append({"type": "function_call", "call_id": m["id"], "name": m["name"], "arguments": json.dumps(m["arguments"])})
        elif m["role"] == "tool":
            items.append({"type": "function_call_output", "call_id": m["id"], "output": m["content"]})
    return system, items


def to_chat(messages: list[dict]) -> list[dict]:
    out: list[dict] = []
    for m in messages:
        if m["role"] == "tool_call":
            call = {"id": m["id"], "type": "function", "function": {"name": m["name"], "arguments": json.dumps(m["arguments"])}}
            # Calls made in one turn belong to one assistant message.
            if out and out[-1]["role"] == "assistant" and out[-1].get("tool_calls"):
                out[-1]["tool_calls"].append(call)
            else:
                out.append({"role": "assistant", "content": None, "tool_calls": [call]})
        elif m["role"] == "tool":
            out.append({"role": "tool", "tool_call_id": m["id"], "content": m["content"]})
        else:
            out.append({"role": m["role"], "content": m["content"]})
    return out


def parse_arguments(text: str | None) -> dict:
    try:
        value = json.loads(text or "{}")
    except json.JSONDecodeError:
        return {"_invalid": "The arguments were not valid JSON."}
    return value if isinstance(value, dict) else {"_invalid": "The arguments must be an object."}


class Provider:
    def __init__(self, s: ProviderSettings, timeout_s: float, http_client=None):
        self.s = s
        # Retries are done here, where the time budget is known, and not a second time inside the SDK.
        self.client = openai.AsyncOpenAI(api_key=s.api_key, base_url=s.base_url, timeout=timeout_s, max_retries=0, http_client=http_client)

    @property
    def thinks(self) -> bool:
        return "gpt-oss" in self.s.model or self.s.model.startswith(("gpt-5", "gpt-6", "o3", "o4"))

    async def stream(self, messages: list[dict], tools: list[dict], max_tokens: int) -> AsyncIterator[str | Final]:
        async for x in (self._responses if self.s.api_style == "responses" else self._chat)(messages, tools, max_tokens):
            yield x

    async def _responses(self, messages, tools, max_tokens) -> AsyncIterator[str | Final]:
        system, items = to_responses(messages)
        extra = {"tools": [{"type": "function", "name": t["name"], "description": t["description"], "parameters": t["parameters"], "strict": True} for t in tools]} if tools else {}
        if self.thinks:
            extra["reasoning"] = {"effort": "low"}
        if self.s.name == "openai":
            extra["store"] = False
        done = Final(usage=Usage(requests=1, model=self.s.model))
        stream = await self.client.responses.create(model=self.s.model, instructions=system, input=items, max_output_tokens=max_tokens, stream=True, **extra)
        completed = None
        async for e in stream:
            if e.type == "response.output_text.delta":
                done.text += e.delta
                yield e.delta
            elif e.type in ("response.completed", "response.incomplete"):
                completed = e.response
            elif e.type in ("response.failed", "error"):
                detail = getattr(getattr(e, "response", None), "error", None) or e
                raise LlmError("llm_unavailable", f"The model stopped with an error: {str(getattr(detail, 'message', ''))[:200]}")
        if completed is None:
            raise LlmError("llm_unavailable", "The model's answer broke off.")
        done.tool_calls = [ToolCall(o.call_id, o.name, parse_arguments(o.arguments)) for o in completed.output if o.type == "function_call"]
        done.request_id = completed.id
        if completed.usage:
            done.usage.input_tokens, done.usage.output_tokens = completed.usage.input_tokens or 0, completed.usage.output_tokens or 0
        yield done

    async def _chat(self, messages, tools, max_tokens) -> AsyncIterator[str | Final]:
        extra = {"tools": [{"type": "function", "function": {"name": t["name"], "description": t["description"], "parameters": t["parameters"]}} for t in tools]} if tools else {}
        if self.thinks:
            extra["reasoning_effort"] = "low"
        done = Final(usage=Usage(requests=1, model=self.s.model))
        parts: dict[int, dict] = {}
        stream = await self.client.chat.completions.create(model=self.s.model, messages=to_chat(messages), max_tokens=max_tokens, stream=True, stream_options={"include_usage": True}, **extra)
        async for chunk in stream:
            done.request_id = chunk.id or done.request_id
            if chunk.usage:
                done.usage.input_tokens, done.usage.output_tokens = chunk.usage.prompt_tokens, chunk.usage.completion_tokens
            for choice in chunk.choices[:1]:
                if choice.delta.content:
                    done.text += choice.delta.content
                    yield choice.delta.content
                for c in choice.delta.tool_calls or []:
                    p = parts.setdefault(c.index, {"id": "", "name": "", "arguments": ""})
                    p["id"] = c.id or p["id"]
                    if c.function:
                        p["name"] += c.function.name or ""
                        p["arguments"] += c.function.arguments or ""
        done.tool_calls = [ToolCall(p["id"] or f"call_{i}", p["name"], parse_arguments(p["arguments"])) for i, p in sorted(parts.items())]
        yield done

    async def structured(self, messages: list[dict], name: str, schema: dict, max_tokens: int) -> tuple[dict, Usage]:
        """An object that follows the schema. The caller still validates it."""
        usage = Usage(requests=1, model=self.s.model)
        if self.s.api_style == "responses":
            system, items = to_responses(messages)
            extra = {"reasoning": {"effort": "low"}} if self.thinks else {}
            r = await self.client.responses.create(model=self.s.model, instructions=system, input=items, max_output_tokens=max_tokens, text={"format": {"type": "json_schema", "name": name, "schema": schema, "strict": True}}, **extra)
            text = r.output_text
            if r.usage:
                usage.input_tokens, usage.output_tokens = r.usage.input_tokens or 0, r.usage.output_tokens or 0
        else:
            extra = {"reasoning_effort": "low"} if self.thinks else {}
            r = await self.client.chat.completions.create(model=self.s.model, messages=to_chat(messages), max_tokens=max_tokens, response_format={"type": "json_schema", "json_schema": {"name": name, "schema": schema, "strict": True}}, **extra)
            text = r.choices[0].message.content if r.choices else ""
            if r.usage:
                usage.input_tokens, usage.output_tokens = r.usage.prompt_tokens, r.usage.completion_tokens
        value = parse_arguments(text)
        if not text or "_invalid" in value:
            raise LlmError("llm_bad_output", "The model did not return a valid object.")
        return value, usage


def retry_after(e: openai.APIStatusError) -> int | None:
    value = e.response.headers.get("retry-after")
    try:
        return max(1, int(float(value))) if value else None
    except ValueError:
        return None


def explain(e: Exception, provider: str) -> LlmError:
    """The provider's own text can hold parts of the request, so only its status is passed on."""
    if isinstance(e, LlmError):
        e.provider = e.provider or provider
        return e
    if isinstance(e, openai.RateLimitError):
        return LlmError("llm_rate_limited", "The AI model has reached its usage limit for the moment.", retry_after(e), provider)
    if isinstance(e, (openai.AuthenticationError, openai.PermissionDeniedError)):
        return LlmError("llm_auth_failed", "The AI model's key was refused. The owner of this site has to check it.", None, provider)
    if isinstance(e, openai.APITimeoutError):
        return LlmError("llm_timeout", "The AI model took too long to answer.", None, provider)
    if isinstance(e, openai.APIStatusError) and e.status_code < 500:
        return LlmError("llm_bad_request", f"The AI model refused the request (HTTP {e.status_code}).", None, provider)
    if isinstance(e, openai.APIError):
        return LlmError("llm_unavailable", "The AI model is not available right now.", None, provider)
    raise e


class Llm:
    """The configured providers in order. The next one is asked only when the one before cannot answer at all."""

    def __init__(self, s: Settings, providers: list[Provider] | None = None):
        self.s = s
        self.providers = providers if providers is not None else [Provider(p, s.timeout_s) for p in s.providers]
        self.last: dict = {}

    def require(self) -> None:
        if not self.providers:
            raise LlmError("llm_not_configured", self.s.config_error or "No language model is configured.")

    def cost(self, u: Usage) -> float | None:
        if self.providers and self.providers[0].s.name == "ollama":
            return 0.0
        if self.s.price_in is None or self.s.price_out is None:
            return None
        return round((u.input_tokens * self.s.price_in + u.output_tokens * self.s.price_out) / 1e6, 6)

    def _note(self, provider: str, ok: bool, code: str | None, started: float, request_id: str | None = None, usage: Usage | None = None) -> None:
        self.last = {"provider": provider, "ok": ok, "code": code, "at": time.time()}
        # No prompt and no answer: only what is needed to follow a request.
        log.info("llm_request provider=%s ok=%s code=%s ms=%d request_id=%s in=%s out=%s", provider, ok, code, (time.monotonic() - started) * 1000, request_id, usage and usage.input_tokens, usage and usage.output_tokens)

    async def stream(self, messages: list[dict], tools: list[dict]) -> AsyncIterator[str | Final]:
        self.require()
        error: LlmError | None = None
        failed = 0
        for p in self.providers:
            for attempt in range(ATTEMPTS):
                started, any_text = time.monotonic(), False
                try:
                    async for x in p.stream(messages, tools, self.s.max_output_tokens):
                        any_text = True
                        if isinstance(x, Final):
                            x.usage.requests += failed
                            self._note(p.s.name, True, None, started, x.request_id, x.usage)
                        yield x
                    return
                except (LlmError, openai.APIError) as e:
                    error = explain(e, p.s.name)
                    failed += 1
                    self._note(p.s.name, False, error.code, started)
                    # Text that was already shown cannot be taken back by asking again.
                    if any_text:
                        raise error from e
                    wait = error.retry_after or 0.5 * 2 ** attempt + random.random() / 2
                    if error.code not in ("llm_rate_limited", "llm_unavailable", "llm_timeout") or attempt == ATTEMPTS - 1 or wait > MAX_WAIT_S:
                        break
                    await asyncio.sleep(wait)
        raise error

    async def structured(self, messages: list[dict], name: str, schema: dict) -> tuple[dict, Usage]:
        self.require()
        error: LlmError | None = None
        for p in self.providers:
            for attempt in range(ATTEMPTS):
                started = time.monotonic()
                try:
                    value, usage = await p.structured(messages, name, schema, self.s.max_output_tokens)
                    usage.requests = attempt + 1
                    self._note(p.s.name, True, None, started, None, usage)
                    return value, usage
                except (LlmError, openai.APIError) as e:
                    error = explain(e, p.s.name)
                    self._note(p.s.name, False, error.code, started)
                    if error.code not in ("llm_bad_output", "llm_unavailable", "llm_timeout"):
                        break
        raise error

    def status(self) -> dict:
        if not self.providers:
            return {"configured": False, "reason": self.s.config_error}
        first = self.providers[0].s
        return {"configured": True, "provider": first.name, "model": first.model, "api": first.api_style, "fallbacks": [p.s.name for p in self.providers[1:]], "last_request": self.last or None}
