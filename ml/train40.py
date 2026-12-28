"""Trains and judges the 4.0 models.

    python train40.py --data /data/set --other-runs /data/set06 --version 2026.12.1 --out registry [--only rain]

Time is split by the start of the forecast run, never at random:
  2023-01 .. 2024-12   training, with three rolling-origin folds
  2025-01 .. 2025-08   test. It was looked at several times while the method was being developed, so its numbers may
                       be a little too good.
  2022, 150 days       confirmation. No choice was made on it, and a model has to pass here too (--confirm).
One station in five, chosen by 5 degree block, is left out of all training. The headline numbers are for those
stations in the test period: a place and a time the model has not seen. Between two periods three days are left out,
because a forecast reaches 60 hours ahead.

A model becomes active only if it beats the plain forecast, itself corrected on the same training data, and the
local climatology, with a 95% interval above zero.
"""
from __future__ import annotations

import argparse
import json
import time
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pandas as pd
import xgboost as xgb
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import average_precision_score, roc_auc_score

import features40 as fx
from registry import Registry
from train_shared import start_terms

TEST_FROM = np.datetime64("2025-01-01")
GAP = np.timedelta64(3, "D")
FOLDS = [("2023-07-01", "2024-01-01"), ("2024-01-01", "2024-07-01"), ("2024-07-01", "2025-01-01")]
STATIONS = Path(__file__).parent / "data" / "stations.csv"
CLASS_PARAMS = dict(objective="binary:logistic", tree_method="hist", max_depth=6, eta=0.06, min_child_weight=60, subsample=0.7, colsample_bytree=0.7, reg_lambda=5.0, max_bin=128, seed=4)
REG_PARAMS = CLASS_PARAMS | dict(objective="reg:absoluteerror")
MAX_ROUNDS = 500
# What tells a model where it is. Useful at the training stations, possibly misleading elsewhere.
PLACE_FEATURES = {"abs_lat", "orography_m"}
# "start" means that the trees begin at the corrected forecast and learn only what it misses.
CHOICES = [(depth, places, start) for depth in (4, 6) for places in (True, False) for start in (True, False)]

HAZARDS = {
    "rain": dict(definition="At least 1 mm of precipitation within 24 hours", target=lambda d: d["rain"] >= 1, value="rain", rule=("a three hour step of 1.5 mm or more", lambda x: x[:, 1] >= 1.5), gfs=lambda x, d: x[:, 0] >= 1, amount=0, unit="mm"),
    "heavy-rain": dict(definition="Heavy rain within 24 hours: at least 64.5 mm in the Indian region (India Meteorological Department), at least 50 mm elsewhere", target=lambda d: d["rain"] >= d["limit"], value="rain",
                       rule=("20 mm or more in 24 hours", lambda x: x[:, 0] >= 20), gfs=lambda x, d: x[:, 0] >= d["limit"], amount=0, unit="mm"),
    "strong-wind": dict(definition="A 10 minute mean wind of at least 39 km/h (Beaufort 6) within 24 hours", target=lambda d: d["wind"] >= 39, value="wind", rule=("forecast wind of 50 km/h or more", lambda x: x[:, 7] * 3.6 >= 50),
                        gfs=lambda x, d: x[:, 7] * 3.6 >= 39, amount=7, unit="km/h"),
}
PROVENANCE = [
    {"name": "NOAA GFS 0.5 degree forecasts, 18Z runs", "url": "https://registry.opendata.aws/noaa-gfs-bdp-pds/", "licence": "US government work"},
    {"name": "NOAA Integrated Surface Database, Global Hourly", "url": "https://registry.opendata.aws/noaa-isd/", "licence": "US government data set; some national reports fall under WMO Resolution 40"},
]


