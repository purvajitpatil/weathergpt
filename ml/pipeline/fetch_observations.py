"""Station observations from NOAA's Integrated Surface Database (Global Hourly), one Parquet file per station.

Kept per report: air temperature, dew point, 10 minute mean wind, and precipitation totals with their period. Only
values that passed NOAA's quality control are used.

A dry day is easy to confuse with a missing one: many countries leave the rain group out when no rain fell. The raw
SYNOP text says which it is (the first digit of the second group is 3 for "omitted because zero" and 4 for "not
available"), so zeros come from there and are never assumed.

    python -m pipeline.fetch_observations --out DIR
"""
from __future__ import annotations

import argparse
import io
import re
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np
import pandas as pd
import requests

from pipeline.stations import ISD, YEARS

STATIONS = Path(__file__).parents[1] / "data" / "stations.csv"
GOOD = {"0", "1", "4", "5", "9", "A", "C", "I", "M", "P", "R", "U"}  # ISD codes that are not "suspect" or "erroneous"
# "SYN" and the text length, the station number, then the group whose first digit tells how rain is reported.
SYNOP = re.compile(r"^SYN\d{3}(?:AAXX \d{5} )?\d{5} ([0-4/])[\d/]{4}\b")


def scaled(text: pd.Series, missing: int, scale: float) -> pd.Series:
    """'+0284,1' -> 28.4, and missing when the quality code is bad."""
    parts = text.fillna("").str.split(",", expand=True).reindex(columns=[0, 1])
    v = pd.to_numeric(parts[0], errors="coerce")
    return (v / scale).where((v != missing) & parts[1].isin(GOOD))


def rain_groups(row: tuple) -> list[tuple[int, float]]:
    """(hours, mm) of every usable precipitation group in one report."""
    out = []
    for g in row:
        if not isinstance(g, str):
            continue
        p = g.split(",")
        if len(p) < 4 or not p[0].isdigit() or not p[1].isdigit() or p[0] in ("99", "00") or p[1] == "9999":
            continue
        # Condition 1 = measurement impossible or not made; 3..8 describe accumulation problems in old US data.
        if p[3] not in GOOD or p[2] == "1":
            continue
        out.append((int(p[0]), int(p[1]) / 10))
    return out


def parse(csv_text: str) -> tuple[pd.DataFrame, pd.DataFrame]:
    d = pd.read_csv(io.StringIO(csv_text), low_memory=False, dtype=str,
                    usecols=lambda c: c in ("DATE", "REPORT_TYPE", "WND", "TMP", "DEW", "REM") or re.fullmatch(r"AA\d", c) is not None)
    d["time"] = pd.to_datetime(d.DATE)
    d = d[d.REPORT_TYPE.isin(["FM-12", "FM-15", "FM-16", "SAO", "SY-MT", "SYNOP", "FM-13", "AUTO"])]
    wind = d.WND.fillna("").str.split(",", expand=True).reindex(columns=range(5))
    speed = pd.to_numeric(wind[3], errors="coerce")
    obs = pd.DataFrame({"time": d.time, "synop": d.REPORT_TYPE.isin(["FM-12", "SY-MT"]), "t": scaled(d.TMP, 9999, 10), "td": scaled(d.DEW, 9999, 10),
                        "wind": (speed / 10).where((speed != 9999) & wind[4].isin(GOOD))})
    aa = [c for c in d.columns if re.fullmatch(r"AA\d", c)]
    zero = d.REM.fillna("").str.extract(SYNOP)[0]
    rows = []
    for time, groups, first in zip(d.time, d[aa].itertuples(index=False, name=None), zero):
        found = rain_groups(groups)
        rows += [(time, h, mm, False) for h, mm in found]
        if not found and first == "3":
            rows.append((time, 0, 0.0, True))  # period 0: "no rain since the last main report"
    return obs, pd.DataFrame(rows, columns=["time", "hours", "mm", "stated_zero"])


