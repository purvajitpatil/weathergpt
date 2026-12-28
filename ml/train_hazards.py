"""Train and honestly evaluate the global hazard models.

Three separate targets (see features.HAZARDS), each an XGBoost classifier with Platt calibration.

Leakage controls
  * temporal: fit on 2024-01..2025-06, calibrate on 2025-07..08, test on 2025-09..12,
    with a 24 h gap at every boundary because the labels look up to 24 h ahead;
  * geographic: 5-fold GroupKFold by city, so every city is scored by a model that never saw it;
  * external (rain_6h): Open-Meteo archive rows for Indian cities that are not in the training set.
Every score is reported beside a climatology baseline.

    python ml/train_hazards.py [--power-dir DIR]
"""
from __future__ import annotations

import argparse
import json
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pandas as pd
import xgboost as xgb
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import average_precision_score, brier_score_loss, confusion_matrix, roc_auc_score
from sklearn.model_selection import GroupKFold

from features import FEATURES, HAZARDS
from fetch_power import CITIES, RAW_DIR

HERE = Path(__file__).parent
OUT = HERE / "hazards"
PARAMS = dict(max_depth=5, eta=0.06, subsample=0.8, colsample_bytree=0.8, min_child_weight=20,
              reg_lambda=2.0, objective="binary:logistic", eval_metric="logloss", tree_method="hist", seed=42, nthread=4)
ROUNDS = 300


def add_features(d: pd.DataFrame) -> pd.DataFrame:
    solar = (d.time.dt.hour + d.lon / 15.0) % 24
    doy = d.time.dt.day_of_year + np.where(d.lat < 0, 182.6, 0)
    d["hour_sin"], d["hour_cos"] = np.sin(2 * np.pi * solar / 24), np.cos(2 * np.pi * solar / 24)
    d["season_sin"], d["season_cos"] = np.sin(2 * np.pi * doy / 365.25), np.cos(2 * np.pi * doy / 365.25)
    d["abs_lat"] = d.lat.abs()
    d["dewpoint_depression_c"] = d.temp_c - d.dewpoint_c
    return d


def future(s: pd.Series, hours: int, how: str) -> pd.Series:
    """Aggregate over the NEXT `hours` hours, excluding the current one."""
    r = s[::-1].rolling(hours, min_periods=hours)
    return (r.sum() if how == "sum" else r.max())[::-1].shift(-1)


def load_power(raw: Path) -> pd.DataFrame:
    frames = []
    for city, (lat, lon) in CITIES.items():
        parts = []
        for f in sorted(raw.glob(f"{city}_*.json")):
            doc = json.loads(f.read_text())
            p = pd.DataFrame(doc["properties"]["parameter"]).replace(-999.0, np.nan)
            p["elev"] = doc["geometry"]["coordinates"][2]
            parts.append(p)
        d = pd.concat(parts)
        d["time"] = pd.to_datetime(d.index, format="%Y%m%d%H")
        d = d.sort_values("time").reset_index(drop=True)
        o = pd.DataFrame({"time": d.time, "city": city, "lat": lat, "lon": lon, "temp_c": d.T2M,
                          "humidity_pct": d.RH2M, "dewpoint_c": d.T2MDEW, "wind_kmh": d.WS10M * 3.6,
                          "cloud_pct": d.CLOUD_AMT})
        o["pressure_msl_hpa"] = d.PS * 10 * np.exp(d.elev / (29.27 * (d.T2M + 273.15)))
        o["rain_6h"] = (future(d.PRECTOTCORR, 6, "sum") >= 1).where(future(d.PRECTOTCORR, 6, "sum").notna())
        o["heavy_rain_24h"] = (future(d.PRECTOTCORR, 24, "sum") >= 20).where(future(d.PRECTOTCORR, 24, "sum").notna())
        w = future(d.WS10M * 3.6, 24, "max")
        o["strong_wind_24h"] = (w >= 39).where(w.notna())
        frames.append(o)
    return add_features(pd.concat(frames, ignore_index=True))


def load_external() -> pd.DataFrame:
    """Open-Meteo archive (local time stamps, UTC+5:30), cities absent from the training list."""
    d = pd.read_csv(HERE / "data" / "real_weather_data.csv")
    d = d[~d.city.isin(["Mumbai", "Delhi", "New Delhi", "Chennai"])]
    out = []
    for city, g in d.groupby("city"):
        g = g.sort_values("timestamp")
        o = pd.DataFrame({"time": pd.to_datetime(g.timestamp) - pd.Timedelta(minutes=330), "city": city, "lat": g.lat,
                          "lon": g.lon, "temp_c": g.temp_celsius, "humidity_pct": g.humidity_percent,
                          "dewpoint_c": g.dew_point_celsius, "wind_kmh": g.wind_speed_kmh,
                          "cloud_pct": g.cloud_cover_percent, "pressure_msl_hpa": g.pressure_hpa})
        f = future(g.precipitation_mm, 6, "sum")
        o["rain_6h"] = (f >= 1).where(f.notna())
        out.append(o)
    return add_features(pd.concat(out, ignore_index=True))


def fit(d: pd.DataFrame, y: pd.Series) -> xgb.Booster:
    return xgb.train(PARAMS, xgb.DMatrix(d[FEATURES], y), num_boost_round=ROUNDS)


def margin(b: xgb.Booster, d: pd.DataFrame) -> np.ndarray:
    return b.predict(xgb.DMatrix(d[FEATURES]), output_margin=True)


def calibrate(m: np.ndarray, y: np.ndarray) -> tuple[float, float]:
    lr = LogisticRegression(C=1e6).fit(m.reshape(-1, 1), y)
    return float(lr.coef_[0][0]), float(lr.intercept_[0])


