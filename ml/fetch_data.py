"""
WeatherGPT - Real Weather Data Fetcher
Downloads historical weather data from Open-Meteo Archive API for Indian cities.
"""

import csv
import time
from datetime import datetime, timedelta
from pathlib import Path

import requests

# Open-Meteo Archive API - FREE, no API key required
ARCHIVE_URL = "https://archive-api.open-meteo.com/v1/archive"

# Indian cities with coordinates - spread across different climate zones
CITIES = [
    {"name": "Mumbai", "state": "Maharashtra", "lat": 19.0760, "lon": 72.8777},
    {"name": "Pune", "state": "Maharashtra", "lat": 18.5204, "lon": 73.8567},
    {"name": "Delhi", "state": "Delhi", "lat": 28.6139, "lon": 77.2090},
    {"name": "Bangalore", "state": "Karnataka", "lat": 12.9716, "lon": 77.5946},
    {"name": "Chennai", "state": "Tamil Nadu", "lat": 13.0827, "lon": 80.2707},
    {"name": "Kolkata", "state": "West Bengal", "lat": 22.5726, "lon": 88.3639},
    {"name": "Hyderabad", "state": "Telangana", "lat": 17.3850, "lon": 78.4867},
    {"name": "Jaipur", "state": "Rajasthan", "lat": 26.9124, "lon": 75.7873},
    {"name": "Lucknow", "state": "Uttar Pradesh", "lat": 26.8467, "lon": 80.9462},
    {"name": "Ahmedabad", "state": "Gujarat", "lat": 23.0225, "lon": 72.5714},
    {"name": "Guwahati", "state": "Assam", "lat": 26.1445, "lon": 91.7362},
    {"name": "Thiruvananthapuram", "state": "Kerala", "lat": 8.5241, "lon": 76.9366},
    {"name": "Bhopal", "state": "Madhya Pradesh", "lat": 23.2599, "lon": 77.4126},
    {"name": "Patna", "state": "Bihar", "lat": 25.5941, "lon": 85.1376},
    {"name": "Shimla", "state": "Himachal Pradesh", "lat": 31.1048, "lon": 77.1734},
    {"name": "Leh", "state": "Ladakh", "lat": 34.1526, "lon": 77.5771},
]


def fetch_city_data(city: dict, start_date: str, end_date: str, retries: int = 3) -> list[dict]:
    """Fetch hourly weather data for a city from Open-Meteo Archive API."""
    params = {
        "latitude": city["lat"],
        "longitude": city["lon"],
        "start_date": start_date,
        "end_date": end_date,
        "hourly": ",".join([
            "temperature_2m",
            "relative_humidity_2m",
            "dew_point_2m",
            "apparent_temperature",
            "precipitation_probability",
            "precipitation",
            "weather_code",
            "pressure_msl",
            "cloud_cover",
            "visibility",
            "wind_speed_10m",
            "uv_index",
        ]),
        "timezone": "Asia/Kolkata",
    }

    for attempt in range(retries):
        try:
            print(f"  Fetching {city['name']} ({start_date} to {end_date})...")
            resp = requests.get(ARCHIVE_URL, params=params, timeout=60)
            resp.raise_for_status()
            data = resp.json()
            return _parse_hourly(data, city)
        except requests.RequestException as e:
            print(f"  Attempt {attempt + 1} failed: {e}")
            if attempt < retries - 1:
                time.sleep(2 ** attempt)
    return []


