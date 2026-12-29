"""WeatherGPT hazard model service.

POST /predict        three global hazard probabilities with drivers and missing inputs
POST /risk/predict   compatibility shape for older clients (rain_6h only)
GET  /health, GET /model-card

Values the caller does not have are sent as null and stay missing: XGBoost routes them
through its learned default branch and the response lists them. Nothing is filled in.
"""
from __future__ import annotations

import hmac
import json
import math
import os
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import xgboost as xgb
from fastapi import Depends, FastAPI, Header, HTTPException
from pydantic import BaseModel, Field, ValidationError

from features import FEATURES, HAZARDS, time_features

MODEL_DIR = Path(os.environ.get("MODEL_DIR", Path(__file__).parent / "hazards"))
CARD = json.loads((MODEL_DIR / "model_card.json").read_text())
BOOSTERS = {h: xgb.Booster(model_file=str(MODEL_DIR / f"{h}.json")) for h in HAZARDS}
# Below this skill the model is no better than the local average, so its number is withheld.
MIN_SKILL = 0.05
DISCLAIMER = "Statistical estimate from current conditions. It is not an official warning or an official probability."
INPUTS = ["temp_c", "humidity_pct", "dewpoint_c", "wind_kmh", "pressure_msl_hpa", "cloud_pct"]

app = FastAPI(title="WeatherGPT hazard models", version="3.0.0", docs_url=None, redoc_url=None)


def require_key(x_api_key: str = Header(default="")) -> None:
    expected = os.environ.get("ML_API_KEY", "")
    if expected and not hmac.compare_digest(x_api_key.encode(), expected.encode()):
        raise HTTPException(401, "Missing or wrong X-API-Key")


class Conditions(BaseModel):
    lat: float = Field(ge=-90, le=90)
    lon: float = Field(ge=-180, le=180)
    temp_c: float | None = Field(None, ge=-90, le=60)
    humidity_pct: float | None = Field(None, ge=0, le=100)
    dewpoint_c: float | None = Field(None, ge=-100, le=40)
    wind_kmh: float | None = Field(None, ge=0, le=400)
    pressure_msl_hpa: float | None = Field(None, ge=850, le=1100)
    cloud_pct: float | None = Field(None, ge=0, le=100)
    at: datetime | None = Field(None, description="Time of the conditions; now when omitted")


def predict(c: Conditions) -> dict:
    at = c.at or datetime.now(timezone.utc)
    # A time without a zone is UTC, whatever clock the server runs on.
    at = at.replace(tzinfo=timezone.utc) if at.tzinfo is None else at.astimezone(timezone.utc)
    hs, hc, ss, sc = time_features(at.hour + at.minute / 60, at.timetuple().tm_yday, c.lat, c.lon)
    row = {k: getattr(c, k) for k in INPUTS}
    missing = [k for k, v in row.items() if v is None]
    if len(missing) > 3:
        raise HTTPException(422, f"Too few inputs for a meaningful estimate. Missing: {', '.join(missing)}")
    row["dewpoint_depression_c"] = None if c.temp_c is None or c.dewpoint_c is None else c.temp_c - c.dewpoint_c
    row |= {"abs_lat": abs(c.lat), "hour_sin": hs, "hour_cos": hc, "season_sin": ss, "season_cos": sc}
    x = np.array([[np.nan if row[f] is None else row[f] for f in FEATURES]], dtype=float)
    d = xgb.DMatrix(x, feature_names=FEATURES)

    out = []
    for hazard, booster in BOOSTERS.items():
        card = CARD["hazards"][hazard]
        a, b = card["calibration_params"]
        contribs = booster.predict(d, pred_contribs=True)[0]
        p = 1 / (1 + math.exp(-(a * float(contribs.sum()) + b)))
        unseen = card["unseen_cities"]
        usable = unseen["brier_skill"] >= MIN_SKILL
        top = sorted(range(len(FEATURES)), key=lambda i: -abs(contribs[i]))[:4]
        out.append({
            "hazard": hazard, "definition": card["definition"],
            "probability": round(p, 3) if usable else None,
            "flagged": p >= card["threshold"] if usable else None,
            "skill": {"brier_skill_unseen_cities": unseen["brier_skill"], "roc_auc_unseen_cities": unseen["roc_auc"]},
            "drivers": [{"feature": FEATURES[i], "value": None if math.isnan(x[0, i]) else round(float(x[0, i]), 2),
                         "effect": "raises" if contribs[i] > 0 else "lowers", "contribution": round(float(contribs[i]), 3)} for i in top],
            **({} if usable else {"note": "Withheld: in cities it had not seen, this model was no better than the average rate."}),
        })
    return {"model_version": CARD["model_version"], "predictions": out, "missing_inputs": missing,
            "predicted_at": at.isoformat(), "disclaimer": DISCLAIMER}


@app.get("/health")
def health() -> dict:
    return {"status": "ok", "model_loaded": True, "model_version": CARD["model_version"], "training_data": CARD["training_data"], "is_real_data": True}


@app.get("/model-card")
def model_card() -> dict:
    return CARD


@app.post("/predict", dependencies=[Depends(require_key)])
def predict_endpoint(c: Conditions) -> dict:
    return predict(c)


class LegacyRequest(BaseModel):
    location: str = ""
    temp_celsius: float
    humidity_percent: float
    wind_speed_kmh: float | None = None
    pressure_hpa: float | None = None
    cloud_cover_percent: float | None = None
    dew_point_celsius: float | None = None
    lat: float
    lon: float


@app.post("/risk/predict", dependencies=[Depends(require_key)])
def legacy(req: LegacyRequest) -> dict:
    try:
        conditions = Conditions(lat=req.lat, lon=req.lon, temp_c=req.temp_celsius, humidity_pct=req.humidity_percent, dewpoint_c=req.dew_point_celsius,
                                wind_kmh=req.wind_speed_kmh, pressure_msl_hpa=req.pressure_hpa, cloud_pct=req.cloud_cover_percent)
    except ValidationError as e:
        raise HTTPException(422, "; ".join(f"{'.'.join(map(str, i['loc']))}: {i['msg']}" for i in e.errors())) from None
    r = predict(conditions)
    rain = next(p for p in r["predictions"] if p["hazard"] == "rain_6h")
    p = rain["probability"]
    return {"location": req.location, "rain_risk_score": None if p is None else round(p * 100), "calibrated_probability": p,
            "risk_level": "unknown" if p is None else "high" if p >= 0.7 else "moderate" if p >= 0.4 else "low", "model_version": r["model_version"],
            "data_source_note": CARD["training_data"], "contributing_factors": rain["drivers"], "missing_inputs": r["missing_inputs"], "predicted_at": r["predicted_at"]}


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host=os.environ.get("ML_HOST", "0.0.0.0"), port=int(os.environ.get("ML_PORT", "8001")))
