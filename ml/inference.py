"""From the newest forecast run and the active model versions to an answer for one place."""
from __future__ import annotations

import math
from collections import Counter
from datetime import datetime, timedelta, timezone

import numpy as np
import xgboost as xgb

import features40 as fx
from forecast_store import ForecastStore
from registry import Registry, RegistryError
from train_shared import start_terms

KINDS = {"rain-risk": "rain", "heavy-rain-risk": "heavy-rain", "wind-risk": "strong-wind", "temperature-correction": "temperature", "forecast-confidence": "temperature-confidence", "anomaly-detection": "temperature-anomaly"}
SOURCE = {"label": "NOAA GFS 0.5° forecast", "url": "https://registry.opendata.aws/noaa-gfs-bdp-pds/"}
NOT_OFFICIAL = "A statistical estimate by WeatherGPT. It is not an official warning."
FULL_NAMES = fx.WINDOW_FEATURES + ["limit_mm"]


class Unavailable(Exception):
    pass


class Models:
    """The active versions, loaded once and checked against their checksums."""

    def __init__(self, registry: Registry):
        self.registry = registry
        self.loaded: dict[str, tuple[dict, object]] = {}
        self.errors: dict[str, str] = {}
        self.outside: Counter[str] = Counter()
        self.served: Counter[str] = Counter()
        for name in registry.state()["models"]:
            version = registry.active(name)
            if version is None:
                continue
            try:
                card = registry.verify(name, version)
                folder = registry.folder(name, version)
                self.loaded[name] = (card, np.load(folder / "climatology.npz") if (folder / "climatology.npz").exists() else xgb.Booster(model_file=str(folder / "model.ubj")))
            except (RegistryError, OSError, xgb.core.XGBoostError) as e:
                self.errors[name] = str(e)

    def get(self, name: str) -> tuple[dict, object]:
        if name in self.loaded:
            return self.loaded[name]
        if name in self.errors:
            raise Unavailable("The model file failed its check and is not used.")
        versions = self.registry.versions(name)
        if versions:
            raise Unavailable(f"Withheld: this model did not do better than the plain forecast in its last test ({self.registry.card(name, versions[-1])['gate']['reason']}).")
        raise Unavailable("This model is not installed.")

    def watch(self, card: dict, x: np.ndarray) -> list[str]:
        """Inputs outside the range of the training data. A rising share means that the forecast model has changed."""
        limits = card["feature_range"]
        out = [n for n, v in zip(card["features"], x) if n in limits and not math.isnan(v) and not (limits[n][0] - 1e-3 <= v <= limits[n][1] + 1e-3)]
        self.served[card["name"]] += 1
        if out:
            self.outside[card["name"]] += 1
        return out


def booster(m: xgb.Booster, card: dict, x: np.ndarray, margin: np.ndarray | None = None) -> xgb.DMatrix:
    return xgb.DMatrix(x, feature_names=card["features"], base_margin=margin)


def iso(t: datetime) -> str:
    return t.strftime("%Y-%m-%dT%H:%M:%SZ")


def predict(models: Models, store: ForecastStore, lat: float, lon: float, elevation: float | None, kinds: list[str], now: datetime | None = None) -> list[dict]:
    now = now or datetime.now(timezone.utc)
    out = []
    reason = None
    if abs(lat) > 80:
        reason = "Outside the area the models were tested for (80° south to 80° north)."
    elif not store.ensure():
        reason = "No fresh GFS forecast is loaded yet. Try again in a minute." if not store.error else "The NOAA forecast files could not be read."
    if reason is None:
        values, ground, run = store.at(lat, lon)
        if np.isnan(values).any():
            reason = "The newest forecast run is incomplete here."
    for kind in kinds:
        base = {"kind": kind, "generated_at": iso(now), "definition": ""}
        try:
            name = KINDS[kind]
            if reason:
                raise Unavailable(reason)
            card, model = models.get(name)
            ctx = Context(values, ground, run, lat, lon, elevation, now)
            body = hazard(models, card, model, ctx) if name in ("rain", "heavy-rain", "strong-wind") else temperature(models, card, model, ctx) if name == "temperature" else confidence(models, card, model, ctx) if name == "temperature-confidence" else anomaly(models, card, model, ctx)
            out.append(base | {
                "status": "ok", "definition": card["definition"], "model": {"name": name, "version": card["version"], "stage": "active", "trained_through": card["training_period"][1]},
                "source": SOURCE | {"run": iso(run)}, "valid_until": iso(run + timedelta(hours=18)),
            } | body)
        except Unavailable as e:
            out.append(base | {"status": "unavailable", "reason": str(e)})
    return out