def _parse_hourly(data: dict, city: dict) -> list[dict]:
    """Parse Open-Meteo hourly response into flat records."""
    hourly = data.get("hourly", {})
    times = hourly.get("time", [])
    if not times:
        return []

    records = []
    for i, t in enumerate(times):
        ts = datetime.fromisoformat(t)
        record = {
            "city": city["name"],
            "state": city["state"],
            "lat": city["lat"],
            "lon": city["lon"],
            "timestamp": t,
            "hour_of_day": ts.hour,
            "day_of_week": ts.weekday(),
            "month": ts.month,
            "temp_celsius": _safe_get(hourly.get("temperature_2m"), i),
            "feels_like_celsius": _safe_get(hourly.get("apparent_temperature"), i),
            "humidity_percent": _safe_get(hourly.get("relative_humidity_2m"), i),
            "dew_point_celsius": _safe_get(hourly.get("dew_point_2m"), i),
            "wind_speed_kmh": _safe_get(hourly.get("wind_speed_10m"), i),
            "pressure_hpa": _safe_get(hourly.get("pressure_msl"), i),
            "cloud_cover_percent": _safe_get(hourly.get("cloud_cover"), i),
            "visibility_km": _safe_get(hourly.get("visibility"), i),
            "uv_index": _safe_get(hourly.get("uv_index"), i) or 0,
            "precipitation_probability": _safe_get(hourly.get("precipitation_probability"), i),
            "precipitation_mm": _safe_get(hourly.get("precipitation"), i) or 0,
            "weather_code": _safe_get(hourly.get("weather_code"), i),
        }
        # Target: will_rain = 1 if precipitation > 0.1mm in this hour OR next 6 hours
        records.append(record)
    return records


def _safe_get(arr, i):
    if arr is None or i >= len(arr):
        return None
    return arr[i]


def add_rain_target(records: list[dict]) -> list[dict]:
    """
    Add binary target: will_rain = 1 if precipitation > 0.1mm in next 6 hours.
    This gives the model a 6-hour ahead prediction window.
    """
    for i, rec in enumerate(records):
        future_precip = 0.0
        for j in range(i, min(i + 6, len(records))):
            precip = records[j].get("precipitation_mm") or 0
            future_precip = max(future_precip, precip)
        rec["will_rain"] = 1 if future_precip > 0.1 else 0
        rec["max_precip_next_6h"] = future_precip
    return records


def fetch_all_cities(years_back: int = 1) -> list[dict]:
    """Fetch data for all cities."""
    end_date = datetime.now() - timedelta(days=7)  # Archive has ~7 day delay
    start_date = end_date - timedelta(days=365 * years_back)

    start_str = start_date.strftime("%Y-%m-%d")
    end_str = end_date.strftime("%Y-%m-%d")

    print(f"Fetching weather data from {start_str} to {end_str}")
    print(f"Cities: {len(CITIES)}")

    all_records = []
    for city in CITIES:
        # Fetch in 90-day chunks to avoid API timeouts
        chunk_size = 90
        current = start_date
        while current < end_date:
            chunk_end = min(current + timedelta(days=chunk_size), end_date)
            chunk_records = fetch_city_data(
                city,
                current.strftime("%Y-%m-%d"),
                chunk_end.strftime("%Y-%m-%d"),
            )
            all_records.extend(chunk_records)
            current = chunk_end + timedelta(days=1)
            time.sleep(0.5)  # Rate limit politeness

    print(f"\nTotal records fetched: {len(all_records)}")
    all_records = add_rain_target(all_records)
    return all_records


def save_csv(records: list[dict], path: Path):
    """Save records to CSV."""
    if not records:
        print("No records to save.")
        return

    path.parent.mkdir(parents=True, exist_ok=True)
    fieldnames = list(records[0].keys())
    with open(path, "w", newline="", encoding="utf-8") as f:
        writer = csv.DictWriter(f, fieldnames=fieldnames)
        writer.writeheader()
        writer.writerows(records)
    print(f"Saved {len(records)} records to {path}")


def main():
    print("=" * 60)
    print("WeatherGPT - Real Weather Data Fetcher")
    print("Source: Open-Meteo Archive API (FREE, no key required)")
    print("=" * 60)

    records = fetch_all_cities(years_back=1)
    if records:
        out_path = Path(__file__).parent / "data" / "real_weather_data.csv"
        save_csv(records, out_path)

        # Summary
        will_rain_count = sum(1 for r in records if r.get("will_rain") == 1)
        print(f"\nDataset summary:")
        print(f"  Total samples: {len(records)}")
        print(f"  Rain samples: {will_rain_count} ({will_rain_count/len(records)*100:.1f}%)")
        print(f"  No rain: {len(records) - will_rain_count} ({(len(records) - will_rain_count)/len(records)*100:.1f}%)")


if __name__ == "__main__":
    main()
