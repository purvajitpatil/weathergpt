"""Is a day unusually warm or cold for the place and the time of the year?

    python train_anomaly.py --climatology /data/clim/gsod.parquet --data /data/set --version 2026.12.1

Two ways are compared on days neither has seen (2023 and 2024):
  baseline           distance from the station's own yearly curve, in units of its usual day-to-day spread
  isolation forest   scikit-learn, on temperature, season and latitude

There is no list of "true" anomalies to score against, and none is invented. What can be measured is whether the
share of flagged days stays at the intended 2%, evenly over seasons and stations, and how often a known fault, a shift
of 10 degrees put into real days, is found.
"""
from __future__ import annotations

import argparse
import io
import json
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pandas as pd
from sklearn.ensemble import IsolationForest

import features40 as fx
from features40 import score, waves
from registry import Registry

STATIONS = Path(__file__).parent / "data" / "stations.csv"
RATE = 0.02
MIN_DAYS = 1200


def fit_station(day: np.ndarray, t: np.ndarray) -> np.ndarray:
    """Ten numbers: a yearly curve with two waves for the mean, and one for the logarithm of the spread."""
    w = waves(day)
    mean = np.linalg.lstsq(w, t, rcond=None)[0]
    rest = np.abs(t - w @ mean)
    # E|x| of a normal distribution is 0.798 sd; the log is fitted so that the spread stays positive.
    month = np.minimum(11, (np.asarray(day) - 1) // 31)
    sd = np.array([rest[month == m].mean() / 0.798 if (month == m).sum() > 20 else rest.mean() / 0.798 for m in range(12)])
    centre = np.arange(12) * 30.5 + 15
    return np.concatenate([mean, np.linalg.lstsq(waves(centre), np.log(np.maximum(sd, 0.3)), rcond=None)[0]])


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--climatology", type=Path, required=True)
    ap.add_argument("--data", type=Path, required=True)
    ap.add_argument("--version", required=True)
    ap.add_argument("--out", type=Path, default=Path("registry"))
    a = ap.parse_args()
    st = pd.read_csv(STATIONS, dtype={"station": str})
    index = {s: i for i, s in enumerate(st.station)}
    d = pd.read_parquet(a.climatology)
    d["s"] = d.station.astype(str).map(index)
    d["day"], d["year"], d["month"] = d.date.dt.day_of_year, d.date.dt.year, d.date.dt.month
    learn, test = d[d.year <= 2022], d[d.year >= 2023]
    params = np.full((len(st), 10), np.nan)
    for s, g in learn.groupby("s"):
        if len(g) >= MIN_DAYS:
            params[s] = fit_station(g.day.values, g.t.values)
    use = ~np.isnan(params[:, 0])
    learn, test = learn[use[learn.s]], test[use[test.s]]
    z_learn = score(params[learn.s], learn.day.values, learn.t.values)
    low, high = (float(q) for q in np.quantile(z_learn, [RATE / 2, 1 - RATE / 2]))
    z = score(params[test.s], test.day.values, test.t.values)
    flag = (z < low) | (z > high)

    lat = st.lat.values
    fe = lambda x: np.column_stack([x.t, *fx.season(x.day.values, lat[x.s]), np.abs(lat[x.s])])
    forest = IsolationForest(n_estimators=100, max_samples=4096, contamination=RATE, random_state=4, n_jobs=-1).fit(fe(learn.sample(100_000, random_state=1)))
    sample = test.assign(flag=flag, z=z).sample(100_000, random_state=2)
    forest_flag = forest.predict(fe(sample)) == -1

    def describe(x: pd.DataFrame, f: np.ndarray) -> dict:
        g = x.assign(f=f)
        by_station = g.groupby("s").f.agg(["mean", "size"]).query("size >= 50")["mean"]
        return {"flagged_share": round(float(f.mean()), 4), "by_month_lowest": round(float(g.groupby("month").f.mean().min()), 4), "by_month_highest": round(float(g.groupby("month").f.mean().max()), 4),
                "stations_with_more_than_10_percent_flagged": round(float((by_station > 0.1).mean()), 4)}

    found = {}
    for shift in (-10, 10):
        moved = sample.assign(t=sample.t + shift)
        zm = score(params[moved.s], moved.day.values, moved.t.values)
        found[f"{shift:+d} C"] = {"baseline": round(float(((zm < low) | (zm > high)).mean()), 4), "isolation_forest": round(float((forest.predict(fe(moved)) == -1).mean()), 4)}

    # In use the day comes from the forecast, so the flags are also counted with GFS as the input, in 2025.
    w = np.load(a.data / "window.npz")
    new = (w["run"] >= np.datetime64("2025-01-01")) & use[w["station"]] & (w["x"][:, fx.WINDOW_FEATURES.index("lead_h")] <= 27)
    s_new, x_new = w["station"][new], w["x"][new]
    oro = x_new[:, fx.WINDOW_FEATURES.index("orography_m")]
    t_new = fx.at_height(x_new[:, fx.WINDOW_FEATURES.index("t_mean")], st.elevation_m.values[s_new], oro)
    day_new = pd.DatetimeIndex(w["run"][new] + np.timedelta64(18, "h")).day_of_year.values
    z_new = score(params[s_new], day_new, t_new)
    base = describe(sample, sample.flag.values)
    metrics = {
        "days_seen_by_neither_2023_2024": {"baseline": base, "isolation_forest": describe(sample, forest_flag)}, "found_after_a_shift_of": found,
        "with_forecast_as_input_2025": {"n": int(len(z_new)), "flagged_share": round(float(((z_new < low) | (z_new > high)).mean()), 4)},
    }
    better = min(v["baseline"] for v in found.values()) > max(v["isolation_forest"] for v in found.values())
    passed = 0.01 <= base["flagged_share"] <= 0.04 and better
    buffer = io.BytesIO()
    np.savez_compressed(buffer, station=np.array(st["name"][use].tolist()), lat=st.lat.values[use].astype(np.float32), lon=st.lon.values[use].astype(np.float32), elevation=st.elevation_m.values[use].astype(np.float32), params=params[use].astype(np.float32))
    card = {
        "name": "temperature-anomaly", "version": a.version, "definition": "A day whose mean temperature lies outside the range that holds 98% of the days at the nearest station at this time of the year", "kind": "distance from the usual, in units of the usual spread",
        "dataset": {"name": "gsod-2015-2024/1", "days": int(len(learn)), "stations": int(use.sum())}, "provenance": [{"name": "NOAA Global Summary of the Day", "url": "https://registry.opendata.aws/noaa-gsod/", "licence": "US government data set"}],
        "feature_schema": "gsod-daily-mean/1", "features": ["t_mean", "day_of_year", "station"], "training_period": ["2015-01-01", "2022-12-31"], "test_period": ["2023-01-01", "2024-12-31"],
        "coverage": {"area": "within 75 km and 300 m of height of one of the stations", "max_distance_km": 75, "max_height_difference_m": 300}, "config": {"method": "yearly curve with two waves for mean and spread"},
        "calibration": {"method": "limits hold 98% of the days 2015 to 2022", "low": low, "high": high}, "metrics": metrics, "baselines": ["isolation forest"],
        "gate": {"passed": bool(passed), "rule": "1 to 4% of unseen days flagged, and a shift of 10 degrees found more often than by the isolation forest",
                 "reason": f"{base['flagged_share']:.1%} of unseen days flagged; a shift of 10 degrees found in {min(v['baseline'] for v in found.values()):.0%} or more, by the isolation forest in {max(v['isolation_forest'] for v in found.values()):.0%} or fewer"},
        "created_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
    }
    Registry(a.out).register(card, {"climatology.npz": buffer.getvalue()})
    print(json.dumps(metrics, indent=1), card["gate"], len(buffer.getvalue()))


if __name__ == "__main__":
    main()
