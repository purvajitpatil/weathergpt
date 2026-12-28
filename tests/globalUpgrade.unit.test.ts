import { alertCovers } from "../src/server/services/alertsService";
import { describe, it, expect, vi, afterEach } from "vitest";
import {
  computeDataStatus,
  weatherStatus,
  forecastStatus,
  aqiStatus,
  combineStatus,
  missingObservationFields,
} from "../src/server/services/dataStatus";
import { OpenMeteoProvider } from "../src/server/providers/openMeteo";
import { OpenMeteoGeocodingProvider, timezoneForCoordinates } from "../src/server/providers/geocoding";
import { OsrmRoutingProvider } from "../src/server/providers/osrm";
import { getMapLayers } from "../src/server/services/mapLayers";
import { placeQueryVariants } from "../src/server/services/locationService";
import { mapAqi, mapChatToStructured, type ChatDataPayload } from "../src/lib/api";
import type { ResolvedLocation, Provenance, WeatherObservation } from "../src/server/core/models";

const LOC: ResolvedLocation = {
  name: "London",
  country: "United Kingdom",
  countryCode: "GB",
  latitude: 51.5074,
  longitude: -0.1278,
  fullLabel: "London, United Kingdom",
  source: "test",
  isDemo: false,
};

const prov = (over: Partial<Provenance> = {}): Provenance => ({
  provider: "open-meteo",
  sourceLabel: "Open-Meteo",
  retrievedAt: new Date().toISOString(),
  validFrom: new Date().toISOString(),
  validUntil: new Date(Date.now() + 60_000).toISOString(),
  isDemo: false,
  ...over,
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("dataStatus — explicit freshness states", () => {
  it("LIVE when fresh and complete", () => {
    expect(computeDataStatus({ mode: "live", provenance: prov(), hasData: true })).toBe("LIVE");
  });
  it("STALE when validUntil has passed", () => {
    const stale = prov({ validUntil: new Date(Date.now() - 60_000).toISOString() });
    expect(computeDataStatus({ mode: "live", provenance: stale, hasData: true })).toBe("STALE");
  });
  it("PARTIAL when a requested core field is missing", () => {
    expect(computeDataStatus({ mode: "live", provenance: prov(), hasData: true, missingFields: ["pressureHpa"] })).toBe("PARTIAL");
  });
  it("UNAVAILABLE when no data (never silently zero)", () => {
    expect(computeDataStatus({ mode: "live", hasData: false })).toBe("UNAVAILABLE");
    expect(combineStatus("live", ["UNAVAILABLE", "UNAVAILABLE"])).toBe("UNAVAILABLE");
  });
  it("DEMO whenever fixture/demo mode is active", () => {
    expect(computeDataStatus({ mode: "demo", provenance: prov({ isDemo: true }), hasData: true })).toBe("DEMO");
    expect(combineStatus("demo", ["LIVE"])).toBe("DEMO");
  });
  it("observation with missing optional core field is PARTIAL, not zero-filled", () => {
    const obs: WeatherObservation = {
      location: LOC,
      timestamp: new Date().toISOString(),
      temperatureC: 12,
      humidityPercent: 70,
      windSpeedKmh: 8,
      precipitationMm: 0,
      // weatherCode + pressureHpa missing
      provenance: prov(),
    };
    expect(missingObservationFields(obs)).toEqual(["weatherCode", "pressureHpa"]);
    expect(weatherStatus("live", obs)).toBe("PARTIAL");
    expect(weatherStatus("live", undefined)).toBe("UNAVAILABLE");
    expect(forecastStatus("live", undefined)).toBe("UNAVAILABLE");
    expect(aqiStatus("live", undefined)).toBe("UNAVAILABLE");
  });
});

describe("OpenMeteoProvider — nulls preserved, model param forwarded", () => {
  it("keeps missing API fields as undefined (not 0)", async () => {
    const fetchImpl = (async () =>
      new Response(
        JSON.stringify({
          timezone: "Europe/London",
          current: {
            time: "2026-12-24T10:00",
            temperature_2m: 9.2,
            relative_humidity_2m: 80,
            pressure_msl: null,
            surface_pressure: null,
            wind_speed_10m: 12,
            wind_gusts_10m: null,
            precipitation: 0,
            weather_code: 3,
            is_day: 1,
          },
          hourly: {
            time: ["2026-12-24T10:00"],
            precipitation_probability: [40],
            uv_index: [1.2],
            visibility: [12000],
            dew_point_2m: [6],
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )) as unknown as typeof fetch;
    const provider = new OpenMeteoProvider({ fetchImpl });
    const obs = await provider.getCurrent(LOC);
    expect(obs.temperatureC).toBe(9.2);
    expect(obs.pressureHpa).toBeUndefined();
    expect(obs.windGustKmh).toBeUndefined();
    expect(obs.precipitationMm).toBe(0);
    expect(obs.uvIndex).toBe(1.2);
    expect(obs.visibilityKm).toBe(12);
    expect(obs.dewPointC).toBe(6);
    expect(obs.observationType).toBe("model_grid");
    // PARTIAL because pressureHpa is missing
    expect(weatherStatus("live", obs)).toBe("PARTIAL");
  });

  it("forwards the selected model to Open-Meteo and marks forecast LIVE", async () => {
    let calledUrl = "";
    const fetchImpl = (async (url: string) => {
      calledUrl = url;
      return new Response(
        JSON.stringify({
          timezone: "Europe/London",
          hourly: { time: ["2026-12-24T10:00"], temperature_2m: [9.2], precipitation: [0.4], wind_gusts_10m: [30] },
          daily: {
            time: ["2026-12-24"],
            weather_code: [3],
            temperature_2m_max: [11],
            temperature_2m_min: [4],
            sunrise: ["2026-12-24T08:05"],
            sunset: ["2026-12-24T16:00"],
            precipitation_probability_max: [70],
            precipitation_sum: [3.1],
            wind_gusts_10m_max: [42],
            uv_index_max: [1.5],
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }) as unknown as typeof fetch;
    const provider = new OpenMeteoProvider({ fetchImpl });
    const fc = await provider.getForecast(LOC, { days: 2, model: "ecmwf_ifs025" });
    expect(calledUrl).toContain("models=ecmwf_ifs025");
    expect(fc.daily[0].tempMaxC).toBe(11);
    expect(fc.hourly[0].windGustKmh).toBe(30);
    expect(forecastStatus("live", fc)).toBe("LIVE");
  });
});

describe("geocoding — language, count, timezone, postal code", () => {
  it("passes language/count to Open-Meteo and resolves timezone", async () => {
    let calledUrl = "";
    const fetchImpl = (async (url: string) => {
      calledUrl = url;
      return new Response(
        JSON.stringify({
          results: [
            { id: 1, name: "Pune", latitude: 18.5204, longitude: 73.8567, country: "India", country_code: "IN", admin1: "Maharashtra", admin2: "Pune", timezone: "Asia/Kolkata" },
            { id: 2, name: "Pune", latitude: 18.5, longitude: 73.85, country: "India", country_code: "IN", admin1: "Maharashtra" },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }) as unknown as typeof fetch;
    const geo = new OpenMeteoGeocodingProvider({ fetchImpl });
    const results = await geo.search("पुणे", { language: "mr", count: 5 });
    expect(calledUrl).toContain("language=mr");
    expect(calledUrl).toContain("count=5");
    expect(results[0].district).toBe("Pune");
    expect(results[0].countryCode).toBe("IN");
    expect(results[0].timezone).toBe("Asia/Kolkata");
    // second result derives timezone from coordinates via tz-lookup
    expect(results[1].timezone).toBe("Asia/Kolkata");
  });

  it("reverse geocodes via Nominatim and fills timezone + postal code", async () => {
    const fetchImpl = (async () =>
      new Response(
        JSON.stringify({
          name: "10 Downing Street",
          address: {
            city: "London",
            state: "England",
            country: "United Kingdom",
            country_code: "gb",
            postcode: "SW1A 2AA",
            state_district: "Greater London",
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )) as unknown as typeof fetch;
    const geo = new OpenMeteoGeocodingProvider({ fetchImpl });
    const rev = await geo.reverse(51.5034, -0.1276, { language: "en" });
    expect(rev).not.toBeNull();
    expect(rev!.name).toBe("London");
    expect(rev!.postalCode).toBe("SW1A 2AA");
    expect(rev!.countryCode).toBe("GB");
    expect(rev!.timezone).toBe("Europe/London");
    expect(rev!.district).toBe("Greater London");
  });

  it("falls back to Nominatim forward search for villages/talukas Open-Meteo does not index", async () => {
    const fetchImpl = (async (url: string) => {
      if (url.includes("nominatim.openstreetmap.org/search")) {
        return new Response(
          JSON.stringify([
            {
              lat: "18.6973659",
              lon: "73.1367205",
              name: "Pen Taluka",
              display_name: "Pen Taluka, Maharashtra, India",
              address: { county: "Raigad", state: "Maharashtra", country: "India", country_code: "in" },
            },
          ]),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      return new Response(JSON.stringify({ results: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;
    const geo = new OpenMeteoGeocodingProvider({ fetchImpl });
    const results = await geo.search("Pen Taluka, Maharashtra", { language: "en", count: 3 });
    expect(results).toHaveLength(1);
    expect(results[0].name).toBe("Pen Taluka");
    expect(results[0].state).toBe("Maharashtra");
    expect(results[0].source).toBe("nominatim");
    expect(results[0].latitude).toBeCloseTo(18.697, 2);
  });

  it("placeQueryVariants simplifies administrative suffixes and region parts", () => {
    const v = placeQueryVariants("Pen Taluka, Maharashtra");
    expect(v).toContain("Pen, Maharashtra");
    expect(v).toContain("Pen");
    expect(v).not.toContain("Pen Taluka, Maharashtra");
  });

  it("timezoneForCoordinates resolves major global cities and never throws", () => {
    expect(timezoneForCoordinates(40.7128, -74.006)).toBe("America/New_York");
    expect(timezoneForCoordinates(35.6762, 139.6503)).toBe("Asia/Tokyo");
    expect(timezoneForCoordinates(18.5204, 73.8567)).toBe("Asia/Kolkata");
  });
});

describe("OSRM routing provider", () => {
  it("returns real route geometry when OSRM responds", async () => {
    const fetchImpl = (async () =>
      new Response(
        JSON.stringify({
          code: "Ok",
          routes: [{ distance: 149000, duration: 9000, geometry: { type: "LineString", coordinates: [[73.8567, 18.5204], [72.8777, 19.076]] } }],
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )) as unknown as typeof fetch;
    const osrm = new OsrmRoutingProvider({ fetchImpl });
    const route = await osrm.route({ latitude: 18.5204, longitude: 73.8567 }, { latitude: 19.076, longitude: 72.8777 });
    expect(route.distanceMeters).toBe(149000);
    expect(route.geometry.coordinates).toHaveLength(2);
    expect(route.provenance.sourceLabel).toContain("OSRM");
  });

  it("throws provider error instead of fabricating a route", async () => {
    const fetchImpl = (async () => new Response("down", { status: 503 })) as unknown as typeof fetch;
    const osrm = new OsrmRoutingProvider({ fetchImpl });
    await expect(osrm.route({ latitude: 0, longitude: 0 }, { latitude: 1, longitude: 1 })).rejects.toThrow(/OSRM/);
  });
});

describe("UI mappers — honest minimal chat payloads and AQI location", () => {
  it("mapChatToStructured never throws when location/alerts/sources are absent", () => {
    const payload: ChatDataPayload = {
      query: "hii",
      understanding: { intent: "greeting", language: "en" },
      chat: {
        answer: "I could not identify that place.",
        language: "en",
        severity: "info",
        recommendation: "",
        followUpSuggestions: [],
        statistics: {},
      },
      mode: "live",
      llmUsed: false,
    };
    const mapped = mapChatToStructured(payload);
    expect(mapped.summaryText).toBe("I could not identify that place.");
    expect(mapped.location).toBe("Location not identified");
    expect(mapped.source.name).toBe("No data source (location unresolved)");
    expect(mapped.mapData).toBeUndefined();
  });

  it("mapAqi uses the provided location name instead of an em dash", () => {
    const aqi = mapAqi(
      {
        usAqi: 82,
        pm25: 27,
        provenance: { sourceLabel: "Open-Meteo", retrievedAt: "2026-12-24T10:00:00.000Z", isDemo: false },
      },
      "Pen Taluka"
    );
    expect(aqi?.location).toBe("Pen Taluka");
    expect(aqi?.label).toBe("Moderate");
  });
});

describe("map layers — real metadata with explicit UNAVAILABLE state", () => {
  const fakeCache = {
    async get() { return null; },
    async set() { /* noop */ },
  } as unknown as import("../src/server/cache").CacheService;

  const radarNow = (ageMinutes: number) => vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => String(url).includes("rainviewer")
    ? Response.json({ host: "https://tilecache.rainviewer.com", radar: { past: [{ time: Math.floor(Date.now() / 1000) - ageMinutes * 60, path: "/v2/radar/abc" }], nowcast: [] } })
    : new Response(null, { status: 200, headers: { "layer-time-actual": "2026-12-27T00:00:00Z" } }));

  it("returns measured radar frames and the real time of each satellite picture", async () => {
    radarNow(5);
    const layers = await getMapLayers(fakeCache);
    expect(layers.dataStatus).toBe("LIVE");
    expect(layers.radar.frames).toHaveLength(1);
    expect(layers.radar.frames[0].tileUrlTemplate).toContain("https://tilecache.rainviewer.com/v2/radar/abc/");
    expect(layers.satellite.length).toBeGreaterThan(0);
    expect(layers.satellite.every((s) => s.tileUrlTemplate.startsWith("https://gibs.earthdata.nasa.gov/"))).toBe(true);
    expect(layers.satellite[0].imageTime).toContain("2026-12-27");
  });

  it("does not call an old radar picture live", async () => {
    radarNow(120);
    expect((await getMapLayers(fakeCache)).radar.dataStatus).toBe("STALE");
  });

  it("marks radar UNAVAILABLE when RainViewer is unreachable", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("network down"));
    const layers = await getMapLayers(fakeCache);
    expect(layers.dataStatus).toBe("UNAVAILABLE");
    expect(layers.radar.available).toBe(false);
    expect(layers.radar.frames).toHaveLength(0);
    expect(layers.radar.message).toBeTruthy();
  });
});

describe("which warnings belong to a place", () => {
  const at = (name: string, district: string | undefined, state: string) => ({ name, district, state, country: "India", latitude: 26.9, longitude: 75.8, fullLabel: name, source: "t", isDemo: false });
  const warning = (area: string, title: string, geometry?: unknown) => ({ title, description: title, affectedAreas: [area], affectedDistricts: [], geometry }) as unknown as Parameters<typeof alertCovers>[0];
  const fog = warning("8 districts of Rajasthan", "Dense fog over Alwar, Dausa, Sawai Madhopur");

  it("does not give a whole state the warning of eight districts", () => {
    expect(alertCovers(fog, at("Jaipur", "Jaipur", "Rajasthan"))).toBe(false);
    expect(alertCovers(fog, at("Alwar", "Alwar", "Rajasthan"))).toBe(true);
    expect(alertCovers(warning("Ganderbal district of Jammu and Kashmir", "Avalanche over Ganderbal"), at("Srinagar", "Srinagar", "Jammu and Kashmir"))).toBe(false);
  });
  it("shows it when the district is unknown, and for state-wide areas", () => {
    expect(alertCovers(fog, at("Small Village", undefined, "Rajasthan"))).toBe(true);
    expect(alertCovers(warning("Rajasthan", "Heat"), at("Jaipur", "Jaipur", "Rajasthan"))).toBe(true);
  });
  it("trusts the official outline over names", () => {
    const box = { type: "MultiPolygon", coordinates: [[[[75, 26], [77, 26], [77, 28], [75, 28], [75, 26]]]] };
    expect(alertCovers(warning("8 districts of Rajasthan", "Fog", box), at("Jaipur", "Jaipur", "Rajasthan"))).toBe(true);
    expect(alertCovers(warning("Jaipur", "Fog", box), { ...at("Jaipur", "Jaipur", "Rajasthan"), latitude: 10 })).toBe(false);
  });
});
