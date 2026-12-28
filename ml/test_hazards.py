"""python -m pytest ml/test_hazards.py  (run from the repository root or ml/)"""
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).parent))
import serve  # noqa: E402

client = TestClient(serve.app)
WET = dict(lat=1.35, lon=103.82, temp_c=25, humidity_pct=97, dewpoint_c=24.5, wind_kmh=12, pressure_msl_hpa=1006, cloud_pct=100, at="2026-12-28T08:00:00Z")
DRY = dict(lat=30.04, lon=31.24, temp_c=36, humidity_pct=12, dewpoint_c=2, wind_kmh=12, pressure_msl_hpa=1016, cloud_pct=0, at="2026-06-28T10:00:00Z")


def by_hazard(body):
    return {p["hazard"]: p for p in body["predictions"]}


def test_wet_scores_above_dry():
    wet, dry = (by_hazard(client.post("/predict", json=c).json()) for c in (WET, DRY))
    assert wet["rain_6h"]["probability"] > 0.5 > 0.1 > dry["rain_6h"]["probability"]
    assert len(wet["rain_6h"]["drivers"]) == 4


def test_model_without_skill_is_withheld():
    heavy = by_hazard(client.post("/predict", json=WET).json())["heavy_rain_24h"]
    assert heavy["skill"]["brier_skill_unseen_cities"] < serve.MIN_SKILL
    assert heavy["probability"] is None and "Withheld" in heavy["note"]


def test_missing_inputs_are_reported_not_filled():
    r = client.post("/predict", json={**WET, "pressure_msl_hpa": None, "cloud_pct": None}).json()
    assert r["missing_inputs"] == ["pressure_msl_hpa", "cloud_pct"]


def test_too_few_inputs_is_refused():
    assert client.post("/predict", json=dict(lat=1, lon=1, temp_c=20)).status_code == 422


def test_api_key(monkeypatch):
    monkeypatch.setenv("ML_API_KEY", "k" * 20)
    assert client.post("/predict", json=WET).status_code == 401
    assert client.post("/predict", json=WET, headers={"X-API-Key": "k" * 20}).status_code == 200


@pytest.mark.parametrize("hazard", list(serve.HAZARDS))
def test_card_reports_both_validations(hazard):
    e = serve.CARD["hazards"][hazard]
    for split in ("temporal_holdout", "unseen_cities"):
        assert {"roc_auc", "pr_auc", "brier", "brier_climatology", "precision", "recall", "confusion_matrix", "calibration"} <= e[split].keys()
