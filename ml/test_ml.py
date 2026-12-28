"""python -m pytest ml/test_ml.py : data rules, features, registry, inference and the service. No network needed."""
from __future__ import annotations

import json
import os
import shutil
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

import numpy as np
import pytest

os.environ["GFS_PRELOAD"] = "false"
HERE = Path(__file__).parent
sys.path.insert(0, str(HERE))
import features40 as fx  # noqa: E402
import gfs  # noqa: E402
import inference  # noqa: E402
import service  # noqa: E402
from registry import Registry, RegistryError  # noqa: E402

RUN = datetime(2026, 7, 10, 0, tzinfo=timezone.utc)
NOW = RUN + timedelta(hours=7)


def weather(rain_per_step=0.0, wind=3.0, temp=28.0, dew=20.0, pwat=30.0, cape=100.0, cloud=30.0) -> np.ndarray:
    v = np.zeros((1, len(gfs.LEADS), len(gfs.NAMES)), np.float32)
    for name, value in dict(prmsl=100800, gust=wind * 1.5, t2m=temp + 273.15, d2m=dew + 273.15, u10=wind, v10=0, cape=cape, pwat=pwat, tcdc=cloud).items():
        v[..., fx.F[name]] = value
    v[..., fx.F["apcp"]] = np.arange(1, len(gfs.LEADS) + 1) * rain_per_step
    return v


class Store:
    error = None

    def __init__(self, v=None, ok=True, run=RUN):
        self.v, self.ok, self.run = weather() if v is None else v, ok, run

    def ensure(self, wait_s=0):
        return self.ok

    def at(self, lat, lon):
        return self.v, 10.0, self.run


@pytest.fixture(scope="module")
def models():
    return inference.Models(Registry())


def ask(models, store=None, lat=19.0, lon=72.8, elevation=10.0, kinds=None, now=NOW):
    return {p["kind"]: p for p in inference.predict(models, store or Store(), lat, lon, elevation, kinds or list(inference.KINDS), now)}


# ── data rules ───────────────────────────────────────────────────────────────
def test_features_do_not_see_beyond_the_forecast_they_belong_to():
    v = weather(1.0)
    base = fx.window_features(v, 2, np.array([19.0]), np.array([10.0]), 190.0)
    later = v.copy()
    # The window ends at step 10 and rain_after_6h reads up to step 12. Nothing later may matter.
    later[:, 13:] = 1e6
    assert np.array_equal(base, fx.window_features(later, 2, np.array([19.0]), np.array([10.0]), 190.0))
    assert gfs.LEADS[0] >= 6, "The first hour must lie after the time at which the files are published"
    assert not any("obs" in n or "measured" in n for n in fx.WINDOW_FEATURES + fx.HOUR_FEATURES)


def test_training_and_test_places_and_times_are_apart():
    train = pytest.importorskip("train40", reason="needs requirements-train.txt")
    import pandas as pd

    st = pd.read_csv(HERE / "data" / "stations.csv")
    held = train.holdout_stations(st)
    block = lambda d: set(zip(np.floor(d.lat / 5), np.floor(d.lon / 5)))
    assert 0.1 < held.mean() < 0.35 and not block(st[held]) & block(st[~held])
    parts = train.inner_parts(st, held)
    assert (parts[held] == -1).all() and set(parts[~held]) == {0, 1, 2}
    for card in cards():
        if "test_period" in card and card["name"] != "temperature-anomaly":
            assert card["training_period"][1] < card["test_period"][0], card["name"]


def test_rain_in_the_window_is_the_difference_of_totals():
    x = dict(zip(fx.WINDOW_FEATURES, fx.window_features(weather(2.0), 0, np.array([0.0]), np.array([0.0]), 1.0)[0]))
    assert x["rain_mm"] == pytest.approx(16) and x["rain_max_3h"] == pytest.approx(2) and x["rain_steps"] == 8 and np.isnan(x["rain_before_6h"])


def test_temperature_is_moved_to_the_real_height():
    assert fx.at_height(np.array([20.0]), np.array([1010.0]), np.array([10.0]))[0] == pytest.approx(13.5)
    assert fx.at_height(np.array([20.0]), np.array([np.nan]), np.array([10.0]))[0] == 20


