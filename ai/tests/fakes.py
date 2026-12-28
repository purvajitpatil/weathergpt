"""A model server and a weather server that speak the real protocols, so the tests go through the real SDK."""
from __future__ import annotations

import json

import httpx

import settings
from graph import Tools
from llm import Llm, Provider

KEY = "test-service-key"


def make_settings(**kw) -> settings.Settings:
    base = dict(service_key=KEY, api_url="http://node/api/v1/internal", database_url=None, providers=[], config_error=None, timeout_s=5)
    return settings.Settings(**{**base, **kw})


def sse(events: list[dict]) -> httpx.Response:
    body = "".join(f"event: {e['type']}\ndata: {json.dumps(e)}\n\n" for e in events)
    return httpx.Response(200, headers={"content-type": "text/event-stream"}, content=body.encode())


def _response(output, status="completed", tokens=(100, 20)):
    return {"id": "resp_1", "object": "response", "created_at": 0, "model": "m", "status": status, "output": output, "parallel_tool_calls": True, "tool_choice": "auto", "tools": [],
            "usage": {"input_tokens": tokens[0], "output_tokens": tokens[1], "total_tokens": sum(tokens), "input_tokens_details": {"cached_tokens": 0}, "output_tokens_details": {"reasoning_tokens": 0}}}


def text_answer(*parts: str) -> httpx.Response:
    whole = "".join(parts)
    out = [{"type": "message", "id": "m1", "role": "assistant", "status": "completed", "content": [{"type": "output_text", "text": whole, "annotations": []}]}]
    return sse([*({"type": "response.output_text.delta", "delta": p, "item_id": "m1", "output_index": 0, "content_index": 0, "logprobs": [], "sequence_number": i} for i, p in enumerate(parts)),
                {"type": "response.completed", "response": _response(out), "sequence_number": 99}])


def tool_request(name: str, args: dict, call_id="c1") -> httpx.Response:
    out = [{"type": "function_call", "id": "f1", "call_id": call_id, "name": name, "arguments": json.dumps(args), "status": "completed"}]
    return sse([{"type": "response.completed", "response": _response(out), "sequence_number": 1}])


def object_answer(value) -> httpx.Response:
    out = [{"type": "message", "id": "m1", "role": "assistant", "status": "completed", "content": [{"type": "output_text", "text": value if isinstance(value, str) else json.dumps(value), "annotations": []}]}]
    return httpx.Response(200, json=_response(out))


class ModelServer:
    """Gives the prepared answers in order and keeps the requests."""

    def __init__(self, *answers, name="groq", model="openai/gpt-oss-120b", style="responses", **kw):
        self.answers, self.requests, self.headers = list(answers), [], []

        def handle(r: httpx.Request) -> httpx.Response:
            self.requests.append(json.loads(r.content))
            self.headers.append(dict(r.headers))
            a = self.answers.pop(0)
            if isinstance(a, Exception):
                raise a
            return a

        s = settings.ProviderSettings(name, "http://model/v1", "secret-model-key", model, style)
        self.provider = Provider(s, 5, httpx.AsyncClient(transport=httpx.MockTransport(handle)))
        self.settings = make_settings(providers=[s], **kw)
        self.llm = Llm(self.settings, [self.provider])


SCHEMA = {"type": "object", "properties": {"location": {"type": "string"}}, "required": ["location"], "additionalProperties": False}
WATCH = {"type": "object", "properties": {"title": {"anyOf": [{"type": "string"}, {"type": "null"}]}, "conditions": {"type": "array", "items": {"type": "object"}}, "window": {"anyOf": [{"type": "object"}, {"type": "null"}]}},
         "required": ["title", "conditions", "window"], "additionalProperties": False}
CONTEXT = {
    "status": "ok", "language": "en", "specialist": "weather", "specialist_label": "Weather", "instructions": "Be brief.", "intent": "current", "time_range": "today",
    "place": {"name": "Pune", "state": "Maharashtra", "country": "India", "timezone": "Asia/Kolkata"}, "local_time": "2026-12-28T20:00", "utc_time": "2026-12-28T14:30:00Z", "units": {"temperature": "C", "wind": "kmh"}, "interests": [],
    "tools": [{"name": n, "description": n, "needs_approval": a, "parameters": p} for n, a, p in (("get_current_weather", False, SCHEMA), ("get_air_quality", False, SCHEMA), ("get_weather_warnings", False, SCHEMA), ("create_monitoring_task", True, WATCH))],
    "plan": [{"name": "get_current_weather", "arguments": {"location": "Pune"}}], "monitoring": None, "messages": {"ask_when": "For which time?", "ask_condition": "What should I watch for?"},
}


class NodeServer:
    def __init__(self, context: dict | None = None, results: dict | None = None):
        self.context, self.results = {**CONTEXT, **(context or {})}, results or {}
        self.calls: list[tuple[str, dict]] = []
        self.tokens: list[str] = []

        def handle(r: httpx.Request) -> httpx.Response:
            assert r.headers["x-service-key"] == KEY
            self.tokens.append(r.headers["x-run-token"])
            body = json.loads(r.content)
            if r.url.path.endswith("/understand"):
                return httpx.Response(200, json={"data": self.context})
            self.calls.append((body["name"], body["arguments"]))
            res = self.results.get(body["name"], {"status": "ok", "data": {"temperature_c": 24.3, "kind": "model_estimate"}, "durationMs": 5})
            if isinstance(res, int):
                return httpx.Response(res)
            return httpx.Response(200, json={"data": {"name": body["name"], "args": body["arguments"], "citations": [], **res}})

        self.tools = Tools(make_settings(), httpx.AsyncClient(transport=httpx.MockTransport(handle)))
