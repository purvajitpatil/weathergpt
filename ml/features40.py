"""Features of the 4.0 models. Training and the service both call these functions with arrays from gfs.at_points."""
from __future__ import annotations

import numpy as np

import gfs

FEATURE_SCHEMA = "gfs-0p50/1"
F = {name: i for i, name in enumerate(gfs.NAMES)}
LEADS = np.array(gfs.LEADS)
STEPS = 8  # three hourly steps in a 24 hour window

WINDOW_FEATURES = [
    "rain_mm", "rain_max_3h", "rain_steps", "rain_before_6h", "rain_after_6h", "gust_max", "wind_mean", "wind_max", "t_mean", "t_max", "dewpoint_mean", "dew_depression_min",
    "cape_max", "cape_mean", "pwat_mean", "pwat_max", "cloud_mean", "pressure_min", "pressure_change", "u_mean", "v_mean",
    "lead_h", "abs_lat", "season_sin", "season_cos", "orography_m",
]
HOUR_FEATURES = [
    "t_gfs", "t_before", "t_after", "dewpoint", "wind", "cloud", "pressure", "pwat", "rain_3h",
    "lead_h", "solar_sin", "solar_cos", "season_sin", "season_cos", "abs_lat", "orography_m", "height_difference_m",
]
LAPSE_C_PER_M = 0.0065


def season(day_of_year: np.ndarray, lat: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    a = 2 * np.pi * (day_of_year + np.where(np.asarray(lat) < 0, 182.6, 0)) / 365.25
    return np.sin(a), np.cos(a)


def three_hourly_rain(v: np.ndarray) -> np.ndarray:
    """Rain that fell in the three hours before each lead. The files hold totals since the start of the run."""
    r = np.diff(v[..., F["apcp"]], axis=-1, prepend=np.nan)
    return np.clip(r, 0, None)


def window_features(v: np.ndarray, start: int, lat: np.ndarray, orography: np.ndarray, day_of_year: np.ndarray | float) -> np.ndarray:
    """v: (points, leads, fields). The window covers the 24 hours after leads[start]. Returns (points, features)."""
    end = start + STEPS
    if end > v.shape[1] - 1:
        raise ValueError("The window does not fit into the forecast")
    inside = v[:, start:end + 1]
    rain = three_hourly_rain(v)
    total = v[..., F["apcp"]]
    wind = np.hypot(inside[..., F["u10"]], inside[..., F["v10"]])
    t, td = inside[..., F["t2m"]] - 273.15, inside[..., F["d2m"]] - 273.15
    s, c = season(np.asarray(day_of_year), lat)
    nan = np.full(len(v), np.nan)
    before = total[:, start] - total[:, start - 2] if start >= 2 else nan
    after = total[:, end + 2] - total[:, end] if end + 2 < v.shape[1] else nan
    steps = rain[:, start + 1:end + 1]
    cols = [
        np.clip(total[:, end] - total[:, start], 0, None), steps.max(1), (steps >= 0.3).sum(1), before, after, inside[..., F["gust"]].max(1), wind.mean(1), wind.max(1),
        t.mean(1), t.max(1), td.mean(1), (t - td).min(1), inside[..., F["cape"]].max(1), inside[..., F["cape"]].mean(1), inside[..., F["pwat"]].mean(1), inside[..., F["pwat"]].max(1),
        inside[..., F["tcdc"]].mean(1), inside[..., F["prmsl"]].min(1) / 100, (inside[:, -1, F["prmsl"]] - inside[:, 0, F["prmsl"]]) / 100, inside[..., F["u10"]].mean(1), inside[..., F["v10"]].mean(1),
        np.full(len(v), LEADS[start], float), np.abs(lat), np.broadcast_to(s, len(v)), np.broadcast_to(c, len(v)), orography,
    ]
    return np.stack([np.asarray(x, np.float32) for x in cols], 1)


def hour_features(v: np.ndarray, i: int, lat: np.ndarray, lon: np.ndarray, orography: np.ndarray, elevation: np.ndarray, day_of_year: np.ndarray | float, utc_hour: float) -> np.ndarray:
    """Features for the temperature at leads[i]. An unknown elevation stays missing."""
    t = v[..., F["t2m"]] - 273.15
    nan = np.full(len(v), np.nan)
    solar = 2 * np.pi * ((utc_hour + np.asarray(lon) / 15) % 24) / 24
    s, c = season(np.asarray(day_of_year), lat)
    cols = [
        t[:, i], t[:, i - 1] if i > 0 else nan, t[:, i + 1] if i + 1 < v.shape[1] else nan, v[:, i, F["d2m"]] - 273.15, np.hypot(v[:, i, F["u10"]], v[:, i, F["v10"]]),
        v[:, i, F["tcdc"]], v[:, i, F["prmsl"]] / 100, v[:, i, F["pwat"]], three_hourly_rain(v)[:, i],
        np.full(len(v), LEADS[i], float), np.sin(solar), np.cos(solar), np.broadcast_to(s, len(v)), np.broadcast_to(c, len(v)), np.abs(lat), orography, elevation - orography,
    ]
    return np.stack([np.asarray(x, np.float32) for x in cols], 1)


def at_height(t_gfs: np.ndarray, elevation: np.ndarray, orography: np.ndarray) -> np.ndarray:
    """Forecast temperature moved from the height of the model's ground to the real height, with the standard lapse rate."""
    d = np.where(np.isnan(elevation), 0, elevation - orography)
    return t_gfs - LAPSE_C_PER_M * d


def heavy_threshold(india: np.ndarray) -> np.ndarray:
    """India: the lower bound of "heavy rain" of the India Meteorological Department. Elsewhere: 50 mm in 24 hours."""
    return np.where(india, 64.5, 50.0)


def in_indian_region(lat: np.ndarray, lon: np.ndarray) -> np.ndarray:
    lat, lon = np.asarray(lat, float), np.asarray(lon, float)
    return (lat >= 6) & (lat <= 37.5) & (lon >= 68) & (lon <= 97.5)


# ── the usual temperature at a station, for the anomaly model ────────────────
def waves(day: np.ndarray) -> np.ndarray:
    a = 2 * np.pi * np.asarray(day, float)[:, None] / 365.25
    return np.hstack([np.ones_like(a), np.sin(a), np.cos(a), np.sin(2 * a), np.cos(2 * a)])


def score(p: np.ndarray, day: np.ndarray, t: np.ndarray) -> np.ndarray:
    """p: one row of parameters for each day."""
    w = waves(day)
    return (t - (w * p[:, :5]).sum(1)) / np.exp((w * p[:, 5:]).sum(1))
