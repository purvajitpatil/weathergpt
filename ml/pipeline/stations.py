"""Chooses the weather stations used for training and writes ml/data/stations.csv.

All stations of the Indian region (WMO blocks 42 and 43) with regular reports are kept. Elsewhere one station, the
busiest, is kept per grid cell of about 4 to 5 degrees, so that dense networks do not dominate.

    python -m pipeline.stations
"""
from __future__ import annotations

import csv
import io
import math
import re
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import requests

ISD = "https://noaa-global-hourly-pds.s3.amazonaws.com"
STATION_LIST = "https://noaa-ghcnh-pds.s3.amazonaws.com/hourly/doc/ghcnh-station-list.csv"
YEARS = (2023, 2024, 2025)
OUT = Path(__file__).parents[1] / "data" / "stations.csv"


def file_sizes(year: int) -> dict[str, int]:
    """Size of every station file of one year, from the public bucket listing."""
    out, token, http = {}, None, requests.Session()
    while True:
        params = {"list-type": "2", "prefix": f"{year}/"} | ({"continuation-token": token} if token else {})
        r = http.get(f"{ISD}/", params=params, timeout=60)
        r.raise_for_status()
        out |= {k: int(s) for k, s in re.findall(r"<Key>\d+/(\d+)\.csv</Key>.*?<Size>(\d+)</Size>", r.text)}
        more = re.search(r"<NextContinuationToken>([^<]*)", r.text)
        if not more:
            return out
        token = more[1]


def main() -> None:
    with ThreadPoolExecutor(3) as pool:
        sizes = dict(zip(YEARS, pool.map(file_sizes, YEARS)))
    listing = csv.DictReader(io.StringIO(requests.get(STATION_LIST, timeout=120).text))
    by_wmo = {r["WMO_ID"].strip().zfill(5): r for r in listing if r["WMO_ID"].strip()}

    rows = []
    for key, size in sizes[2024].items():
        wmo = key[:5]
        if not key.endswith("099999") or wmo not in by_wmo or key.startswith("99"):
            continue
        india = wmo[:2] in ("42", "43")
        least = 200_000 if india else 500_000
        if size < least or sizes[2023].get(key, 0) < least or sizes[2025].get(key, 0) < least * 0.6:
            continue
        s = by_wmo[wmo]
        rows.append({"station": key, "name": s["NAME"].strip(), "country": s["ISO_CODE"].strip(), "lat": float(s["LATITUDE"]),
                     "lon": float(s["LONGITUDE"]), "elevation_m": float(s["ELEVATION"]), "india_region": india, "_size": size})

    chosen, cells = [r for r in rows if r["india_region"]], set()
    for r in sorted((r for r in rows if not r["india_region"]), key=lambda r: -r["_size"]):
        step = 4 if abs(r["lat"]) < 25 else 5
        cell = (int(r["lat"] // step), int(r["lon"] // (step / max(0.3, math.cos(math.radians(r["lat"]))))))
        if cell not in cells:
            cells.add(cell)
            chosen.append(r)
    chosen = [r for r in chosen if -500 < r["elevation_m"] < 6000]
    OUT.parent.mkdir(exist_ok=True)
    with OUT.open("w", newline="") as f:
        w = csv.DictWriter(f, ["station", "name", "country", "lat", "lon", "elevation_m", "india_region"], extrasaction="ignore")
        w.writeheader()
        w.writerows(sorted(chosen, key=lambda r: r["station"]))
    print(f"{len(rows)} candidates, {len(chosen)} chosen, {sum(r['india_region'] for r in chosen)} in the Indian region")


if __name__ == "__main__":
    main()