def holdout_stations(st: pd.DataFrame) -> np.ndarray:
    """One 5 degree block in five. A whole block goes together, so that a neighbour cannot give the answer away."""
    cell = (np.floor(st.lat / 5) * 1000 + np.floor(st.lon / 5)).astype(int)
    blocks = np.sort(cell.unique())
    chosen = np.random.default_rng(11).permutation(blocks)[: len(blocks) // 5]
    return np.isin(cell, chosen)


def inner_parts(st: pd.DataFrame, held: np.ndarray) -> np.ndarray:
    """Splits the training stations into three groups of whole blocks, one for each rolling fold."""
    cell = (np.floor(st.lat / 5) * 1000 + np.floor(st.lon / 5)).astype(int)
    blocks = np.random.default_rng(12).permutation(np.sort(cell[~held].unique()))
    group = dict(zip(blocks, np.arange(len(blocks)) % len(FOLDS)))
    return np.array([group.get(c, -1) for c in cell])


def unusable_rain(d: dict) -> list[int]:
    """Stations whose 24 hour totals cannot be right: they hardly follow the weather, or their long-run mean is absurd."""
    g = pd.DataFrame({"s": d["station"], "r": d["rain"], "f": d["x"][:, 0]}).dropna()
    bad = []
    for s, x in g.groupby("s"):
        c = np.corrcoef(np.sqrt(x.r), np.sqrt(x.f))[0, 1] if x.r.std() > 0 and x.f.std() > 0 else 0
        ratio = x.r.mean() / max(x.f.mean(), 0.05)
        if len(x) < 100 or not (0.1 <= ratio <= 6) or c < 0.2 or (c < 0.4 and ratio > 2.5):
            bad.append(int(s))
    return bad


def logit(p: np.ndarray) -> np.ndarray:
    p = np.clip(p, 1e-6, 1 - 1e-6)
    return np.log(p / (1 - p))


def platt(margin: np.ndarray, y: np.ndarray) -> tuple[float, float]:
    m = LogisticRegression(alpha=1e-6).fit(margin[:, None], y)
    return float(m.coef_[0, 0]), float(m.intercept_[0])


def sigmoid(z: np.ndarray) -> np.ndarray:
    return 1 / (1 + np.exp(-z))


def climatology(y: np.ndarray, station: np.ndarray, month: np.ndarray, learn: np.ndarray, n_stations: int, weight: float = 20) -> np.ndarray:
    """Rate for each station and month in the training period, pulled towards the overall monthly rate when there are few days."""
    key = station.astype(int) * 12 + month - 1
    n = np.bincount(key[learn], minlength=n_stations * 12)
    k = np.bincount(key[learn], weights=y[learn].astype(float), minlength=n_stations * 12)
    overall = np.bincount(month[learn] - 1, weights=y[learn].astype(float), minlength=12) / np.maximum(1, np.bincount(month[learn] - 1, minlength=12))
    rate = (k + weight * np.tile(overall, n_stations)) / (n + weight)
    return rate[key]


def block_skill(loss: np.ndarray, reference: np.ndarray, run: np.ndarray, times: int = 300) -> list[float]:
    """95% interval of 1 - loss/reference, drawing whole weeks, because neighbouring days and stations are alike."""
    week = (run.astype("datetime64[D]").astype(int)) // 7
    _, w = np.unique(week, return_inverse=True)
    a, b = np.bincount(w, loss), np.bincount(w, reference)
    pick = np.random.default_rng(1).integers(0, len(a), (times, len(a)))
    return [round(float(q), 4) for q in np.quantile(1 - a[pick].sum(1) / b[pick].sum(1), [0.025, 0.975])]


def reliability(p: np.ndarray, y: np.ndarray, bins: int = 10) -> list[dict]:
    i = np.minimum((p * bins).astype(int), bins - 1)
    return [{"from": b / bins, "to": (b + 1) / bins, "n": int((i == b).sum()), "forecast": round(float(p[i == b].mean()), 4), "observed": round(float(y[i == b].mean()), 4)} for b in range(bins) if (i == b).sum() >= 30]


def yes_no(flag: np.ndarray, y: np.ndarray) -> dict:
    tp, fp, fn = int((flag & y).sum()), int((flag & ~y).sum()), int((~flag & y).sum())
    p, r = tp / max(1, tp + fp), tp / max(1, tp + fn)
    return {"precision": round(p, 4), "recall": round(r, 4), "f1": round(2 * p * r / max(1e-9, p + r), 4)}


def probability_metrics(p: np.ndarray, y: np.ndarray) -> dict:
    return {"n": len(y), "events": int(y.sum()), "rate": round(float(y.mean()), 5), "brier": round(float(np.mean((p - y) ** 2)), 5), "roc_auc": round(float(roc_auc_score(y, p)), 4) if 0 < y.sum() < len(y) else None,
            "pr_auc": round(float(average_precision_score(y, p)), 4) if y.sum() else None}


def previous(d: dict, y: np.ndarray) -> np.ndarray:
    """Persistence: the same 24 hours of the last day that was over when the run started."""
    days = -(-(fx.LEADS[d["start"]] + 24) // 24)
    now = pd.MultiIndex.from_arrays([d["station"], d["start"], d["run"] - days.astype("timedelta64[D]").astype("timedelta64[h]")])
    known = pd.Series(y.astype(float), index=pd.MultiIndex.from_arrays([d["station"], d["start"], d["run"]]))
    return known[~known.index.duplicated()].reindex(now).values


def train_hazard(name: str, spec: dict, d: dict, other: dict, confirm: dict, held: np.ndarray, version: str, reg: Registry) -> None:
    t = time.time()
    st_bad = unusable_rain(d) if spec["value"] == "rain" else []

    def prepare(d: dict) -> tuple[dict, np.ndarray]:
        ok = ~np.isnan(d[spec["value"]]) & ~np.isin(d["station"], st_bad)
        d = {k: v[ok] for k, v in d.items()}
        d["x"] = np.column_stack([d["x"], d["limit"]]) if name == "heavy-rain" else d["x"]
        return d, spec["target"](d)

    d, y = prepare(d)
    names = fx.WINDOW_FEATURES + (["limit_mm"] if name == "heavy-rain" else [])
    month = pd.DatetimeIndex(d["run"]).month.values
    unseen = held[d["station"]]
    train = (d["run"] < TEST_FROM - GAP) & ~unseen
    test = d["run"] >= TEST_FROM
    x = d["x"]

    def matrix(rows: np.ndarray, use: list[str], line: LogisticRegression | None) -> xgb.DMatrix:
        return xgb.DMatrix(x[rows][:, [names.index(n) for n in use]], y[rows], feature_names=use, base_margin=None if line is None else line.decision_function(terms(x[rows])))

    without = [n for n in names if n not in PLACE_FEATURES]

    # The provider's forecast, corrected with a logistic curve on the same training rows. This is the baseline to beat.
    def terms(x: np.ndarray) -> np.ndarray:
        return start_terms(x, name, spec["unit"], spec["amount"])

    def corrected(rows: np.ndarray) -> LogisticRegression:
        return LogisticRegression(alpha=1e-3, max_iter=500).fit(terms(x[rows]), y[rows])

    # Rolling origin: train on the past, judge on the next half year. As the service answers for places without a
    # station, the judged stations are left out of the fold's training too.
    part = inner_parts(pd.read_csv(STATIONS), held)[d["station"]]

    def fold(i: int, depth: int, use: list[str], start: bool) -> tuple[np.ndarray, xgb.Booster, int, np.ndarray]:
        a, b = FOLDS[i]
        fit = train & (d["run"] < np.datetime64(a) - GAP) & (part != i)
        val = train & (d["run"] >= np.datetime64(a)) & (d["run"] < np.datetime64(b) - GAP) & (part == i)
        line = corrected(fit) if start else None
        m = xgb.train({**CLASS_PARAMS, "max_depth": depth}, matrix(fit, use, line), MAX_ROUNDS, evals=[(matrix(val, use, line), "val")], early_stopping_rounds=30, verbose_eval=False)
        margin = m.predict(matrix(val, use, line), output_margin=True, iteration_range=(0, m.best_iteration + 1))
        return val, m, m.best_iteration + 1, margin

    # Depth and the use of place features are chosen on the last two folds, inside the training period.
    tried = []
    for depth, places, start in CHOICES:
        losses = [fold(i, depth, names if places else without, start)[1].best_score for i in (1, 2)]
        tried.append({"depth": depth, "place_features": places, "starts_at_corrected_forecast": start, "log_loss": round(float(np.mean(losses)), 5)})
    best = min(tried, key=lambda t: t["log_loss"])
    use = names if best["place_features"] else without
    columns = [names.index(n) for n in use]
    chosen = {**CLASS_PARAMS, "max_depth": best["depth"]}
    oof, rounds, folds = np.full(len(y), np.nan), [], []
    for i, (a, b) in enumerate(FOLDS):
        val, m, n, oof[val] = fold(i, best["depth"], use, best["starts_at_corrected_forecast"])
        rounds.append(n)
        folds.append({"from": a, "to": b, "trees": n, **probability_metrics(sigmoid(oof[val]), y[val])})
    n_trees = int(np.median(rounds))
    line = corrected(train)
    start = line if best["starts_at_corrected_forecast"] else None
    model = xgb.train(chosen, matrix(train, use, start), n_trees)
    known = ~np.isnan(oof)
    a, b = platt(oof[known], y[known])
    predict = lambda x: sigmoid(a * model.predict(xgb.DMatrix(x[:, columns], feature_names=use, base_margin=None if start is None else start.decision_function(terms(x))), output_margin=True) + b)
    p, plain = predict(x[test]), line.predict_proba(terms(x[test]))[:, 1]
    # The decision threshold with the best F1 on the rolling folds. It is not tuned on the test.
    cal = sigmoid(a * oof[known] + b)
    grid = np.linspace(0.02, 0.7, 69)
    threshold = float(grid[np.argmax([yes_no(cal >= g, y[known])["f1"] for g in grid])])

    # Climatology gets the station's own past, which the model never has for a held-out station.
    clim = climatology(y, d["station"], month, d["run"] < TEST_FROM - GAP, len(held))[test]
    persist = previous(d, y)[test]
    yt, xt, run_t = y[test], x[test], d["run"][test]
    dt = {k: v[test] for k, v in d.items() if k != "x"}
    raw_flag, rule_flag = spec["gfs"](xt, dt), spec["rule"][1](xt)

    def judge(m: np.ndarray) -> dict:
        se, sp, sc = (p[m] - yt[m]) ** 2, (plain[m] - yt[m]) ** 2, (clim[m] - yt[m]) ** 2
        pm = m & ~np.isnan(persist)
        return {
            **probability_metrics(p[m], yt[m]), **yes_no(p[m] >= threshold, yt[m]),
            "skill_vs_corrected_gfs": round(float(1 - se.sum() / sp.sum()), 4), "skill_vs_corrected_gfs_95": block_skill(se, sp, run_t[m]),
            "skill_vs_climatology": round(float(1 - se.sum() / sc.sum()), 4), "skill_vs_climatology_95": block_skill(se, sc, run_t[m]),
            "baselines": {
                "corrected_gfs": {**probability_metrics(plain[m], yt[m])}, "climatology": probability_metrics(clim[m], yt[m]),
                "gfs_yes_no": {"brier": round(float(np.mean((raw_flag[m] - yt[m].astype(float)) ** 2)), 5), **yes_no(raw_flag[m], yt[m])},
                "rules_3_0": {"rule": spec["rule"][0], **yes_no(rule_flag[m], yt[m])},
                "persistence": {"n": int(pm.sum()), "brier": round(float(np.mean((persist[pm] - yt[pm]) ** 2)), 5), **yes_no(persist[pm] == 1, yt[pm])},
            },
        }

    un, india = unseen[test], fx.in_indian_region(*(pd.read_csv(STATIONS)[["lat", "lon"]].values[d["station"][test]].T))
    mt = month[test]
    lead = xt[:, names.index("lead_h")]
    brief = lambda m: {k: v for k, v in judge(m).items() if k in ("n", "events", "brier", "roc_auc", "pr_auc", "f1", "skill_vs_corrected_gfs", "skill_vs_climatology")} if m.sum() > 300 and yt[m].sum() >= 10 else {"n": int(m.sum()), "events": int(yt[m].sum())}
    metrics = {
        "unseen_places_and_time": judge(un), "seen_places_new_time": judge(~un), "rolling_origin": folds,
        "by_season": {s: brief(np.isin(mt, ms)) for s, ms in {"January to March": [1, 2, 3], "April to June": [4, 5, 6], "July and August": [7, 8]}.items()},
        "by_lead": {"day 1": brief(lead < 27), "day 2": brief(lead >= 27)}, "by_region": {"Indian region": brief(india), "elsewhere": brief(~india)},
        "reliability_unseen": reliability(p[un], yt[un]),
    }
    def elsewhere(d: dict, only: np.ndarray | None = None) -> dict:
        o, yo = prepare(d)
        keep = np.ones(len(yo), bool) if only is None else only[o["station"]]
        se, sp = (predict(o["x"][keep]) - yo[keep]) ** 2, (line.predict_proba(terms(o["x"][keep]))[:, 1] - yo[keep]) ** 2
        return {**probability_metrics(predict(o["x"][keep]), yo[keep]), "skill_vs_corrected_gfs": round(float(1 - se.sum() / sp.sum()), 4), "skill_vs_corrected_gfs_95": block_skill(se, sp, o["run"][keep])}

    if other:
        metrics["runs_at_06z"] = elsewhere(other)
    if confirm:
        metrics["confirmation_2022_unseen_places"] = elsewhere(confirm, held)
        metrics["confirmation_2022_all_places"] = elsewhere(confirm)
    u = metrics["unseen_places_and_time"]
    again = metrics.get("confirmation_2022_unseen_places")
    passed = u["skill_vs_corrected_gfs_95"][0] > 0 and u["skill_vs_climatology_95"][0] > 0 and again is not None and again["skill_vs_corrected_gfs_95"][0] > 0
    gain = model.get_score(importance_type="total_gain")
    q = np.nanquantile(x[train], [0.001, 0.999], axis=0)
    card = {
        "name": name, "version": version, "definition": spec["definition"], "kind": "probability of an event in a 24 hour window",
        "dataset": {"name": "gfs-isd/1", "rows_training": int(train.sum()), "events_training": int(y[train].sum()), "rows_test": int(test.sum()), "stations_training": int(len(np.unique(d["station"][train]))),
                    "stations_held_out": int(len(np.unique(d["station"][test & unseen]))), "stations_rejected": len(st_bad)},
        "provenance": PROVENANCE, "feature_schema": fx.FEATURE_SCHEMA, "features": use, "feature_range": {n: [round(float(lo), 4), round(float(hi), 4)] for n, lo, hi in zip(names, *q) if n in use},
        "training_period": ["2023-01-01", "2024-12-28"], "test_period": ["2025-01-01", "2025-08-23"],
        "coverage": {"area": "world, 80S to 80N", "lead_hours": [6, 60], "runs": "trained on 18Z runs"}, "config": {**chosen, "trees": n_trees, "tried_in_training_period": tried},
        "start": None if start is None else {"coef": [float(c) for c in line.coef_[0]], "intercept": float(line.intercept_[0]), "terms": ["log1p(amount)", "log1p(amount)^2", "lead_h/24"] + (["indian_region"] if name == "heavy-rain" else [])},
        "calibration": {"method": "Platt scaling on the rolling-origin folds, at stations left out of each fold", "a": a, "b": b}, "threshold": round(threshold, 3), "metrics": metrics, "baselines": list(u["baselines"]),
        "gate": {"passed": bool(passed), "rule": "Brier skill against the corrected GFS forecast and against climatology, 95% interval above zero, places and time not seen in training. The first must hold again on forecasts of 2022, which no choice was based on",
                 "reason": f"skill {u['skill_vs_corrected_gfs']:+.3f} {u['skill_vs_corrected_gfs_95']} against the corrected forecast, {u['skill_vs_climatology']:+.3f} {u['skill_vs_climatology_95']} against climatology" + (f", {again['skill_vs_corrected_gfs']:+.3f} {again['skill_vs_corrected_gfs_95']} against the corrected forecast of 2022" if again else "")},
        "importance": sorted(({"feature": k, "gain": round(v / sum(gain.values()), 3)} for k, v in gain.items()), key=lambda z: -z["gain"])[:8], "amount": {"feature": names[spec["amount"]], "unit": spec["unit"]},
        "created_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
    }
    reg.register(card, {"model.ubj": bytes(model.save_raw("ubj"))})
    print(f"{name}: {card['gate']['reason']}; passed={passed}; auc={u['roc_auc']} pr={u['pr_auc']} brier={u['brier']}; trees={n_trees}; {time.time() - t:.0f}s", flush=True)


def errors(e: np.ndarray) -> dict:
    return {"n": len(e), "mae": round(float(np.abs(e).mean()), 3), "rmse": round(float(np.sqrt((e ** 2).mean())), 3), "bias": round(float(e.mean()), 3)}


def train_temperature(h: dict, other: dict, confirm: dict, held: np.ndarray, version: str, reg: Registry) -> None:
    """The model learns the error that is left after the height correction. A second one learns how large the rest is."""
    t0 = time.time()
    names = fx.HOUR_FEATURES
    x, y = h["x"].copy(), h["t"].astype(float)
    # The service often does not know the height of a place, so the model must cope without it.
    hidden = np.random.default_rng(3).random(len(x)) < 0.15
    raw_base = np.where(hidden, h["raw"], h["adjusted"]).astype(float)
    x[hidden, names.index("height_difference_m")] = np.nan
    unseen = held[h["station"]]
    train, test = (h["run"] < TEST_FROM - GAP) & ~unseen, h["run"] >= TEST_FROM
    part = inner_parts(pd.read_csv(STATIONS), held)[h["station"]]
    target = y - raw_base
    dm = lambda x, m, label=None: xgb.DMatrix(x[m], None if label is None else label[m], feature_names=names)
    oof, rounds, folds = np.full(len(y), np.nan), [], []
    for i, (a, b) in enumerate(FOLDS):
        fit = train & (h["run"] < np.datetime64(a) - GAP) & (part != i)
        val = train & (h["run"] >= np.datetime64(a)) & (h["run"] < np.datetime64(b) - GAP) & (part == i)
        m = xgb.train(REG_PARAMS, dm(x, fit, target), MAX_ROUNDS, evals=[(dm(x, val, target), "val")], early_stopping_rounds=30, verbose_eval=False)
        n = m.best_iteration + 1
        oof[val] = m.predict(dm(x, val), iteration_range=(0, n))
        rounds.append(n)
        folds.append({"from": a, "to": b, "trees": n, "corrected": errors(raw_base[val] + oof[val] - y[val]), "gfs": errors(raw_base[val] - y[val])})
    n_trees = int(np.median(rounds))
    model = xgb.train(REG_PARAMS, dm(x, train, target), n_trees)

    # Size of the remaining error, learned from the folds' honest predictions; the last fold sets the width of the interval.
    known = ~np.isnan(oof)
    left = np.abs(target - oof)
    late = h["run"] >= np.datetime64("2024-07-01")
    size_params = {**REG_PARAMS, "objective": "reg:quantileerror", "quantile_alpha": 0.8, "max_depth": 5}
    size = xgb.train(size_params, dm(x, known & ~late, left), 150)
    width = lambda x, m: np.maximum(0.3, size.predict(dm(x, m)))
    ratio = left[known & late] / width(x, known & late)
    q80 = float(np.quantile(ratio, 0.8))
    typical = float(left[known & late].mean() / width(x, known & late).mean())

    fixed = y - (raw_base + model.predict(dm(x, np.ones(len(y), bool))))
    base_err, raw_err = y - raw_base, y - h["raw"]
    persist_err = y - h["persistence"]
    w_all = width(x, np.ones(len(y), bool))
    st = pd.read_csv(STATIONS)
    india = fx.in_indian_region(st.lat.values, st.lon.values)[h["station"]]
    month = pd.DatetimeIndex(h["run"]).month.values

    def judge(m: np.ndarray) -> dict:
        pm = m & ~np.isnan(persist_err)
        return {"corrected": errors(-fixed[m]), "gfs_at_height": errors(-base_err[m]), "gfs_raw": errors(-raw_err[m]), "persistence": errors(-persist_err[pm]),
                "mae_reduction_vs_gfs": round(float(1 - np.abs(fixed[m]).mean() / np.abs(base_err[m]).mean()), 4), "mae_reduction_vs_gfs_95": block_skill(np.abs(fixed[m]), np.abs(base_err[m]), h["run"][m])}

    un = test & unseen
    metrics = {
        "unseen_places_and_time": judge(un), "seen_places_new_time": judge(test & ~unseen), "rolling_origin": folds,
        "by_season": {s: judge(test & np.isin(month, ms)) for s, ms in {"January to March": [1, 2, 3], "April to June": [4, 5, 6], "July and August": [7, 8]}.items()},
        "by_lead": {f"{a} to {b} h": judge(test & (h["lead"] >= a) & (h["lead"] <= b)) for a, b in ((6, 24), (27, 45), (48, 60))},
        "by_region": {"Indian region": judge(test & india), "elsewhere": judge(test & ~india)},
        "height_unknown": judge(un & hidden),
    }

    def spread(m: np.ndarray) -> dict:
        lo = w_all[m] * q80
        e = np.abs(fixed[m])
        order = np.argsort(w_all[m])
        fifth = len(order) // 5
        flat = float(np.quantile(left[known], 0.8))
        # Interval (Winkler) score for 80%: width plus a penalty for each miss. Lower is better.
        score = lambda half: float(np.mean(2 * half + (2 / 0.2) * np.maximum(0, e - half)))
        return {"n": int(m.sum()), "coverage_of_80_interval": round(float((e <= lo).mean()), 4), "mean_half_width_c": round(float(lo.mean()), 3), "interval_score": round(score(lo), 3), "interval_score_same_width_everywhere": round(score(np.full(len(e), flat)), 3),
                "expected_error_c": round(float(w_all[m].mean() * typical), 3), "actual_error_c": round(float(e.mean()), 3),
                "actual_error_where_most_certain_fifth": round(float(e[order[:fifth]].mean()), 3), "actual_error_where_least_certain_fifth": round(float(e[order[-fifth:]].mean()), 3),
                "rank_correlation": round(float(pd.Series(w_all[m]).corr(pd.Series(e), method="spearman")), 3)}

    if other:
        xo = other["x"]
        eo = other["t"] - other["adjusted"]
        fo = eo - model.predict(xgb.DMatrix(xo, feature_names=names))
        metrics["runs_at_06z"] = {"corrected": errors(-fo), "gfs_at_height": errors(-eo)}
    if confirm:
        m = held[confirm["station"]]
        ec = confirm["t"][m] - confirm["adjusted"][m]
        dc = xgb.DMatrix(confirm["x"][m], feature_names=names)
        fc = ec - model.predict(dc)
        inside = np.abs(fc) <= np.maximum(0.3, size.predict(dc)) * q80
        metrics["confirmation_2022_unseen_places"] = {"corrected": errors(-fc), "gfs_at_height": errors(-ec), "mae_reduction_vs_gfs_95": block_skill(np.abs(fc), np.abs(ec), confirm["run"][m]), "coverage_of_80_interval": round(float(inside.mean()), 4)}
    u = metrics["unseen_places_and_time"]
    passed = u["mae_reduction_vs_gfs_95"][0] > 0
    q = np.nanquantile(x[train], [0.001, 0.999], axis=0)
    common = {
        "provenance": PROVENANCE, "feature_schema": fx.FEATURE_SCHEMA, "features": names, "feature_range": {n: [round(float(a), 4), round(float(b), 4)] for n, a, b in zip(names, *q)},
        "training_period": ["2023-01-01", "2024-12-28"], "test_period": ["2025-01-01", "2025-08-23"], "coverage": {"area": "world, 80S to 80N", "lead_hours": [6, 60], "runs": "trained on 18Z runs"},
        "dataset": {"name": "gfs-isd/1", "rows_training": int(train.sum()), "rows_test": int(test.sum()), "stations_training": int(len(np.unique(h["station"][train]))), "stations_held_out": int(len(np.unique(h["station"][un])))},
        "created_at": datetime.now(timezone.utc).isoformat(timespec="seconds"), "version": version,
    }
    reg.register(common | {
        "name": "temperature", "definition": "Correction of the GFS temperature 2 m above the ground, after moving it to the height of the place", "kind": "correction in degrees Celsius", "config": {**REG_PARAMS, "trees": n_trees},
        "calibration": None, "metrics": metrics, "baselines": ["gfs_at_height", "gfs_raw", "persistence"],
        "gate": {"passed": bool(passed), "rule": "Lower mean absolute error than GFS at the right height, 95% interval above zero, places and time not seen in training",
                 "reason": f"mean absolute error {u['corrected']['mae']} against {u['gfs_at_height']['mae']} degrees, {u['mae_reduction_vs_gfs']:+.1%} {u['mae_reduction_vs_gfs_95']}"},
    }, {"model.ubj": bytes(model.save_raw("ubj"))})
    s = spread(un)
    good = abs(s["coverage_of_80_interval"] - 0.8) <= 0.04 and s["interval_score"] < s["interval_score_same_width_everywhere"]
    reg.register(common | {
        "name": "temperature-confidence", "definition": "Expected size of the error of the corrected GFS temperature, and an interval that holds the measured value four times out of five", "kind": "expected error in degrees Celsius",
        "config": {**size_params, "trees": 150}, "calibration": {"method": "Split conformal on July to December 2024", "factor_80": q80, "factor_mean": typical}, "metrics": {"unseen_places_and_time": s, "seen_places_new_time": spread(test & ~unseen),
            "by_region": {"Indian region": spread(test & india), "elsewhere": spread(test & ~india)}, "by_lead": {f"{a} to {b} h": spread(test & (h["lead"] >= a) & (h["lead"] <= b)) for a, b in ((6, 24), (27, 45), (48, 60))}},
        "baselines": ["the same interval everywhere"],
        "gate": {"passed": bool(good), "rule": "The 80% interval covers 76 to 84% in places and time not seen, and scores better than one fixed width", "reason": f"covers {s['coverage_of_80_interval']:.1%}; interval score {s['interval_score']} against {s['interval_score_same_width_everywhere']}"},
    }, {"model.ubj": bytes(size.save_raw("ubj"))})
    print("temperature:", u, "\nconfidence:", s, f"trees={n_trees} {time.time() - t0:.0f}s", flush=True)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--data", type=Path, required=True)
    ap.add_argument("--other-runs", type=Path)
    ap.add_argument("--confirm", type=Path, help="runs from before the training period, used for nothing but a last check")
    ap.add_argument("--version", required=True)
    ap.add_argument("--out", type=Path, default=Path("registry"))
    ap.add_argument("--only", nargs="*")
    a = ap.parse_args()
    reg = Registry(a.out)
    held = holdout_stations(pd.read_csv(STATIONS))
    load = lambda folder, name: dict(np.load(folder / f"{name}.npz")) if folder else {}
    for name, spec in HAZARDS.items():
        if not a.only or name in a.only:
            train_hazard(name, spec, load(a.data, "window"), load(a.other_runs, "window"), load(a.confirm, "window"), held, a.version, reg)
    if not a.only or "temperature" in a.only:
        train_temperature(load(a.data, "hour"), load(a.other_runs, "hour"), load(a.confirm, "hour"), held, a.version, reg)


if __name__ == "__main__":
    main()
