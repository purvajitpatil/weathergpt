"""Download the global training set from NASA POWER (hourly, MERRA-2 based, no API key).

40 cities on six continents, UTC hourly, two calendar years. Raw responses are cached in
ml/data/power/ (git-ignored), so the run can be resumed.

    python ml/fetch_power.py
"""
from __future__ import annotations

import concurrent.futures as cf
import json
import urllib.request
from pathlib import Path

RAW_DIR = Path(__file__).parent / "data" / "power"
YEARS = (2024, 2025)
PARAMS = "T2M,RH2M,T2MDEW,WS10M,PS,PRECTOTCORR,CLOUD_AMT"
CITIES: dict[str, tuple[float, float]] = {
    "London": (51.51, -0.13), "Paris": (48.85, 2.35), "Madrid": (40.42, -3.70), "Rome": (41.90, 12.50),
    "Oslo": (59.91, 10.75), "Moscow": (55.75, 37.62), "Istanbul": (41.01, 28.98), "Cairo": (30.04, 31.24),
    "Lagos": (6.52, 3.38), "Nairobi": (-1.29, 36.82), "Johannesburg": (-26.20, 28.05), "Dakar": (14.72, -17.47),
    "Dubai": (25.20, 55.27), "Tehran": (35.69, 51.39), "Mumbai": (19.08, 72.88), "Delhi": (28.61, 77.21),
    "Chennai": (13.08, 80.27), "Dhaka": (23.81, 90.41), "Bangkok": (13.76, 100.50), "Singapore": (1.35, 103.82),
    "Jakarta": (-6.21, 106.85), "Manila": (14.60, 120.98), "HongKong": (22.32, 114.17), "Beijing": (39.90, 116.41),
    "Tokyo": (35.68, 139.69), "Sydney": (-33.87, 151.21), "Perth": (-31.95, 115.86), "Auckland": (-36.85, 174.76),
    "NewYork": (40.71, -74.01), "Miami": (25.76, -80.19), "Denver": (39.74, -104.99), "Seattle": (47.61, -122.33),
    "MexicoCity": (19.43, -99.13), "Bogota": (4.71, -74.07), "Lima": (-12.05, -77.04), "SaoPaulo": (-23.55, -46.63),
    "BuenosAires": (-34.60, -58.38), "Santiago": (-33.45, -70.67), "Reykjavik": (64.15, -21.94),
    "Vancouver": (49.28, -123.12),
}


def fetch(job: tuple[str, int]) -> str:
    city, year = job
    out = RAW_DIR / f"{city}_{year}.json"
    if out.exists():
        return f"cached {out.name}"
    lat, lon = CITIES[city]
    url = (
        "https://power.larc.nasa.gov/api/temporal/hourly/point"
        f"?parameters={PARAMS}&community=AG&longitude={lon}&latitude={lat}"
        f"&start={year}0101&end={year}1231&format=JSON&time-standard=UTC"
    )
    with urllib.request.urlopen(url, timeout=180) as res:  # noqa: S310 (fixed https host)
        body = res.read()
    json.loads(body)["properties"]["parameter"]  # fail loudly on an error document
    out.write_bytes(body)
    return f"saved {out.name}"


if __name__ == "__main__":
    RAW_DIR.mkdir(parents=True, exist_ok=True)
    with cf.ThreadPoolExecutor(4) as pool:
        for line in pool.map(fetch, [(c, y) for c in CITIES for y in YEARS]):
            print(line)
