"""
Compares published forecasts of global AI models with the operational ECMWF forecast. Research only: nothing here is
imported by the application, and no model runs.

    pip install -r research/requirements.txt
    python research/compare_global_models.py --out research/results.json

The forecasts, the analyses and the airport observations (METAR) come from the public WeatherBench 2 archive on the
common 1.5 degree grid. Each model is scored against the analysis it starts from (GraphCast, GenCast and Pangu: ERA5;
Aurora and HRES: the HRES analysis), which is the rule of WeatherBench 2, and against the same airport observations.
"""
from __future__ import annotations

import argparse
import io
import json
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

import numcodecs
import numpy as np
import pyarrow.parquet as pq
import requests
from requests.adapters import HTTPAdapter, Retry

BASE = "https://storage.googleapis.com/weatherbench2/datasets/"
GRID = "240x121_equiangular_with_poles_conservative"
HRES = f"hres/2016-2022-0012-{GRID}.zarr"
ANALYSIS = {"era5": f"era5/1959-2023_01_10-6h-{GRID}.zarr", "hres_t0": f"hres_t0/2016-2022-6h-{GRID}.zarr"}
CLIMATE = f"era5-hourly-climatology/1990-2019_6h_{GRID}.zarr"
STUDIES = {
    2020: {"HRES (ECMWF, physics)": (HRES, "hres_t0"), "GraphCast": (f"graphcast/2020/date_range_2019-11-16_2021-02-01_12_hours-{GRID}.zarr", "era5"),
           "GenCast (ensemble mean)": (f"gencast/2020-{GRID}_mean.zarr", "era5"), "Pangu-Weather": (f"pangu/2018-2022_0012_{GRID}.zarr", "era5")},
    2022: {"HRES (ECMWF, physics)": (HRES, "hres_t0"), "Aurora": (f"aurora/2022-{GRID}.zarr", "hres_t0")},
}
VARIABLES = {"2m_temperature": "temperature", "10m_wind_speed": "windSpeed"}
LEADS = (24, 72, 120, 168, 240)
REGIONS = {"world": (-90, 90, 0, 360), "india": (6, 38, 66, 100)}
UTC = timezone.utc

http = requests.Session()
http.mount("https://", HTTPAdapter(pool_maxsize=24, max_retries=Retry(4, backoff_factor=1, status_forcelist=(429, 500, 502, 503))))