def test_heavy_rain_limit_follows_the_indian_definition_in_india():
    lat, lon = np.array([19.0, 51.5]), np.array([72.8, 0.0])
    assert list(fx.heavy_threshold(fx.in_indian_region(lat, lon))) == [64.5, 50.0]


def test_index_lines_are_read_exactly():
    index = "\n".join([
        "1:0:d=2026071000:PRMSL:mean sea level:6 hour fcst:", "2:100:d=2026071000:APCP:surface:0-6 hour acc fcst:", "3:250:d=2026071000:APCP:surface:3-6 hour acc fcst:",
        "4:300:d=2026071000:TCDC:entire atmosphere:6 hour fcst:", "5:400:d=2026071000:TCDC:entire atmosphere:0-6 hour ave fcst:", "6:500:d=2026071000:TMP:2 m above ground:6 hour fcst:", "7:600:d=x:END:x:x:"])
    assert gfs.byte_ranges(index) == {"prmsl": (0, 99), "apcp": (100, 249), "tcdc": (400, 499), "t2m": (500, 599)}


# ── registry ─────────────────────────────────────────────────────────────────
def cards():
    r = Registry()
    return [r.verify(n, v) for n in r.state()["models"] for v in r.versions(n)]


def test_every_registered_file_matches_its_checksum_and_active_models_passed():
    r = Registry()
    assert {c["name"] for c in cards()} == set(inference.KINDS.values())
    for c in cards():
        assert c["gate"]["reason"] and c["provenance"] and c["coverage"]
        if r.active(c["name"]) == c["version"]:
            assert c["gate"]["passed"]


def test_a_version_is_never_overwritten_a_failed_one_never_activated_and_rollback_works(tmp_path):
    shutil.copytree(HERE / "registry" / "rain", tmp_path / "rain")
    (tmp_path / "registry.json").write_text(json.dumps({"models": {"rain": {"active": None, "history": []}}}))
    r = Registry(tmp_path)
    first = r.versions("rain")[0]
    r.activate("rain", first, "test")
    card = r.card("rain", first)
    with pytest.raises(RegistryError, match="never overwritten"):
        r.register(card, {})
    r.register(card | {"version": "2027.1.1"}, {"model.ubj": b"x"})
    r.activate("rain", "2027.1.1", "newer")
    assert r.rollback("rain", "worse") == first == r.active("rain")
    assert [h["action"] for h in r.state()["models"]["rain"]["history"]] == ["activate", "activate", "rollback"]
    r.register(card | {"version": "2027.1.2", "gate": {"passed": False, "reason": "no skill"}}, {"model.ubj": b"x"})
    with pytest.raises(RegistryError, match="did not pass"):
        r.activate("rain", "2027.1.2", "try")
    with pytest.raises(RegistryError):
        r.folder("../../etc", "2027.1.1")


def test_a_changed_model_file_is_not_loaded(tmp_path):
    shutil.copytree(HERE / "registry", tmp_path / "r")
    f = tmp_path / "r" / "rain" / Registry().active("rain") / "model.ubj"
    f.write_bytes(f.read_bytes() + b"x")
    m = inference.Models(Registry(tmp_path / "r"))
    assert "rain" in m.errors and "strong-wind" in m.loaded
    p = ask(m, kinds=["rain-risk", "wind-risk"])
    assert p["rain-risk"]["status"] == "unavailable" and p["wind-risk"]["status"] == "ok"


# ── inference ────────────────────────────────────────────────────────────────
def test_probabilities_follow_the_weather(models):
    dry, wet, windy = ask(models), ask(models, Store(weather(12, dew=27, temp=28, pwat=65, cape=1800, cloud=100))), ask(models, Store(weather(wind=17)))
    first = lambda p, k: p[k]["windows"][0]["probability"]
    assert first(dry, "rain-risk") < 0.3 < 0.8 < first(wet, "rain-risk")
    assert first(dry, "heavy-rain-risk") < 0.01 < 0.1 < first(wet, "heavy-rain-risk") < first(wet, "rain-risk")
    assert first(dry, "wind-risk") < 0.05 < 0.3 < first(windy, "wind-risk")