class Context:
    def __init__(self, values, ground, run, lat, lon, elevation, now):
        self.v, self.ground, self.run, self.lat, self.lon, self.now = values, ground, run, lat, lon, now
        self.elevation = float("nan") if elevation is None else elevation
        # The first three hourly step that is not over yet.
        age = (now - run).total_seconds() / 3600
        self.first = next((i for i, lead in enumerate(fx.LEADS) if lead >= age - 1.5), None)
        if self.first is None:
            raise Unavailable("The newest forecast run is too old.")
        self.doy = run.timetuple().tm_yday

    def hours(self) -> range:
        return range(self.first, len(fx.LEADS))

    def hour_row(self, i: int) -> np.ndarray:
        when = self.run + timedelta(hours=int(fx.LEADS[i]))
        return fx.hour_features(self.v, i, np.array([self.lat]), np.array([self.lon]), np.array([self.ground]), np.array([self.elevation]), self.doy, when.hour)[0]

    def base(self, i: int) -> float:
        t = self.v[:, i, fx.F["t2m"]] - 273.15
        return float(fx.at_height(t.astype(float), np.array([self.elevation]), np.array([self.ground]))[0])


def hazard(models: Models, card: dict, model: xgb.Booster, c: Context) -> dict:
    last_start = len(fx.LEADS) - 1 - fx.STEPS
    starts = [i for i in (c.first, c.first + fx.STEPS) if i <= last_start]
    if not starts:
        raise Unavailable("The newest forecast run no longer covers the next 24 hours.")
    india = bool(fx.in_indian_region(np.array([c.lat]), np.array([c.lon]))[0])
    windows, drivers, odd = [], [], []
    for i in starts:
        full = np.append(fx.window_features(c.v, i, np.array([c.lat]), np.array([c.ground]), c.doy)[0], fx.heavy_threshold(np.array([india]))[0])
        x = full[[FULL_NAMES.index(n) for n in card["features"]]].astype(np.float32)
        margin = None
        if card["start"]:
            t = start_terms(full[None], card["name"], card["amount"]["unit"], FULL_NAMES.index(card["amount"]["feature"]))
            margin = t @ np.array(card["start"]["coef"]) + card["start"]["intercept"]
        d = booster(model, card, x[None], margin)
        contributions = model.predict(d, pred_contribs=True)[0]
        z = card["calibration"]["a"] * float(contributions.sum()) + card["calibration"]["b"]
        odd += models.watch(card, x)
        amount = float(full[FULL_NAMES.index(card["amount"]["feature"])]) * (3.6 if card["amount"]["unit"] == "km/h" else 1)
        begin = c.run + timedelta(hours=int(fx.LEADS[i]))
        windows.append({"start": iso(begin), "end": iso(begin + timedelta(hours=24)), "lead_hours": int(fx.LEADS[i]), "probability": round(1 / (1 + math.exp(-z)), 3), "forecast_amount": round(amount, 1), "unit": card["amount"]["unit"]})
        if not drivers:
            top = sorted(range(len(x)), key=lambda k: -abs(contributions[k]))[:4]
            drivers = [{"feature": card["features"][k], "value": round(float(x[k]), 2), "effect": "raises" if contributions[k] > 0 else "lowers", "contribution": round(float(contributions[k]), 3)} for k in top]
    u = card["metrics"]["unseen_places_and_time"]
    notes = [NOT_OFFICIAL]
    if card["name"] == "heavy-rain":
        notes.append("Heavy rain here means at least " + ("64.5 mm in 24 hours (India Meteorological Department)." if india else "50 mm in 24 hours."))
    if odd:
        notes.append("Some inputs are outside the range the model was trained on, so this is less certain.")
    return {"windows": windows, "drivers": drivers, "notes": notes,
            "skill": {"tested_on": "places and time not used in training, January to August 2025", "better_than_corrected_gfs_percent": round(100 * u["skill_vs_corrected_gfs"], 1), "better_than_climatology_percent": round(100 * u["skill_vs_climatology"], 1), "roc_auc": u["roc_auc"], "brier": u["brier"]}}


def _correction(models: Models, card: dict, model: xgb.Booster, c: Context) -> tuple[list[int], np.ndarray, np.ndarray]:
    idx = list(c.hours())
    x = np.stack([c.hour_row(i) for i in idx])
    for row in x:
        models.watch(card, row)
    base = np.array([c.base(i) for i in idx])
    return idx, base, base + model.predict(booster(model, card, x))


