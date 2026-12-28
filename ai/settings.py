"""Settings of the AI service, read from the environment."""
from __future__ import annotations

import os
from dataclasses import dataclass, field


@dataclass(frozen=True)
class ProviderSettings:
    name: str
    base_url: str | None
    api_key: str | None
    model: str
    api_style: str  # "responses" or "chat"


# name -> (base URL, variable with the key, variable with the model, default model, API style)
KNOWN = {
    "openai": (None, "OPENAI_API_KEY", "OPENAI_MODEL", "", "responses"),
    "groq": ("https://api.groq.com/openai/v1", "GROQ_API_KEY", "GROQ_MODEL", "openai/gpt-oss-120b", "responses"),
    "cloudflare": ("https://api.cloudflare.com/client/v4/accounts/{account}/ai/v1", "CLOUDFLARE_API_TOKEN", "CLOUDFLARE_MODEL", "@cf/openai/gpt-oss-120b", "responses"),
    "ollama": ("http://127.0.0.1:11434/v1", None, "OLLAMA_MODEL", "gpt-oss:20b", "chat"),
    "custom": (None, "CUSTOM_LLM_API_KEY", "CUSTOM_LLM_MODEL", "", "chat"),
}


def provider_settings(name: str, env=os.environ) -> ProviderSettings:
    """Raises ValueError with a sentence that says which variable is missing."""
    if name not in KNOWN:
        raise ValueError(f"LLM_PROVIDER must be one of {', '.join(KNOWN)}.")
    url, key_var, model_var, model, style = KNOWN[name]
    key = env.get(key_var) if key_var else "not-needed"
    model = env.get(model_var) or model
    if name == "ollama":
        url = env.get("OLLAMA_BASE_URL") or url
        if not url.rstrip("/").endswith("/v1"):
            url = url.rstrip("/") + "/v1"
    if name == "custom":
        url = env.get("CUSTOM_LLM_BASE_URL")
        if not url:
            raise ValueError("CUSTOM_LLM_BASE_URL is not set.")
        key = key or "not-needed"
    if name == "cloudflare":
        account = env.get("CLOUDFLARE_ACCOUNT_ID")
        if not account:
            raise ValueError("CLOUDFLARE_ACCOUNT_ID is not set.")
        url = url.format(account=account)
    if not key:
        raise ValueError(f"{key_var} is not set.")
    if not model:
        raise ValueError(f"{model_var} is not set.")
    return ProviderSettings(name, url, key, model, env.get("LLM_API_STYLE") or style)


@dataclass(frozen=True)
class Settings:
    service_key: str
    api_url: str
    database_url: str | None
    providers: list[ProviderSettings]
    config_error: str | None
    timeout_s: float = 45
    max_output_tokens: int = 900
    max_rounds: int = 3
    max_tool_calls: int = 8
    price_in: float | None = None
    price_out: float | None = None
    keep_days: int = 2
    extra: dict = field(default_factory=dict)


def load(env=os.environ) -> Settings:
    wanted = (env.get("LLM_PROVIDER") or "").strip().lower()
    if not wanted:
        # The first provider with a key. The choice shows on /health.
        wanted = next((n for n, v in KNOWN.items() if v[1] and env.get(v[1])), "")
    providers, error = [], None
    if not wanted or wanted == "none":
        error = "No language model is configured. Set LLM_PROVIDER and its key, for example GROQ_API_KEY."
    else:
        try:
            providers.append(provider_settings(wanted, env))
            for name in filter(None, (x.strip().lower() for x in (env.get("LLM_FALLBACK_PROVIDERS") or "").split(","))):
                providers.append(provider_settings(name, env))
        except ValueError as e:
            error = str(e)
    number = lambda name: float(env[name]) if env.get(name) else None
    return Settings(
        service_key=env.get("AI_SERVICE_KEY", ""), api_url=(env.get("AGENT_API_URL") or f"{(env.get('API_EXTERNAL_URL') or 'http://127.0.0.1:3000').rstrip('/')}/api/v1/internal").rstrip("/"),
        database_url=env.get("DURABLE_DATABASE_URL") or env.get("DATABASE_URL") or None, providers=[] if error else providers, config_error=error,
        timeout_s=float(env.get("LLM_TIMEOUT_SECONDS") or 45), max_output_tokens=int(env.get("LLM_MAX_OUTPUT_TOKENS") or 900), price_in=number("LLM_PRICE_INPUT_PER_MILLION"), price_out=number("LLM_PRICE_OUTPUT_PER_MILLION"),
    )
