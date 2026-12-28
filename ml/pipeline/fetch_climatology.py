"""Daily mean temperature at the stations, 2015 to 2024, from NOAA's Global Summary of the Day.

Used for the anomaly check. One compact file with (station, date, mean temperature in Celsius).

    python -m pipeline.fetch_climatology --out DIR
"""
from __future__ import annotations

import argparse
import io
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
import pandas as pd
import requests

BUCKET = "https://noaa-gsod-pds.s3.amazonaws.com"
YEARS = range(2015, 2025)
STATIONS = Path(__file__).parents[1] / "data" / "stations.csv"


def parse(text: str) -> pd.DataFrame:
    d = pd.read_csv(io.StringIO(text), usecols=["DATE", "TEMP", "TEMP_ATTRIBUTES"], skipinitialspace=True)
    # 9999.9 means missing. A mean of fewer than eight reports misses part of the day.
    d = d[(d.TEMP < 9000) & (pd.to_numeric(d.TEMP_ATTRIBUTES, errors="coerce") >= 8)]
    return pd.DataFrame({"date": pd.to_datetime(d.DATE), "t": ((d.TEMP - 32) / 1.8).astype(np.float32)})


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", type=Path, required=True)
    a = ap.parse_args()
    a.out.mkdir(parents=True, exist_ok=True)
    ids = pd.read_csv(STATIONS, dtype={"station": str}).station
    http = requests.Session()
    http.mount("https://", requests.adapters.HTTPAdapter(pool_maxsize=48, max_retries=requests.adapters.Retry(3, backoff_factor=0.5, status_forcelist=[500, 502, 503])))

    def one(job: tuple[str, int]) -> pd.DataFrame | None:
        station, year = job
        r = http.get(f"{BUCKET}/{year}/{station}.csv", timeout=60)
        if r.status_code == 404:
            return None
        r.raise_for_status()
        return parse(r.text).assign(station=station)

    with ThreadPoolExecutor(48) as pool:
        parts = [p for p in pool.map(one, [(s, y) for s in ids for y in YEARS]) if p is not None and len(p)]
    d = pd.concat(parts, ignore_index=True)
    d["station"] = d.station.astype("category")
    d.to_parquet(a.out / "gsod.parquet")
    print(len(d), "days at", d.station.nunique(), "stations")


if __name__ == "__main__":
    main()
