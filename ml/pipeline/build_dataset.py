"""Pairs archived GFS forecasts with what the stations measured.

    python -m pipeline.build_dataset --forecasts /data/gfs --observations /data/obs --out /data/set

Writes window.npz (rain and wind over 24 hours), hour.npz (temperature at an hour) and quality.json.

Leakage rules, checked by test_ml.py:
- every feature comes from files of one forecast run, so it was known when the run was published;
- the first target hour lies at least six hours after the start of the run, when its files are out;
- nothing measured is a feature.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

import numpy as np
import pandas as pd

import features40 as fx
import gfs

STATIONS = Path(__file__).parents[1] / "data" / "stations.csv"
MIN_WIND_REPORTS = 7


def load_runs(folder: Path) -> tuple[np.ndarray, np.ndarray]:
    files = sorted(p for p in folder.glob("2*.npy"))
    runs = pd.to_datetime([p.stem for p in files], format="%Y%m%d%H").values.astype("datetime64[h]")
    return runs, np.stack([np.load(p) for p in files])


def rain_series(folder: Path, station: str) -> pd.Series:
    d = pd.read_parquet(folder / f"{station}.rain.parquet")
    return pd.Series(d.mm.values, index=pd.DatetimeIndex(d.end)).sort_index() if len(d) else pd.Series(dtype=float, index=pd.DatetimeIndex([]))


def nearest(times: np.ndarray, values: np.ndarray, wanted: np.ndarray, within_min: int) -> np.ndarray:
    """The value reported closest to each wanted time, or NaN when none lies within the limit."""
    if len(times) == 0:
        return np.full(len(wanted), np.nan)
    i = np.clip(np.searchsorted(times, wanted), 1, max(1, len(times) - 1))
    left, right = i - 1, np.minimum(i, len(times) - 1)
    pick = np.where(np.abs(wanted - times[left]) <= np.abs(times[right] - wanted), left, right)
    far = np.abs(times[pick] - wanted) > np.timedelta64(within_min, "m")
    return np.where(far, np.nan, values[pick])


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--forecasts", type=Path, required=True)
    ap.add_argument("--observations", type=Path, required=True)
    ap.add_argument("--orography", type=Path)
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--hours-per-run", type=int, default=3, help="temperature samples for each station and run")
    a = ap.parse_args()
    a.out.mkdir(parents=True, exist_ok=True)
    st = pd.read_csv(STATIONS, dtype={"station": str})
    lat, lon, elev = st.lat.values, st.lon.values, st.elevation_m.values.astype(float)
    elev = np.where((elev < -400) | (elev > 6000), np.nan, elev)
    oro = gfs.interpolate(np.load(a.orography or a.forecasts / "orography.npy"), gfs.weights(lat, lon))
    runs, fc = load_runs(a.forecasts)
    if len(np.unique(runs)) != len(runs):
        raise ValueError("A forecast run appears twice")
    india = fx.in_indian_region(lat, lon)
    limit = fx.heavy_threshold(india)
    doy = pd.DatetimeIndex(runs).day_of_year.values
    leads = fx.LEADS
    rng = np.random.default_rng(4)
    W: dict[str, list] = {k: [] for k in ("x", "station", "run", "start", "rain", "wind", "limit")}
    H: dict[str, list] = {k: [] for k in ("x", "station", "run", "lead", "t", "raw", "adjusted", "persistence")}
    n_starts = len(leads) - fx.STEPS
    missing_fc = np.isnan(fc).any((2, 3))
    quality = {"stations": len(st), "runs": len(runs), "first_run": str(runs[0]), "last_run": str(runs[-1]), "forecast_gaps": int(missing_fc.sum())}

    for s, station in enumerate(st.station):
        v = fc[:, s]
        lat_s, lon_s, oro_s, elev_s = (np.full(len(runs), x[s], float) for x in (lat, lon, oro, elev))
        o = pd.read_parquet(a.observations / f"{station}.obs.parquet")
        o_time = o.time.values.astype("datetime64[m]")
        rain = rain_series(a.observations, station)
        # The hours at which this station closes its rain day, most used first.
        hours = rain.index.hour.value_counts()
        ends = [int(h) for h, n in hours.items() if n >= 60]
        w_time, w_val = o_time[o.wind.notna().values], o.wind.dropna().values
        done = set()
        for start in range(n_starts):
            t0 = runs + np.timedelta64(int(leads[start]), "h")
            t1 = t0 + np.timedelta64(24, "h")
            end_hour = int(pd.DatetimeIndex(t1[:1]).hour[0])
            wind_only = len(ends) == 0 and start in (0, 8)
            # One window for each forecast day: first the station's main rain hour, else the start of the forecast.
            if not wind_only and not (ends and end_hour == ends[0]) and not (len(ends) > 1 and end_hour == ends[1] and start < 8):
                continue
            if start in done:
                continue
            done.add(start)
            y_rain = rain.reindex(pd.DatetimeIndex(t1)).values.astype(float) if len(rain) else np.full(len(runs), np.nan)
            i0, i1 = np.searchsorted(w_time, t0, side="right"), np.searchsorted(w_time, t1, side="right")
            y_wind = np.array([w_val[p:q].max() * 3.6 if q - p >= MIN_WIND_REPORTS else np.nan for p, q in zip(i0, i1)])
            ok = ~np.isnan(v[:, start:start + fx.STEPS + 1]).any((1, 2)) & ~(np.isnan(y_rain) & np.isnan(y_wind))
            if not ok.any():
                continue
            x = fx.window_features(v, start, lat_s, oro_s, doy)
            W["x"].append(x[ok]); W["station"].append(np.full(ok.sum(), s, np.int16)); W["run"].append(runs[ok]); W["start"].append(np.full(ok.sum(), start, np.int8))
            W["rain"].append(y_rain[ok].astype(np.float32)); W["wind"].append(y_wind[ok].astype(np.float32)); W["limit"].append(np.full(ok.sum(), limit[s], np.float32))
        # temperature
        t_ok = o.t.notna().values
        tt, tv = o_time[t_ok], o.t.values[t_ok].astype(float)
        chosen = rng.integers(0, len(leads), (len(runs), a.hours_per_run))
        for i in range(len(leads)):
            use = (chosen == i).any(1)
            if not use.any():
                continue
            when = (runs + np.timedelta64(int(leads[i]), "h")).astype("datetime64[m]")
            y = nearest(tt, tv, when, 20)
            # Persistence: what was measured at the same hour on the last day before the run started.
            back = np.timedelta64(int(np.ceil(leads[i] / 24) * 24), "h")
            y0 = nearest(tt, tv, when - back, 20)
            x = fx.hour_features(v, i, lat_s, lon_s, oro_s, elev_s, doy, float(pd.DatetimeIndex(when[:1]).hour[0]))
            raw = x[:, 0].astype(float)
            # A reading 25 degrees off the forecast is a broken sensor or a wrong station height, not weather.
            ok = use & ~np.isnan(y) & ~np.isnan(raw) & (np.abs(y - fx.at_height(raw, elev_s, oro_s)) < 25)
            H["x"].append(x[ok]); H["station"].append(np.full(ok.sum(), s, np.int16)); H["run"].append(runs[ok]); H["lead"].append(np.full(ok.sum(), leads[i], np.int8))
            H["t"].append(y[ok].astype(np.float32)); H["raw"].append(raw[ok].astype(np.float32)); H["adjusted"].append(fx.at_height(raw, elev_s, oro_s)[ok].astype(np.float32)); H["persistence"].append(y0[ok].astype(np.float32))

    for name, d in (("window", W), ("hour", H)):
        np.savez(a.out / f"{name}.npz", **{k: np.concatenate(v) for k, v in d.items()})
    w = {k: np.concatenate(v) for k, v in W.items()}
    h = {k: np.concatenate(v) for k, v in H.items()}
    has = ~np.isnan(w["rain"])
    quality |= {
        "windows_with_rain_total": int(has.sum()), "stations_with_rain_total": int(len(np.unique(w["station"][has]))),
        "windows_with_wind": int((~np.isnan(w["wind"])).sum()), "temperature_hours": len(h["t"]), "stations_with_temperature": int(len(np.unique(h["station"]))),
        "share_of_windows_with_1_mm": float(np.mean(w["rain"][has] >= 1)), "share_of_windows_with_heavy_rain": float(np.mean(w["rain"][has] >= w["limit"][has])),
        "share_of_windows_with_39_kmh": float(np.nanmean(np.where(np.isnan(w["wind"]), np.nan, w["wind"] >= 39))),
        "gfs_temperature_bias_c": float(np.mean(h["adjusted"] - h["t"])), "gfs_temperature_mae_c": float(np.mean(np.abs(h["adjusted"] - h["t"]))),
    }
    (a.out / "quality.json").write_text(json.dumps(quality, indent=1))
    print(json.dumps(quality, indent=1))


if __name__ == "__main__":
    main()