def daily_totals(rain: pd.DataFrame) -> pd.Series:
    """Rain over the 24 hours that end at each 3 hourly time. A total exists only when the whole day is accounted for."""
    if rain.empty:
        return pd.Series(dtype=float)
    # A year without any rain report is an empty, untyped column; it must not change the type of the others.
    rain = rain.assign(end=pd.to_datetime(rain.time).dt.round("h"), stated_zero=rain.stated_zero.astype(bool))
    measured = rain[~rain.stated_zero].groupby(["end", "hours"]).mm.max()
    by_period = {h: s.droplevel("hours") for h, s in measured.groupby(level="hours")}
    stated = set(rain[rain.stated_zero].end)
    ends = pd.date_range(rain.end.min().ceil("3h"), rain.end.max(), freq="3h")
    out: dict[pd.Timestamp, float] = {}
    direct = by_period.get(24, pd.Series(dtype=float, index=pd.DatetimeIndex([])))
    # Which main hours does this station report rain at? Needed to read a stated zero correctly.
    at_hour = {h: int((direct.index.hour == h).sum()) for h in range(0, 24, 3)}
    for end in ends:
        if end in direct.index:
            out[end] = float(direct[end])
            continue
        for h in (12, 6, 3, 1):
            s = by_period.get(h)
            if s is None:
                continue
            times = [end - pd.Timedelta(hours=h * k) for k in range(24 // h)]
            values = [float(s[t]) if t in s.index else 0.0 if t in stated else None for t in times]
            if all(v is not None for v in values) and any(t in s.index for t in times):
                out[end] = sum(values)
                break
        else:
            # A stated zero at an hour where the station otherwise gives its 24 hour total means a dry day,
            # provided that no report inside the day shows rain.
            if end in stated and at_hour.get(end.hour, 0) >= 5:
                inside = measured[(measured.index.get_level_values(0) > end - pd.Timedelta(hours=24)) & (measured.index.get_level_values(0) <= end)]
                inside = inside[[e - pd.Timedelta(hours=int(h)) >= end - pd.Timedelta(hours=24) for e, h in inside.index]]
                if (inside <= 0).all():
                    out[end] = 0.0
    return pd.Series(out, dtype=float)


def one(job: tuple[str, Path, list[int]]) -> tuple[str, int, int]:
    station, out, years = job
    a, b = out / f"{station}.obs.parquet", out / f"{station}.rain.parquet"
    if a.exists() and b.exists():
        return station, -1, -1
    obs, rain = [], []
    with requests.Session() as http:
        for year in years:
            r = http.get(f"{ISD}/{year}/{station}.csv", timeout=120)
            if r.status_code == 404:
                continue
            r.raise_for_status()
            o, p = parse(r.text)
            obs.append(o)
            rain.append(p)
    if not obs:
        obs, rain = [parse("DATE,REPORT_TYPE,WND,TMP,DEW,REM\n")[0]], [parse("DATE,REPORT_TYPE,WND,TMP,DEW,REM\n")[1]]
    o = pd.concat(obs, ignore_index=True)
    total = daily_totals(pd.concat(rain, ignore_index=True))
    # Physical limits: the world record for 24 hours is 1825 mm, and QC lets some coding errors through.
    total = total[total.between(0, 1000)]
    # Two reports at the same minute: the SYNOP is the more precise one.
    o = o.sort_values(["time", "synop"]).dropna(subset=["t", "td", "wind"], how="all").drop_duplicates("time", keep="last")
    o = o[["time", "t", "td", "wind"]].astype({"t": np.float32, "td": np.float32, "wind": np.float32})
    o = o.assign(wind=o.wind.where(o.wind.between(0, 75)), t=o.t.where(o.t.between(-80, 58)))
    pd.DataFrame({"end": total.index, "mm": total.values}).to_parquet(b)
    o.to_parquet(a)
    return station, len(o), len(total)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", type=Path, required=True)
    ap.add_argument("--processes", type=int, default=4)
    ap.add_argument("--only", help="one station id")
    ap.add_argument("--years", type=int, nargs="*", default=list(YEARS))
    a = ap.parse_args()
    a.out.mkdir(parents=True, exist_ok=True)
    ids = [a.only] if a.only else pd.read_csv(STATIONS, dtype={"station": str}).station
    with ProcessPoolExecutor(a.processes) as pool:
        for n, (s, o, r) in enumerate(pool.map(one, [(s, a.out, a.years) for s in ids]), 1):
            if n % 50 == 0 or a.only:
                print(n, "of", len(ids), s, o, "reports,", r, "24 h totals", flush=True)


if __name__ == "__main__":
    main()