def test_answers_carry_what_is_needed_to_judge_them(models):
    p = ask(models)
    for kind in ("rain-risk", "heavy-rain-risk", "wind-risk"):
        x = p[kind]
        assert x["model"]["version"] and x["source"]["run"] == "2026-07-10T00:00:00Z" and x["definition"] and x["skill"]["better_than_climatology_percent"] > 0
        assert any("not an official warning" in n for n in x["notes"]) and len(x["drivers"]) == 4
        start = datetime.fromisoformat(x["windows"][0]["start"])
        assert timedelta(0) <= abs(start - NOW) <= timedelta(hours=3)
    assert "64.5 mm" in " ".join(p["heavy-rain-risk"]["notes"])


def test_explained_parts_add_up_to_the_prediction(models):
    import xgboost as xgb

    for name in ("rain", "heavy-rain", "strong-wind"):
        card, model = models.get(name)
        x = np.random.default_rng(1).uniform(0, 30, (20, len(card["features"]))).astype(np.float32)
        d = xgb.DMatrix(x, feature_names=card["features"], base_margin=np.linspace(-4, 1, 20))
        assert np.allclose(model.predict(d, pred_contribs=True).sum(1), model.predict(d, output_margin=True), atol=1e-3)


def test_temperature_interval_surrounds_the_corrected_value(models):
    p = ask(models)
    for t, c in zip(p["temperature-correction"]["hours"], p["forecast-confidence"]["hours"]):
        assert t["time"] == c["time"] and c["low_temperature_c"] < t["corrected_temperature_c"] < c["high_temperature_c"] and abs(t["correction_temperature_c"]) < 8


def test_unusual_temperatures_are_recognised(models):
    card, data = models.get("temperature-anomaly")
    s = 0
    lat, lon, height = float(data["lat"][s]), float(data["lon"][s]), float(data["elevation"][s])
    usual = float((fx.waves(np.array([191])) @ data["params"][s][:5].astype(float))[0])
    find = lambda t: ask(models, Store(weather(temp=t, dew=t - 8)), lat, lon, height, ["anomaly-detection"])["anomaly-detection"]
    assert find(usual)["anomaly"]["unusual"] is False
    hot = find(usual + 18)["anomaly"]
    assert hot["unusual"] and hot["direction"] == "warmer" and hot["station_distance_km"] == 0
    assert "No station" in ask(models, lat=0, lon=-140, kinds=["anomaly-detection"])["anomaly-detection"]["reason"]


@pytest.mark.parametrize("change,part", [
    (dict(lat=85), "Outside the area"), (dict(store=Store(ok=False)), "No fresh GFS"), (dict(store=Store(np.full_like(weather(), np.nan))), "incomplete"), (dict(now=RUN + timedelta(hours=59)), "no longer covers"),
])
def test_unavailable_is_said_with_its_reason(models, change, part):
    p = ask(models, **change)["rain-risk"]
    assert p["status"] == "unavailable" and part in p["reason"] and "windows" not in p


def test_inputs_outside_the_training_range_are_counted_and_mentioned(models):
    before = models.outside["rain"]
    p = ask(models, Store(weather(pwat=300)), kinds=["rain-risk"])["rain-risk"]
    assert models.outside["rain"] > before and any("outside the range" in n for n in p["notes"])


# ── service ──────────────────────────────────────────────────────────────────
@pytest.fixture
def client(monkeypatch):
    from fastapi.testclient import TestClient

    monkeypatch.setattr(service, "store", Store(run=datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0) - timedelta(hours=7)))
    monkeypatch.setattr(service.store, "status", lambda: {"run": None}, raising=False)
    monkeypatch.setenv("ML_API_KEY", "k")
    return TestClient(service.app)


def test_service(client):
    body = {"latitude": 19, "longitude": 72.8, "kinds": ["rain-risk"]}
    assert client.post("/v1/predict", json=body).status_code == 401
    head = {"X-API-Key": "k"}
    assert client.post("/v1/predict", json=body, headers=head).json()["predictions"][0]["status"] == "ok"
    assert client.post("/v1/predict", json=body | {"latitude": 95}, headers=head).status_code == 422
    assert client.post("/v1/predict", json=body | {"kinds": ["x"]}, headers=head).status_code == 422
    listed = client.get("/v1/models").json()["models"]
    assert len(listed) == 6 and all(m["status"] == "active" and m["loaded"] for m in listed)
    assert client.get("/v1/models/rain").json()["checksums"]
    assert client.get("/v1/models/nothing").status_code == client.get("/v1/models/rain@1.2").status_code == 404
    assert client.get("/health").json()["status"] == "ok"
    assert client.get("/v3/health").status_code == 200
