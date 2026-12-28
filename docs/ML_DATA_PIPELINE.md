# Training data

| Data | Source | Used for |
|---|---|---|
| Archived GFS forecasts, 0.5 degrees, 6 to 60 hours ahead | [NOAA GFS bucket](https://registry.opendata.aws/noaa-gfs-bdp-pds/) | Inputs |
| Hourly station reports | [NOAA Global Hourly (ISD)](https://registry.opendata.aws/noaa-isd/) | Truth |
| Daily station means 2015 to 2024 | NOAA Global Summary of the Day | Anomaly check |

The models are trained on **real forecasts paired with real measurements**, not on synthetic data or reanalysis. The service
reads the same fields of the same files with the same code (`ml/gfs.py`), so training and use match.

## Size

| | |
|---|---|
| Stations chosen | 691, all regular ones in the Indian region and one per grid cell elsewhere (`ml/data/stations.csv`) |
| Forecast runs | 966 at 18 UTC (January 2023 to August 2025), 48 at 06 UTC as a cross-check, 150 days of 2022 as confirmation |
| Rain windows of 24 hours | 932,990 at 551 stations |
| Wind windows of 24 hours | 1,026,033 |
| Temperature hours | 1,377,008 at 665 stations |
| Days for the anomaly check | 1,593,763 at 553 stations |

## Quality control

- Only values that passed NOAA's checks are used. A rain total with an unclear period is left out.
- A dry day is easy to confuse with a missing report. Zero is used only where the raw report says that rain was left out
  because there was none. Otherwise the value stays missing.
- 23 stations with implausible rain records were rejected.
- `quality.json`, written by the build, counts the runs, stations and gaps.

## No leakage

- Every input comes from one forecast run and was known when that run was published. No measurement is an input.
- Targets start at least six hours after the start of the run.
- Time is split by run, never at random, with three days left out between periods.
- One station in five, chosen by blocks of 5 degrees, is never used in training.

`ml/test_ml.py` checks these rules.

## Build it again

```bash
pip install -r ml/requirements-train.txt && cd ml
python -m pipeline.fetch_forecasts    --out /data/gfs
python -m pipeline.fetch_forecasts    --out /data/gfs06 --hour 6 --every 20
python -m pipeline.fetch_observations --out /data/obs
python -m pipeline.fetch_climatology  --out /data/climate
python -m pipeline.build_dataset --forecasts /data/gfs --observations /data/obs --out /data/set
```

For the confirmation year, fetch both again into their own folders with `--start 2022-01-01 --end 2022-12-31` and
`--years 2022`, and build a separate set. The downloads take hours and can be interrupted. The raw data is not in the repository: some countries restrict passing on
their reports (WMO Resolution 40).