def prob(m: np.ndarray, ab: tuple[float, float]) -> np.ndarray:
    return 1 / (1 + np.exp(-(ab[0] * m + ab[1])))


def score(y: np.ndarray, p: np.ndarray, base_rate: float, threshold: float) -> dict:
    brier, ref = brier_score_loss(y, p), brier_score_loss(y, np.full(len(y), base_rate))
    tn, fp, fn, tp = confusion_matrix(y, p >= threshold, labels=[0, 1]).ravel()
    bins = np.clip((p * 10).astype(int), 0, 9)
    return {
        "samples": int(len(y)), "positive_rate": round(float(y.mean()), 4),
        "roc_auc": round(roc_auc_score(y, p), 4), "pr_auc": round(average_precision_score(y, p), 4),
        "brier": round(brier, 4), "brier_climatology": round(ref, 4), "brier_skill": round(1 - brier / ref, 4),
        "threshold": round(threshold, 3), "precision": round(tp / max(tp + fp, 1), 4), "recall": round(tp / max(tp + fn, 1), 4),
        "confusion_matrix": {"tn": int(tn), "fp": int(fp), "fn": int(fn), "tp": int(tp)},
        "calibration": [{"bin": f"{b/10:.1f}-{(b+1)/10:.1f}", "predicted": round(float(p[bins == b].mean()), 3),
                         "observed": round(float(y[bins == b].mean()), 3), "n": int((bins == b).sum())}
                        for b in range(10) if (bins == b).any()],
    }


def best_threshold(y: np.ndarray, p: np.ndarray) -> float:
    grid = np.linspace(0.05, 0.8, 76)
    f1 = [2 * ((p >= t) & (y == 1)).sum() / max((p >= t).sum() + (y == 1).sum(), 1) for t in grid]
    return float(grid[int(np.argmax(f1))])


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--power-dir", type=Path, default=RAW_DIR)
    data = load_power(ap.parse_args().power_dir)
    external = load_external()
    OUT.mkdir(exist_ok=True)
    now = datetime.now(timezone.utc)
    card = {
        "model_version": f"hazard-global-{now:%Y%m%d}", "created_at": now.isoformat(timespec="seconds"),
        "algorithm": f"XGBoost {xgb.__version__} with Platt calibration", "features": FEATURES,
        "training_data": "NASA POWER hourly (MERRA-2 reanalysis), 40 cities worldwide",
        "training_period": "2024-01-01 to 2025-06-30", "calibration_period": "2025-07-01 to 2025-08-31",
        "test_period": "2025-09-01 to 2025-12-31", "cities": sorted(CITIES),
        "validation": "temporal hold-out with 24 h gaps, 5-fold leave-cities-out, external Open-Meteo archive (rain_6h)",
        "limitations": [
            "Predicts from current conditions only. It does not see a numerical forecast, so the provider's precipitation probability is normally the better guide.",
            "Reanalysis smooths local extremes: convective downpours and gusts are under-represented in the labels.",
            "Trained on reanalysis but served with forecast-model inputs, so a small input shift is expected.",
            "Coastal, mountain and small-island points far from the 40 training cities are the least certain.",
            "Not an official warning and not a substitute for one.",
        ],
        "hazards": {},
    }
    gap = pd.Timedelta(hours=24)
    for hazard, definition in HAZARDS.items():
        d = data.dropna(subset=[hazard, "temp_c"]).copy()
        d["y"] = d[hazard].astype(int)
        tr = d[d.time < pd.Timestamp("2025-07-01") - gap]
        ca = d[(d.time >= "2025-07-01") & (d.time < pd.Timestamp("2025-09-01") - gap)]
        te = d[d.time >= "2025-09-01"]
        base = float(tr.y.mean())
        booster = fit(tr, tr.y)
        ab = calibrate(margin(booster, ca), ca.y.values)
        thr = best_threshold(ca.y.values, prob(margin(booster, ca), ab))
        entry = {"definition": definition, "calibration_params": ab, "threshold": thr,
                 "temporal_holdout": score(te.y.values, prob(margin(booster, te), ab), base, thr)}
        # Leave-cities-out: calibrated on the held-in cities' calibration window only.
        oof_y, oof_p = [], []
        for a, b in GroupKFold(5).split(d, d.y, d.city):
            held_in, held_out = set(d.city.iloc[a]), set(d.city.iloc[b])
            m = fit(tr[tr.city.isin(held_in)], tr[tr.city.isin(held_in)].y)
            c, t = ca[ca.city.isin(held_in)], te[te.city.isin(held_out)]
            oof_y.append(t.y.values)
            oof_p.append(prob(margin(m, t), calibrate(margin(m, c), c.y.values)))
        entry["unseen_cities"] = score(np.concatenate(oof_y), np.concatenate(oof_p), base, thr)
        if hazard == "rain_6h":
            e = external.dropna(subset=[hazard])
            entry["external_open_meteo_india"] = score(e[hazard].astype(int).values, prob(margin(booster, e), ab), base, thr)
        gain = booster.get_score(importance_type="total_gain")
        tot = sum(gain.values())
        entry["importance"] = {k: round(v / tot, 4) for k, v in sorted(gain.items(), key=lambda kv: -kv[1])}
        booster.save_model(OUT / f"{hazard}.json")
        card["hazards"][hazard] = entry
        for k in ("temporal_holdout", "unseen_cities", "external_open_meteo_india"):
            if k in entry:
                print(hazard, k, {x: entry[k][x] for x in ("samples", "positive_rate", "roc_auc", "pr_auc", "brier", "brier_skill", "precision", "recall")}, flush=True)
    (OUT / "model_card.json").write_text(json.dumps(card, indent=2))


if __name__ == "__main__":
    main()
