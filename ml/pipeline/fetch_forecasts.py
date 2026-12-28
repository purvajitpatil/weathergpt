"""Archived GFS forecasts at the training stations. Resumable: one file per run.

    python -m pipeline.fetch_forecasts --out DIR [--start 2023-01-01 --end 2025-08-23 --hour 18]
"""
from __future__ import annotations

import argparse
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor
from datetime import datetime, timedelta
from pathlib import Path

import numpy as np
import pandas as pd

import gfs

STATIONS = Path(__file__).parents[1] / "data" / "stations.csv"


def one_run(job: tuple[datetime, Path]) -> str:
    run, target = job
    if target.exists():
        return "kept"
    st = pd.read_csv(STATIONS, dtype={"station": str})
    with gfs.session() as http, ThreadPoolExecutor(12) as pool:
        values = gfs.at_points(run, st.lat.values, st.lon.values, http, pool)
    if np.isnan(values).all():
        return f"missing {run:%Y-%m-%d %H}"
    tmp = target.with_suffix(".tmp.npy")
    np.save(tmp, values)
    tmp.rename(target)
    return "ok"


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--start", default="2023-01-01")
    ap.add_argument("--end", default="2025-08-23")
    ap.add_argument("--hour", type=int, default=18)
    ap.add_argument("--every", type=int, default=1, help="days between runs")
    ap.add_argument("--processes", type=int, default=4)
    a = ap.parse_args()
    a.out.mkdir(parents=True, exist_ok=True)
    days = pd.date_range(a.start, a.end, freq=f"{a.every}D")
    jobs = [((d.to_pydatetime() + timedelta(hours=a.hour)), a.out / f"{d:%Y%m%d}{a.hour:02d}.npy") for d in days]
    if not (a.out / "orography.npy").exists():
        with gfs.session() as http:
            np.save(a.out / "orography.npy", gfs.orography(http, jobs[-1][0]))
    with ProcessPoolExecutor(a.processes) as pool:
        for n, result in enumerate(pool.map(one_run, jobs), 1):
            if result.startswith("missing") or n % 50 == 0:
                print(n, "of", len(jobs), result, flush=True)


if __name__ == "__main__":
    main()
