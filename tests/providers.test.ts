/** Provider adapters against fixed answers: what is read, what stays unknown, and what must fail. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadConfig, validateConfig } from "../src/server/config";
import type { ResolvedLocation, WeatherForecast, WeatherObservation } from "../src/server/core/models";
import { FloodApiProvider } from "../src/server/providers/floodApi";
import { GdacsProvider } from "../src/server/providers/gdacs";
import { ImdWarningProvider, readDistrict, type ImdDistrictRow } from "../src/server/providers/imd/warning";
import { metSymbol, MetNorwayProvider, sunTimes } from "../src/server/providers/metNorway";
import { OpenAqProvider } from "../src/server/providers/openAq";
import { OpenMeteoMarineProvider, seaStateCategory } from "../src/server/providers/openMeteoMarine";
import { AlertService, InMemoryAlertStore } from "../src/server/services/alertsService";
import { assessOutdoor, comparePlaces } from "../src/server/services/activity";
import { euCategory, particulateAqi } from "../src/server/services/aqiStandards";
import { ML_KINDS, predict } from "../src/server/services/mlClient";
import { hazardsOf, stepAt, straightLine, summarize, waypoints } from "../src/server/services/travel";
import { addDays } from "../src/server/utils/localTime";

const NOW = Date.parse("2026-12-29T06:10:00Z"); // 11:40 in India
const HOUR = 3_600_000;
const pune: ResolvedLocation = { name: "Pune", latitude: 18.52, longitude: 73.86, timezone: "Asia/Kolkata", countryCode: "IN", country: "India", state: "Maharashtra", district: "Pune", fullLabel: "Pune, India", source: "test", isDemo: false };
const answer = (body: unknown, init?: ResponseInit) => vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response(typeof body === "string" ? body : JSON.stringify(body), init)) as any;

beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"], now: NOW }); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("IMD district warnings", () => {
  const row = (over: Partial<ImdDistrictRow> = {}): ImdDistrictRow => ({
    Obj_id: 573, Date: "2026-12-29", UTC: "0300", District: "PUNE", Day_1: "1", Day_2: "1", Day_3: "1", Day_4: "1", Day_5: "1",
    Day1_Color: "4", Day2_Color: "4", Day3_Color: "4", Day4_Color: "4", Day5_Color: "4", ...over,
  });
  const active = async (r: ImdDistrictRow) => {
    const service = new AlertService(new InMemoryAlertStore());
    service.registerSource(new ImdWarningProvider({ districtIds: [573], fetchImpl: answer([r]) }));
    const [result] = await service.ingest();
    return { result, alerts: await service.getActiveForLocation(pune), info: service.getWarningsInfo(pune) };
  };

  it.each([["1", "red"], ["2", "orange"], ["3", "yellow"]])("colour %s reaches the person as %s", async (colour, severity) => {
    const { alerts } = await active(row({ Day_1: "2", Day1_Color: colour }));
    expect(alerts.map((a) => [a.title, a.severity])).toEqual([["Heavy Rain", severity]]);
  });
  it("does not mix up hazard codes and colours", async () => {
    // Hazard 4 is a thunderstorm, colour 4 is green.
    const { alerts } = await active(row({ Day_1: "4", Day1_Color: "1" }));
    expect(alerts.map((a) => [a.hazardType, a.severity])).toEqual([["thunderstorm", "red"]]);
    const highest = await active(row({ Day_1: "17", Day1_Color: "1" }));
    expect(highest.alerts.map((a) => a.title)).toEqual(["Extremely Heavy Rain"]);
  });
  it("keeps every hazard of a day", async () => {
    const { alerts } = await active(row({ Day_1: "2, 4,8", Day1_Color: "2" }));
    expect(alerts.map((a) => a.hazardType).sort()).toEqual(["heavy_rain", "strong_wind", "thunderstorm"]);
  });
  it("says that a green day was checked and has no warning", async () => {
    const { alerts, info } = await active(row());
    expect([alerts.length, info.status]).toEqual([0, "checked"]);
  });
  it("uses the day that has begun, by Indian time", () => {
    const r = row({ Day_1: "2", Day1_Color: "3", Day_2: "16", Day2_Color: "1" });
    expect(readDistrict(r, Date.parse("2026-12-30T02:59:00Z")).map((x) => x.severity)).toEqual(["yellow"]);
    expect(readDistrict(r, Date.parse("2026-12-30T03:00:00Z")).map((x) => x.severity)).toEqual(["red"]);
    expect(readDistrict(row({ ...r, Date: "29-12-2026" }), NOW)).toHaveLength(1);
  });
  it("warns when a coloured day names no hazard or an unknown one", () => {
    expect(readDistrict(row({ Day1_Color: "1" }), NOW)).toMatchObject([{ title: "Weather warning", severity: "red" }]);
    expect(readDistrict(row({ Day_1: "18", Day1_Color: "2" }), NOW)).toMatchObject([{ title: "Weather warning", severity: "orange" }]);
  });
  it.each([
    ["an unknown colour", row({ Day_1: "2", Day1_Color: "7" })], ["a missing colour", row({ Day_1: "2", Day1_Color: undefined })],
    ["no codes", row({ Day_1: "" })], ["no date", row({ Date: "today" })], ["another district", row({ Obj_id: 1 })], ["another format", { warnings: [] } as never],
  ])("counts %s as a failed check, not as an all-clear", async (_name, r) => {
    const { alerts, info } = await active(r);
    expect([alerts.length, info.status]).toEqual([0, "unavailable"]);
  });
  it("fails without districts and on an HTTP error", async () => {
    await expect(new ImdWarningProvider().fetchAlerts()).rejects.toThrow(/IMD_DISTRICT_IDS/);
    const refused = new ImdWarningProvider({ districtIds: [573], fetchImpl: answer("no", { status: 403 }) });
    await expect(refused.fetchAlerts()).rejects.toThrow(/403/);
    expect(await refused.health()).toBe(false);
  });
});

describe("MET Norway, the second forecast source", () => {
  const start = Date.parse("2026-12-29T06:00:00Z");
  const step = (h: number, six = false) => ({
    time: new Date(start + h * HOUR).toISOString(),
    data: {
      instant: { details: { air_temperature: 20 + (h % 5), wind_speed: 10, wind_speed_of_gust: 15, relative_humidity: 60 } },
      ...(six ? { next_6_hours: { summary: { symbol_code: "heavyrain" }, details: { precipitation_amount: 12, air_temperature_max: 31, air_temperature_min: 12 } } }
        : { next_1_hours: { summary: { symbol_code: "lightrainshowers_day" }, details: { precipitation_amount: 0.5 } } }),
    },
  });
  const series = [...Array.from({ length: 60 }, (_, h) => step(h)), ...Array.from({ length: 12 }, (_, i) => step(60 + i * 6, true))];
  const body = { geometry: { coordinates: [73.86, 18.52, 560] }, properties: { meta: { updated_at: "2026-12-29T05:00:00Z" }, timeseries: series } };

  it("converts units and leaves out what the source does not give", async () => {
    const now = await new MetNorwayProvider({ fetchImpl: answer(body) }).getCurrent(pune);
    expect(now).toMatchObject({ timestamp: "2026-12-29T11:30", temperatureC: 20, windSpeedKmh: 36, windGustKmh: 54, precipitationMm: 0.5, weatherText: "Slight rain showers", isDay: true, utcOffsetSeconds: 19_800 });
    expect([now.precipitationProbability, now.visibilityKm, now.feelsLikeC]).toEqual([undefined, undefined, undefined]);
    expect(now.location.elevationM).toBe(560);
  });
  it("builds days from hourly and six-hourly steps", async () => {
    const f = await new MetNorwayProvider({ fetchImpl: answer(body) }).getForecast(pune, { days: 4 });
    expect(f.daily.map((d) => [d.date, !!d.partialDay])).toEqual([["2026-12-29", true], ["2026-12-30", false], ["2026-12-31", false], ["2027-01-01", false]]);
    expect(f.daily[1]).toMatchObject({ precipitationSumMm: 12, windSpeedMaxKmh: 36 });
    expect(f.daily[3]).toMatchObject({ precipitationSumMm: 48, tempMaxC: 31, tempMinC: 12, weatherText: "Heavy rain" });
    expect(f.hourly.at(-1)).toMatchObject({ stepHours: 6 });
    expect(f.hourly.every((h) => h.time.slice(0, 10) <= "2027-01-01")).toBe(true);
  });
  it("asks again only after the answer has expired", async () => {
    const fetchImpl = answer(body, { headers: { expires: new Date(NOW + 20 * 60_000).toUTCString() } });
    const p = new MetNorwayProvider({ fetchImpl });
    await p.getCurrent(pune); await p.getForecast(pune);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    vi.setSystemTime(NOW + 21 * 60_000);
    await p.getCurrent(pune);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
  it("refuses an old or empty answer", async () => {
    await expect(new MetNorwayProvider({ fetchImpl: answer({ properties: { timeseries: [] } }) }).getCurrent(pune)).rejects.toThrow(/time series/);
    vi.setSystemTime(NOW + 40 * 24 * HOUR);
    await expect(new MetNorwayProvider({ fetchImpl: answer(body) }).getCurrent(pune)).rejects.toThrow(/current hour/);
    await expect(new MetNorwayProvider().getAirQuality()).rejects.toThrow(/air quality/);
  });
  it("knows its symbols and the sun", () => {
    expect([metSymbol("lightrainandthunder"), metSymbol("clearsky_night"), metSymbol("new"), metSymbol()]).toEqual([{ code: 95, text: "Thunderstorm" }, { code: 0, text: "Clear sky" }, {}, {}]);
    // Published times for London on 21 June 2026: 03:43 and 20:21 UTC.
    const s = sunTimes("2026-06-21", 51.507, -0.128);
    expect(Math.abs(s.sunrise! - Date.parse("2026-06-21T03:43:00Z"))).toBeLessThan(3 * 60_000);
    expect(Math.abs(s.sunset! - Date.parse("2026-06-21T20:21:00Z"))).toBeLessThan(3 * 60_000);
    expect(sunTimes("2026-12-29", 78.2, 15.6)).toEqual({});
  });
});

describe("rivers, sea, stations and disasters", () => {
  const river = (past: number, ahead: number, n = 30) => {
    const time = Array.from({ length: n + 7 }, (_, i) => addDays("2026-12-29", i - n));
    return { daily: { time, river_discharge: time.map((d) => (d < "2026-12-29" ? past : ahead)) } };
  };
  it.each([[100, 110, "low"], [100, 250, "moderate"], [100, 450, "high"], [100, 700, "extreme"], [0.2, 3, "low"]])("river of %d m³/s going to %d is %s", async (past, ahead, level) => {
    expect((await new FloodApiProvider({ fetchImpl: answer(river(past, ahead)) }).getFloodData(pune))!.floodRisk.level).toBe(level);
  });
  it("does not judge a river without a past, and reports failures", async () => {
    expect((await new FloodApiProvider({ fetchImpl: answer(river(100, 700, 3)) }).getFloodData(pune))!.floodRisk).toMatchObject({ level: "unknown" });
    expect(await new FloodApiProvider({ fetchImpl: answer({}) }).getFloodData(pune)).toBeNull();
    await expect(new FloodApiProvider({ fetchImpl: answer("", { status: 500 }) }).getFloodData(pune)).rejects.toThrow(/500/);
    await expect(new FloodApiProvider({ fetchImpl: answer("<html>") }).getFloodData(pune)).rejects.toThrow(/failed/);
  });
  it("reads the sea, and says when there is none", async () => {
    const sea = await new OpenMeteoMarineProvider({ fetchImpl: answer({ current: { time: "2026-12-29T11:30", wave_height: 2.6, swell_wave_height: null }, hourly: { time: ["a", "b"], wave_height: [2.6, null] } }) }).getMarine(pune);
    expect(sea).toMatchObject({ isAvailable: true, waveHeightM: 2.6, seaConditionText: "Rough" });
    expect([sea.swellHeightM, sea.hourlyForecast![1].waveHeightM]).toEqual([undefined, undefined]);
    const inland = await new OpenMeteoMarineProvider({ fetchImpl: answer({ current: { wave_height: null } }) }).getMarine(pune);
    expect([inland.isAvailable, inland.waveHeightM]).toEqual([false, undefined]);
    await expect(new OpenMeteoMarineProvider({ fetchImpl: answer("", { status: 429 }) }).getMarine(pune)).rejects.toThrow(/429/);
    expect([0, 0.3, 1, 2, 3, 5, 7, 12, 20].map(seaStateCategory)).toEqual(["Calm (glassy)", "Smooth (wavelets)", "Slight", "Moderate", "Rough", "Very rough", "High", "Very high", "Phenomenal"]);
    expect(seaStateCategory()).toBe("Unknown");
  });
  it("keeps only fresh, valid station readings and sorts by distance", async () => {
    const at = (h: number) => ({ utc: new Date(NOW - h * HOUR).toISOString() });
    const site = (id: number, latitude: number, h = 1) => ({ id, name: `S${id}`, coordinates: { latitude, longitude: 73.86 }, datetimeLast: at(h), sensors: [{ id: 1, parameter: { name: "pm25", units: "µg/m³" } }, { id: 2, parameter: { name: "o3", units: "ppm" } }] });
    const fetchImpl = vi.fn(async (url: string) => Response.json({
      results: !url.includes("/latest") ? [site(1, 18.6), site(2, 18.53), site(3, 18.52, 60)]
        : [{ sensorsId: 1, value: 41, datetime: at(2) }, { sensorsId: 2, value: -999, datetime: at(1) }, { sensorsId: 1, value: 9, datetime: at(30) }, { sensorsId: 9, value: 5, datetime: at(1) }],
    })) as any;
    const { stations } = await new OpenAqProvider({ apiKey: "k", fetchImpl }).getStations(pune);
    expect(stations.map((s) => s.id)).toEqual([2, 1]);
    expect(stations[0].readings).toEqual([{ pollutant: "pm25", value: 41, unit: "µg/m³", measuredAt: at(2).utc, ageMinutes: 120 }]);
    await expect(new OpenAqProvider().getStations(pune)).rejects.toThrow(/not configured/);
  });
  it("reads disaster events and drops what has no place", async () => {
    const point = { type: "Point", coordinates: [120, 15] };
    const { events } = await new GdacsProvider({ fetchImpl: answer({ features: [
      { geometry: point, properties: { eventtype: "TC", eventid: 1, name: "Storm", alertlevel: "Red", fromdate: "2026-12-28T00:00:00", iscurrent: "true", url: { report: "javascript:alert(1)" } } },
      { geometry: { type: "Polygon", coordinates: [] }, properties: { eventtype: "FL", eventid: 2 } },
      { geometry: point, properties: { eventtype: "XX", eventid: 3 } },
    ] }) }).getEvents();
    expect(events).toMatchObject([{ type: "cyclone", impactLevel: "red", isCurrent: true, startedAt: "2026-12-28T00:00:00.000Z", url: undefined }, { type: "other", impactLevel: "unknown", title: "Disaster event" }]);
    await expect(new GdacsProvider({ fetchImpl: answer({}) }).getEvents()).rejects.toThrow(/features/);
  });
});

describe("air quality indices", () => {
  it.each([
    ["us_epa", { pm25: 9 }, 50, "Good"], ["us_epa", { pm25: 9.19 }, 51, "Moderate"], ["us_epa", { pm25: 35.5 }, 101, "Unhealthy for sensitive groups"], ["us_epa", { pm25: 999 }, 500, "Hazardous"],
    ["in_cpcb", { pm25: 60 }, 100, "Satisfactory"], ["in_cpcb", { pm25: 20, pm10: 250 }, 200, "Moderate"],
  ] as const)("%s %o", (standard, mean, value, category) => { expect(particulateAqi(standard, mean)).toMatchObject({ value, category }); });
  it("gives no index without a measurement", () => {
    expect(particulateAqi("us_epa", {})).toBeUndefined();
    expect(particulateAqi("us_epa", { pm25: -1, pm10: NaN })).toBeUndefined();
    expect([20, 21, 60, 80, 100, 101].map(euCategory)).toEqual(["Good", "Fair", "Moderate", "Poor", "Very poor", "Extremely poor"]);
  });
});

describe("outdoor advice", () => {
  const forecast = (over: (h: number) => object) => ({ location: pune, hourly: Array.from({ length: 24 }, (_, i) => ({ time: new Date(Date.parse("2026-12-29T12:00:00Z") + i * HOUR).toISOString().slice(0, 16), ...over((12 + i) % 24) })), daily: [] }) as unknown as WeatherForecast;
  const obs = (o: object) => ({ location: pune, ...o }) as unknown as WeatherObservation;

  it("gives a window of three full hours", () => {
    const a = assessOutdoor("running", obs({ temperatureC: 24, windSpeedKmh: 5 }), forecast((h) => ({ temperatureC: h >= 6 && h < 9 ? 20 : 38, precipitationProbability: 0 })));
    expect(a.bestWindow).toMatchObject({ start: "2026-12-30T06:00", end: "2026-12-30T09:00", reason: "no limiting weather forecast" });
  });
  it("does not recommend hours that have no forecast", () => {
    expect(assessOutdoor("general", obs({}), forecast(() => ({}))).bestWindow).toBeUndefined();
    expect(assessOutdoor("general")).toMatchObject({ rating: null, bestWindow: undefined });
  });
  it("adds up what speaks against going out", () => {
    const calm = forecast(() => ({ temperatureC: 25, precipitationProbability: 0 }));
    expect(assessOutdoor("cycling", obs({ temperatureC: 25, windSpeedKmh: 32 }), calm)).toMatchObject({ rating: "fair", limiters: ["32 km/h wind"] });
    expect(assessOutdoor("running", obs({ temperatureC: 41, uvIndex: 9 }), calm).rating).toBe("avoid");
    expect(assessOutdoor("running", obs({ temperatureC: 25, weatherCode: 95 }), calm).limiters[0]).toBe("thunderstorm");
    expect(assessOutdoor("running", obs({ temperatureC: 25 }), calm, { usAqi: 180 } as never)).toMatchObject({ rating: "poor", limiters: ["air quality index 180"] });
  });
  it("compares places without inventing values", () => {
    const { rows } = comparePlaces([{ location: pune, current: obs({ temperatureC: 24 }) }, { location: pune }]);
    expect(rows.find((r) => r.metric === "temperature")!.values).toEqual([24, null]);
  });
});

describe("weather along a trip", () => {
  const tokyo = { ...pune, latitude: 35.68, longitude: 139.69 };
  const la = { ...pune, latitude: 34.05, longitude: -118.24 };
  it("crosses the date line in one piece and names its assumptions", () => {
    const line = straightLine(tokyo, la, "flight");
    expect(line.coordinates.every(([lon], i) => i === 0 || Math.abs(lon - line.coordinates[i - 1][0]) < 20)).toBe(true);
    expect(line.distanceKm).toBeGreaterThan(8_700);
    expect(line.distanceKm).toBeLessThan(8_900);
    expect(line.basis).toMatch(/not a real flight path/);
    const stops = waypoints(line, NOW);
    expect(stops).toHaveLength(8);
    expect(stops.every((p) => Math.abs(p.longitude) <= 180)).toBe(true);
    expect([stops[0].eta, stops.at(-1)!.eta]).toEqual([new Date(NOW).toISOString(), new Date(NOW + line.durationSeconds * 1000).toISOString()]);
  });
  it("finds the forecast step of the moment", () => {
    const hourly = [{ time: "2026-12-29T11:00" }, { time: "2026-12-29T12:00", stepHours: 6 }];
    expect(stepAt(hourly, "Asia/Kolkata", NOW)).toBe(hourly[0]);
    expect(stepAt(hourly, "Asia/Kolkata", NOW + 5 * HOUR)).toBe(hourly[1]);
    expect(stepAt(hourly, "Asia/Kolkata", NOW + 7 * HOUR)).toBeNull();
  });
  it("never calls a gap in the forecast free of hazards", () => {
    const at = { latitude: 0, longitude: 0, distanceKm: 0, eta: "", place: "X" };
    expect(summarize([{ ...at, weather: { time: "" }, hazards: [] }, { ...at, weather: null, hazards: [] }]).level).toBe("unknown");
    expect(summarize([{ ...at, weather: { time: "" }, hazards: [] }]).level).toBe("no_hazard_found");
    const hazards = hazardsOf({ time: "", precipitationMm: 60, stepHours: 6, windGustKmh: 80, visibilityKm: 0.4, temperatureC: 0 });
    expect(hazards.map((h) => h.code)).toEqual(["heavy_rain", "strong_wind", "low_visibility", "freezing"]);
    expect(summarize([{ ...at, weather: { time: "" }, hazards }])).toMatchObject({ level: "severe", message: expect.stringContaining("10 mm/h") });
  });
});

describe("the model service", () => {
  const at = { latitude: 18.5, longitude: 73.9, elevationM: 99_999 };
  it("answers for every kind, also when the service does not", async () => {
    expect((await predict({}, at)).map((p) => p.status)).toEqual(ML_KINDS.map(() => "unavailable"));
    vi.stubGlobal("fetch", answer("", { status: 503 }));
    expect((await predict({ url: "http://ml" }, at, ["rain-risk"]))[0]).toMatchObject({ status: "unavailable", reason: expect.stringMatching(/starting up/) });
  });
  it("sends the key, leaves out an impossible height and marks missing kinds", async () => {
    const fetchImpl = answer({ predictions: [{ kind: "rain-risk", status: "ok" }] });
    vi.stubGlobal("fetch", fetchImpl);
    expect((await predict({ url: "http://ml/", apiKey: "k" }, at, ["rain-risk", "wind-risk"])).map((p) => p.status)).toEqual(["ok", "unavailable"]);
    const [url, init] = fetchImpl.mock.calls[0];
    expect([url, init.headers["X-API-Key"], JSON.parse(init.body).elevation_m]).toEqual(["http://ml/v1/predict", "k", null]);
  });
});

describe("start-up checks", () => {
  const live = { DEMO_MODE: "off", DATABASE_URL: "postgresql://x/y", REDIS_URL: "redis://x" };
  it("refuses a live server without its stores, or production without a session secret", () => {
    expect(() => validateConfig(loadConfig({ DEMO_MODE: "off" } as never))).toThrow(/DATABASE_URL/);
    expect(() => validateConfig(loadConfig({ ...live, REDIS_URL: "" } as never))).toThrow(/REDIS_URL/);
    vi.stubEnv("SESSION_SECRET", "short");
    expect(() => validateConfig(loadConfig({ ...live, NODE_ENV: "production" } as never))).toThrow(/SESSION_SECRET/);
    vi.stubEnv("SESSION_SECRET", "x".repeat(32));
    expect(validateConfig(loadConfig({ ...live, NODE_ENV: "production" } as never)).join()).toMatch(/OPEN_METEO_API_KEY/);
    vi.unstubAllEnvs();
  });
  it("refuses impossible numbers and ignores unsafe feeds", () => {
    expect(() => validateConfig(loadConfig({ PORT: "99999" } as never))).toThrow(/PORT/);
    expect(() => validateConfig(loadConfig({ RATE_LIMIT_MAX_REQUESTS: "-1" } as never))).toThrow(/RATE_LIMIT/);
    expect(loadConfig({ CAP_FEEDS: "A|https://a.example/x,B|http://b.example,C" } as never).capFeeds).toEqual([{ label: "A", url: "https://a.example/x" }]);
  });
});
