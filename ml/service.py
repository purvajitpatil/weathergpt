"""WeatherGPT model service.

POST /v1/predict        answers for one place, from the newest GFS run
GET  /v1/models         every registered version with its test results
GET  /v1/models/{id}    one model: "rain" (the active version) or "rain@2026.12.1"
GET  /health            loaded versions, forecast run, share of unusual inputs
/v3/...                 the version 3.0 models, kept as they were
"""
from __future__ import annotations

import hmac
import logging
import os
import threading
from contextlib import asynccontextmanager

from fastapi import Depends, FastAPI, Header, HTTPException
from pydantic import BaseModel, Field

from forecast_store import ForecastStore
from inference import KINDS, Models, predict
from registry import Registry, RegistryError

logging.basicConfig(level=logging.INFO, format='{"level":"%(levelname)s","logger":"%(name)s","msg":"%(message)s"}')
registry = Registry()
models = Models(registry)
store = ForecastStore()


@asynccontextmanager
async def lifespan(_: FastAPI):
    # The first question after a start should not have to wait for the download.
    if os.environ.get("GFS_PRELOAD", "true") == "true":
        threading.Thread(target=store.ensure, args=(0,), daemon=True).start()
    yield


app = FastAPI(title="WeatherGPT models", version="4.0.0", docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)


def require_key(x_api_key: str = Header(default="")) -> None:
    expected = os.environ.get("ML_API_KEY", "")
    if expected and not hmac.compare_digest(x_api_key.encode(), expected.encode()):
        raise HTTPException(401, "Missing or wrong X-API-Key")


class Request(BaseModel):
    latitude: float = Field(ge=-90, le=90)
    longitude: float = Field(ge=-180, le=180)
    elevation_m: float | None = Field(None, ge=-450, le=9000)
    kinds: list[str] = Field(default_factory=lambda: list(KINDS), max_length=6)


@app.post("/v1/predict", dependencies=[Depends(require_key)])
def predict_endpoint(r: Request) -> dict:
    unknown = [k for k in r.kinds if k not in KINDS]
    if unknown:
        raise HTTPException(422, f"Unknown kind: {', '.join(unknown)[:100]}")
    return {"predictions": predict(models, store, r.latitude, r.longitude, r.elevation_m, r.kinds)}


def summary(name: str, version: str) -> dict:
    card = registry.card(name, version)
    keep = ("name", "version", "definition", "kind", "dataset", "provenance", "training_period", "test_period", "coverage", "gate", "created_at", "baselines")
    return {**{k: card.get(k) for k in keep}, "status": "active" if registry.active(name) == version else "registered", "loaded": name in models.loaded and models.loaded[name][0]["version"] == version, "headline": card["metrics"].get("unseen_places_and_time") or card["metrics"]}


@app.get("/v1/models")
def list_models() -> dict:
    return {"models": [summary(n, v) for n in registry.state()["models"] for v in registry.versions(n)]}


@app.get("/v1/models/{model_id}")
def one_model(model_id: str) -> dict:
    name, _, version = model_id.partition("@")
    try:
        version = version or registry.active(name) or (registry.versions(name) or [""])[-1]
        return {**registry.card(name, version), "status": "active" if registry.active(name) == version else "registered", "history": registry.state()["models"][name]["history"]}
    except (RegistryError, KeyError):
        raise HTTPException(404, "Unknown model") from None


@app.get("/health")
def health() -> dict:
    return {
        "status": "degraded" if models.errors else "ok", "models": {n: c["version"] for n, (c, _) in models.loaded.items()}, "errors": models.errors, "forecast": store.status(),
        "served": dict(models.served), "with_inputs_outside_training_range": dict(models.outside), "model_version": ",".join(sorted(f"{n}@{c['version']}" for n, (c, _) in models.loaded.items())),
    }


if os.environ.get("SERVE_V3", "true") == "true":
    from serve import app as version_3

    app.mount("/v3", version_3)