class Zarr:
    """Reads single chunks of a zarr version 2 store over HTTPS."""

    def __init__(self, path: str):
        self.url = BASE + path
        self.meta = http.get(f"{self.url}/.zmetadata", timeout=60).json()["metadata"]

    def chunk(self, name: str, index: tuple[int, ...]) -> np.ndarray:
        m = self.meta[f"{name}/.zarray"]
        r = http.get(f"{self.url}/{name}/{'.'.join(map(str, index))}", timeout=120)
        r.raise_for_status()
        raw = numcodecs.get_codec(m["compressor"]).decode(r.content)
        return np.frombuffer(raw, m["dtype"]).reshape(m["chunks"], order=m["order"])

    def axis(self, name: str) -> np.ndarray:
        n, size = self.meta[f"{name}/.zarray"]["shape"][0], self.meta[f"{name}/.zarray"]["chunks"][0]
        return np.concatenate([self.chunk(name, (i,)) for i in range(-(-n // size))])[:n]

    def times(self) -> dict[datetime, int]:
        since = self.meta["time/.zattrs"]["units"].split("since ")[1].replace("T", " ")
        start = datetime.fromisoformat(since).replace(tzinfo=UTC)
        return {start + timedelta(hours=int(h)): i for i, h in enumerate(self.axis("time"))}


def lead_hours(z: Zarr) -> list[int]:
    return [int(x) for x in z.axis("prediction_timedelta")]


def oriented(z: Zarr, field: np.ndarray) -> np.ndarray:
    """Longitude, latitude from south to north."""
    lat = z.axis("latitude") if not hasattr(z, "lat") else z.lat
    z.lat = lat
    return field if lat[0] < lat[-1] else field[..., ::-1]


def bilinear(field: np.ndarray, lat: np.ndarray, lon: np.ndarray) -> np.ndarray:
    x, y = (lon % 360) / 1.5, (lat + 90) / 1.5
    x0, y0 = np.floor(x).astype(int), np.clip(np.floor(y).astype(int), 0, 119)
    fx, fy = x - x0, y - y0
    a = lambda i, j: field[i % 240, j]
    return (a(x0, y0) * (1 - fx) + a(x0 + 1, y0) * fx) * (1 - fy) + (a(x0, y0 + 1) * (1 - fx) + a(x0 + 1, y0 + 1) * fx) * fy


def metar(t: datetime) -> dict[str, dict[str, float]]:
    url = f"{BASE}metar/metar-timeNominal-by-hour/year={t.year}/month={t.month}/day={t.day}/hour={t.hour}/{t:%Y-%m-%dT%H}.parquet"
    r = http.get(url, timeout=60)
    if r.status_code == 404:
        return {}
    r.raise_for_status()
    d = pq.read_table(io.BytesIO(r.content), columns=["stationName", "latitude", "longitude", "temperature", "temperatureDD", "windSpeed", "windSpeedDD"]).to_pydict()
    out = {}
    for name, lat, lon, tk, tq, ws, wq in zip(*d.values()):
        if lat is None or abs(lat) > 89:
            continue
        out[name] = {"lat": lat, "lon": lon, "temperature": tk if tk and tq in ("S", "V", "C") and 200 < tk < 335 else np.nan, "windSpeed": ws if ws is not None and wq in ("S", "V", "C") and 0 <= ws < 60 else np.nan}
    return out


def inside(lat, lon, region):
    s, n, w, e = region
    return (lat >= s) & (lat <= n) & (lon % 360 >= w) & (lon % 360 <= e)


def interval(a: np.ndarray, b: np.ndarray, rng) -> list[float]:
    """95% interval for the change of the RMSE from b to a in percent. The same start dates are drawn for both."""
    pick = rng.integers(0, len(a), (2000, len(a)))
    d = 100 * (np.sqrt(a[pick].mean(1)) / np.sqrt(b[pick].mean(1)) - 1)
    return [round(float(x), 1) for x in np.percentile(d, [2.5, 97.5])]


def study(year: int, starts: int, pool: ThreadPoolExecutor) -> dict:
    models = STUDIES[year]
    stores = {p: Zarr(p) for p in {m[0] for m in models.values()} | {ANALYSIS[m[1]] for m in models.values()} | {CLIMATE}}
    times = {p: z.times() for p, z in stores.items() if p != CLIMATE}
    leads = {p: lead_hours(stores[p]) for p in {m[0] for m in models.values()}}
    first = datetime(year, 1, 2, tzinfo=UTC)
    # Evenly over the year, half of them at 00 and half at 12 UTC.
    gap = (355 // starts) * 24 + 12
    init = [first + timedelta(hours=gap * i) for i in range(starts)]
    init = [t for t in init if (t + timedelta(hours=max(LEADS))).year == year and all(t in times[m[0]] for m in models.values())]
    valid = sorted({t + timedelta(hours=h) for t in init for h in LEADS} | set(init))
    print(year, len(init), "start times", flush=True)

    def forecast(job):
        path, var, t, block = job
        z = stores[path]
        return job, oriented(z, z.chunk(var, (times[path][t], block, 0, 0))[0]).astype("f4")

    def analysis(job):
        path, var, t = job
        i = times[path][t]
        return job, oriented(stores[path], stores[path].chunk(var, (i // 8, 0, 0))[i % 8]).astype("f4")

    size = {p: stores[p].meta["2m_temperature/.zarray"]["chunks"][1] for p in leads}
    where = {(p, h): divmod(leads[p].index(h), size[p]) for p in leads for h in LEADS}
    jobs = {(p, v, t, where[p, h][0]) for p in leads for v in VARIABLES for t in init for h in LEADS}
    fc = dict(pool.map(forecast, jobs))
    an = dict(pool.map(analysis, [(ANALYSIS[k], v, t) for k in {m[1] for m in models.values()} for v in VARIABLES for t in valid]))
    clim = {}
    for v in VARIABLES:
        parts = pool.map(lambda b: stores[CLIMATE].chunk(v, (0, b, 0, 0)), range(13))
        clim[v] = oriented(stores[CLIMATE], np.concatenate(list(parts), axis=1))
    stations = dict(zip(valid, pool.map(metar, valid)))
    print(year, "loaded", flush=True)

    lat, lon = np.linspace(-90, 90, 121), np.arange(240) * 1.5
    weight = np.cos(np.radians(lat))[None, :] * np.ones((240, 1))
    masks = {r: weight * inside(lat[None, :], lon[:, None], box) for r, box in REGIONS.items()}
    fields = lambda name, v, t, h: fc[models[name][0], v, t, where[models[name][0], h][0]][where[models[name][0], h][1]]
    rng, rows = np.random.default_rng(0), []
    for v, obs in VARIABLES.items():
        for h in LEADS:
            grid: dict = {}
            point: dict = {}
            for t in init:
                then = t + timedelta(hours=h)
                own = {n: an[ANALYSIS[models[n][1]], v, then] for n in models}
                guess = {n: fields(n, v, t, h) for n in models}
                ref = next(iter(models))
                guess["Persistence"], own["Persistence"] = an[ANALYSIS[models[ref][1]], v, t], own[ref]
                guess["Climatology 1990-2019"], own["Climatology 1990-2019"] = clim[v][then.hour // 6, then.timetuple().tm_yday - 1], own[ref]
                for n, g in guess.items():
                    for r, w in masks.items():
                        grid.setdefault((r, n), []).append(float((w * (g - own[n]) ** 2).sum() / w.sum()))
                seen = {k: s for k, s in stations[then].items() if not np.isnan(s[obs])}
                la, lo, ob = (np.array([s[k] for s in seen.values()]) for k in ("lat", "lon", obs))
                for n, g in guess.items():
                    e = bilinear(g, la, lo) - ob
                    for k, x, a, b in zip(seen, e, la, lo):
                        if abs(x) < 25:
                            point.setdefault(n, {}).setdefault(k, []).append((t, x, a, b))
            for r in REGIONS:
                base = np.array(grid[r, ref])
                for n in guess:
                    e = np.array(grid[r, n])
                    rows.append({"year": year, "truth": "analysis", "variable": v, "lead_h": h, "region": r, "model": n, "rmse": round(float(np.sqrt(e.mean())), 3),
                                 **({} if n == ref else {"change_vs_hres_percent": round(100 * (float(np.sqrt(e.mean() / base.mean())) - 1), 1), "ci95": interval(e, base, rng)})})
                # At a station the constant error of a 150 km grid cell (height, coast) is removed for each model.
                keep = [k for k, x in point[ref].items() if len(x) >= 20 and inside(x[0][2], x[0][3], REGIONS[r])]
                daily = {}
                for n in guess:
                    per: dict = {}
                    for k in keep:
                        x = np.array([y[1] for y in point[n].get(k, [])])
                        for (t, *_), c in zip(point[n].get(k, []), (x - x.mean()) ** 2 if len(x) else []):
                            per.setdefault(t, []).append(c)
                    daily[n] = {t: float(np.mean(c)) for t, c in per.items() if len(c) >= 5}
                common = sorted(set.intersection(*(set(x) for x in daily.values())))
                if len(keep) < 5 or len(common) < 10:
                    continue
                base = np.array([daily[ref][t] for t in common])
                for n in guess:
                    e = np.array([daily[n][t] for t in common])
                    rows.append({"year": year, "truth": "airports", "stations": len(keep), "variable": v, "lead_h": h, "region": r, "model": n, "rmse": round(float(np.sqrt(e.mean())), 3),
                                 **({} if n == ref else {"change_vs_hres_percent": round(100 * (float(np.sqrt(e.mean() / base.mean())) - 1), 1), "ci95": interval(e, base, rng)})})
    return {"year": year, "starts": [t.isoformat() for t in init], "rows": rows}


def main() -> None:
    a = argparse.ArgumentParser()
    a.add_argument("--out", default="research/results.json")
    a.add_argument("--starts", type=int, default=48)
    a.add_argument("--years", type=int, nargs="*", default=list(STUDIES))
    o = a.parse_args()
    with ThreadPoolExecutor(20) as pool:
        studies = [study(y, o.starts, pool) for y in o.years]
    with open(o.out, "w") as f:
        json.dump({"source": "WeatherBench 2 archive, 1.5 degree grid", "variables": {"2m_temperature": "K", "10m_wind_speed": "m/s"}, "studies": studies}, f, indent=1)
    print("written", o.out)


if __name__ == "__main__":
    main()
