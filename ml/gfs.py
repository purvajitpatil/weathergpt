"""Reads NOAA GFS forecasts from the public bucket. Used by training and by the service, so both see the same numbers.

Only the few fields the models need are read, by byte range, from the 0.5 degree files. GFS output is a work of the
US government in the public domain: https://registry.opendata.aws/noaa-gfs-bdp-pds/
"""
from __future__ import annotations

import re
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

import eccodes
import numpy as np
import requests

BUCKET = "https://noaa-gfs-bdp-pds.s3.amazonaws.com"
STEP_H = 3
FIRST_LEAD, LAST_LEAD = 6, 60
LEADS = list(range(FIRST_LEAD, LAST_LEAD + 1, STEP_H))
GRID = (361, 720)  # 0.5 degree, from 90N 0E

# name -> (GRIB short name, level, which step text to accept)
FIELDS: dict[str, tuple[str, str, str]] = {
    "prmsl": ("PRMSL", "mean sea level", "instant"),
    "gust": ("GUST", "surface", "instant"),
    "t2m": ("TMP", "2 m above ground", "instant"),
    "d2m": ("DPT", "2 m above ground", "instant"),
    "u10": ("UGRD", "10 m above ground", "instant"),
    "v10": ("VGRD", "10 m above ground", "instant"),
    "cape": ("CAPE", "surface", "instant"),
    "pwat": ("PWAT", "entire atmosphere (considered as a single layer)", "instant"),
    "tcdc": ("TCDC", "entire atmosphere", "average"),
    "apcp": ("APCP", "surface", "since start"),
}
NAMES = list(FIELDS)


def file_url(run: datetime, lead: int) -> str:
    return f"{BUCKET}/gfs.{run:%Y%m%d}/{run:%H}/atmos/gfs.t{run:%H}z.pgrb2.0p50.f{lead:03d}"


def _accept(kind: str, step: str) -> bool:
    if kind == "instant":
        return re.fullmatch(r"\d+ hour fcst", step) is not None
    if kind == "average":
        return step.endswith("ave fcst")
    return step.startswith("0-") and step.endswith("acc fcst")


def byte_ranges(index: str) -> dict[str, tuple[int, int]]:
    """Where each wanted field lies in the file, from the text of its .idx file."""
    rows = [line.split(":") for line in index.splitlines() if line.count(":") >= 6]
    found: dict[str, tuple[int, int]] = {}
    for i, row in enumerate(rows[:-1]):
        for name, (short, level, kind) in FIELDS.items():
            if name not in found and row[3] == short and row[4] == level and _accept(kind, row[5]):
                found[name] = (int(row[1]), int(rows[i + 1][1]) - 1)
    return found


def decode(message: bytes) -> np.ndarray:
    handle = eccodes.codes_new_from_message(message)
    try:
        values = eccodes.codes_get_values(handle)
        if values.size != GRID[0] * GRID[1]:
            raise ValueError(f"Unexpected grid of {values.size} points")
        first = (eccodes.codes_get(handle, "latitudeOfFirstGridPointInDegrees"), eccodes.codes_get(handle, "longitudeOfFirstGridPointInDegrees"))
        if first != (90.0, 0.0):
            raise ValueError(f"Unexpected first grid point {first}")
        return values.reshape(GRID).astype(np.float32)
    finally:
        eccodes.codes_release(handle)


def fetch_lead(http: requests.Session, run: datetime, lead: int) -> dict[str, bytes]:
    """The undecoded messages of one forecast hour. Raises when a field is missing."""
    url = file_url(run, lead)
    index = http.get(f"{url}.idx", timeout=30)
    index.raise_for_status()
    ranges = byte_ranges(index.text)
    missing = set(FIELDS) - set(ranges)
    if missing:
        raise LookupError(f"{url} has no {', '.join(sorted(missing))}")
    out = {}
    for name, (a, b) in ranges.items():
        r = http.get(url, headers={"Range": f"bytes={a}-{b}"}, timeout=60)
        r.raise_for_status()
        if len(r.content) != b - a + 1:
            raise OSError(f"{url}: short read of {name}")
        out[name] = r.content
    return out


def weights(lat: np.ndarray, lon: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """Bilinear interpolation: four grid indices and four weights for each point."""
    y = (90 - np.asarray(lat, float)) / 0.5
    x = (np.asarray(lon, float) % 360) / 0.5
    y0 = np.clip(np.floor(y).astype(int), 0, GRID[0] - 2)
    x0 = np.floor(x).astype(int) % GRID[1]
    fy, fx = y - y0, x - np.floor(x)
    x1 = (x0 + 1) % GRID[1]
    idx = np.stack([y0 * GRID[1] + x0, y0 * GRID[1] + x1, (y0 + 1) * GRID[1] + x0, (y0 + 1) * GRID[1] + x1])
    return idx, np.stack([(1 - fy) * (1 - fx), (1 - fy) * fx, fy * (1 - fx), fy * fx])


def interpolate(field: np.ndarray, w: tuple[np.ndarray, np.ndarray]) -> np.ndarray:
    return (field.ravel()[w[0]] * w[1]).sum(0)


def session(pool: int = 32) -> requests.Session:
    s = requests.Session()
    s.mount("https://", requests.adapters.HTTPAdapter(pool_maxsize=pool, max_retries=requests.adapters.Retry(3, backoff_factor=0.5, status_forcelist=[500, 502, 503, 504])))
    return s


def at_points(run: datetime, lat: np.ndarray, lon: np.ndarray, http: requests.Session, pool: ThreadPoolExecutor, leads: list[int] = LEADS) -> np.ndarray:
    """Array of shape (points, leads, fields) for one run. A lead that is missing from the archive stays NaN."""
    w = weights(lat, lon)
    out = np.full((len(lat), len(leads), len(NAMES)), np.nan, np.float32)

    def one(i: int) -> None:
        for name, message in fetch_lead(http, run, leads[i]).items():
            out[:, i, NAMES.index(name)] = interpolate(decode(message), w)

    for job in [pool.submit(one, i) for i in range(len(leads))]:
        try:
            job.result()
        except (LookupError, OSError, requests.RequestException):
            continue
    return out


def orography(http: requests.Session, run: datetime) -> np.ndarray:
    """Height of the model's ground in metres."""
    url = file_url(run, 6)
    index = http.get(f"{url}.idx", timeout=30).text
    rows = [line.split(":") for line in index.splitlines()]
    i = next(i for i, r in enumerate(rows) if r[3] == "HGT" and r[4] == "surface")
    r = http.get(url, headers={"Range": f"bytes={rows[i][1]}-{int(rows[i + 1][1]) - 1}"}, timeout=60)
    r.raise_for_status()
    return decode(r.content)


def latest_run(http: requests.Session, now: datetime | None = None) -> datetime:
    """The newest run whose last needed forecast hour has been published."""
    now = now or datetime.now(timezone.utc)
    run = now.replace(hour=now.hour // 6 * 6, minute=0, second=0, microsecond=0)
    for _ in range(6):
        if http.head(f"{file_url(run, LAST_LEAD)}.idx", timeout=15).status_code == 200:
            return run
        run -= timedelta(hours=6)
    raise LookupError("No recent GFS run was found")
