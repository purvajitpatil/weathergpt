"""Feature definitions shared by training and serving, so the two can never drift apart."""
from __future__ import annotations

import math

FEATURES = [
    "temp_c", "humidity_pct", "dewpoint_c", "dewpoint_depression_c", "wind_kmh",
    "pressure_msl_hpa", "cloud_pct", "abs_lat",
    "hour_sin", "hour_cos", "season_sin", "season_cos",
]

HAZARDS = {
    "rain_6h": "At least 1 mm of precipitation in the next 6 hours",
    "heavy_rain_24h": "At least 20 mm of precipitation in the next 24 hours",
    "strong_wind_24h": "Hourly mean 10 m wind of at least 39 km/h (Beaufort 6) in the next 24 hours",
}


def time_features(utc_hour: float, day_of_year: float, lat: float, lon: float) -> tuple[float, float, float, float]:
    """Solar hour from longitude, and season flipped in the southern hemisphere."""
    solar = (utc_hour + lon / 15.0) % 24
    doy = day_of_year + (182.6 if lat < 0 else 0)
    h, s = 2 * math.pi * solar / 24, 2 * math.pi * doy / 365.25
    return math.sin(h), math.cos(h), math.sin(s), math.cos(s)