def temperature(models: Models, card: dict, model: xgb.Booster, c: Context) -> dict:
    idx, base, fixed = _correction(models, card, model, c)
    u = card["metrics"]["unseen_places_and_time"]
    return {
        "hours": [{"time": iso(c.run + timedelta(hours=int(fx.LEADS[i]))), "gfs_temperature_c": round(float(b), 1), "corrected_temperature_c": round(float(f), 1), "correction_temperature_c": round(float(f - b), 1)} for i, b, f in zip(idx, base, fixed)],
        "skill": {"tested_on": "places and time not used in training, January to August 2025", "temperature_error_c": u["corrected"]["mae"], "gfs_temperature_error_c": u["gfs_at_height"]["mae"]},
        "notes": ["This corrects NOAA GFS only. It does not change the forecast shown elsewhere in WeatherGPT."] + (["The height of the place was not given, so the height of the model's ground was used."] if math.isnan(c.elevation) else []),
    }


def confidence(models: Models, card: dict, model: xgb.Booster, c: Context) -> dict:
    tcard, tmodel = models.get("temperature")
    idx, _, fixed = _correction(models, tcard, tmodel, c)
    size = np.maximum(0.3, model.predict(booster(model, card, np.stack([c.hour_row(i) for i in idx]))))
    half, mean = size * card["calibration"]["factor_80"], size * card["calibration"]["factor_mean"]
    u = card["metrics"]["unseen_places_and_time"]
    return {
        "hours": [{"time": iso(c.run + timedelta(hours=int(fx.LEADS[i]))), "expected_error_temperature_c": round(float(e), 1), "low_temperature_c": round(float(f - h), 1), "high_temperature_c": round(float(f + h), 1)} for i, e, h, f in zip(idx, mean, half, fixed)],
        "skill": {"tested_on": "places and time not used in training, January to August 2025", "measured_value_inside_interval_percent": round(100 * u["coverage_of_80_interval"], 1)},
        "notes": ["The measured temperature is expected inside the interval four times out of five."],
    }


def anomaly(models: Models, card: dict, data, c: Context) -> dict:
    p = math.pi / 180
    lat, lon = data["lat"].astype(float), data["lon"].astype(float)
    a = np.sin((lat - c.lat) * p / 2) ** 2 + np.cos(lat * p) * math.cos(c.lat * p) * np.sin((lon - c.lon) * p / 2) ** 2
    km = 12742 * np.arcsin(np.sqrt(a))
    height = c.ground if math.isnan(c.elevation) else c.elevation
    near = (km <= card["coverage"]["max_distance_km"]) & (np.abs(data["elevation"] - height) <= card["coverage"]["max_height_difference_m"])
    if not near.any():
        raise Unavailable("No station with a long record lies within 75 km at a similar height.")
    s = int(np.argmin(np.where(near, km, np.inf)))
    idx = [i for i in c.hours()][: fx.STEPS]
    if len(idx) < fx.STEPS:
        raise Unavailable("The newest forecast run no longer covers a full day.")
    try:
        tcard, tmodel = models.get("temperature")
        c2 = Context(c.v, c.ground, c.run, c.lat, c.lon, float(data["elevation"][s]), c.now)
        t = float(_correction(models, tcard, tmodel, c2)[2][: fx.STEPS].mean())
    except Unavailable:
        t = float(np.mean([c.base(i) for i in idx]))
    begin = c.run + timedelta(hours=int(fx.LEADS[idx[0]]))
    day = np.array([(begin + timedelta(hours=12)).timetuple().tm_yday])
    z = float(fx.score(data["params"][s][None].astype(float), day, np.array([t]))[0])
    usual = float((fx.waves(day) @ data["params"][s][:5].astype(float))[0])
    low, high = card["calibration"]["low"], card["calibration"]["high"]
    models.served[card["name"]] += 1
    return {
        "anomaly": {"unusual": bool(z < low or z > high), "direction": "warmer" if t > usual else "colder", "day_mean_temperature_c": round(t, 1), "usual_day_mean_temperature_c": round(usual, 1), "difference_temperature_c": round(t - usual, 1), "score": round(z, 2),
                    "station": str(data["station"][s]), "station_distance_km": round(float(km[s]), 0), "day_start": iso(begin)},
        "skill": {"tested_on": "2023 and 2024", "unseen_days_flagged_percent": round(100 * card["metrics"]["days_seen_by_neither_2023_2024"]["baseline"]["flagged_share"], 1)},
        "notes": ["Compares the forecast mean of the next 24 hours with ten years at the station. Forecasts are flagged a little more often than measurements."],
    }
