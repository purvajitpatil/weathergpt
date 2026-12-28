/**
 * Fixed provider answers for the browser tests.
 *
 *   node -r ./tests/e2e/fixture-providers.cjs dist/server.cjs
 *
 * Replaces outbound fetch, so the whole application (providers, caches, routes, interface)
 * runs unchanged against known weather and no outside service is called. This file is never
 * part of a build. E2E_PROVIDERS=down makes every provider fail.
 */
const HOUR = 3_600_000;
const PLACES = [
  { id: 1, name: "Pune", latitude: 18.52, longitude: 73.856, country: "India", country_code: "IN", admin1: "Maharashtra", timezone: "Asia/Kolkata", offset: 19_800 },
  { id: 2, name: "London", latitude: 51.507, longitude: -0.128, country: "United Kingdom", country_code: "GB", admin1: "England", timezone: "Europe/London", offset: 0 },
  { id: 3, name: "London", latitude: 42.983, longitude: -81.233, country: "Canada", country_code: "CA", admin1: "Ontario", timezone: "America/Toronto", offset: -18_000 },
];
const nearest = (lat, lon) => PLACES.reduce((a, b) => (Math.hypot(b.latitude - lat, b.longitude - lon) < Math.hypot(a.latitude - lat, a.longitude - lon) ? b : a));
const range = (n, f) => Array.from({ length: n }, (_, i) => f(i));

function weather(lat, lon, fields, days, zoned) {
  const offset = zoned ? nearest(lat, lon).offset : 0;
  const local = Date.now() + offset * 1000;
  const start = Math.floor(local / (24 * HOUR)) * 24 * HOUR;
  const stamp = (ms) => new Date(ms).toISOString().slice(0, 16);
  const warm = Math.round(30 - Math.abs(lat) / 3);
  // Rain is certain and steady, so that a question about rain has one right answer.
  const one = (k) => ({
    temperature_2m: warm, apparent_temperature: warm + 2, relative_humidity_2m: 70, dew_point_2m: warm - 6, is_day: 1, precipitation: 2, rain: 2, showers: 0, snowfall: 0,
    precipitation_probability: 90, weather_code: 63, cloud_cover: 95, pressure_msl: 1004, surface_pressure: 950, wind_speed_10m: 18, wind_direction_10m: 240, wind_gusts_10m: 35, visibility: 6000, uv_index: 3,
    temperature_2m_max: warm + 3, temperature_2m_min: warm - 4, daylight_duration: 40_000, precipitation_probability_max: 90, precipitation_sum: 48, precipitation_hours: 24,
    wind_speed_10m_max: 22, wind_gusts_10m_max: 40, uv_index_max: 5, us_aqi: 82, european_aqi: 45, pm2_5: 27, pm10: 51, nitrogen_dioxide: 12, ozone: 60, carbon_monoxide: 300, sulphur_dioxide: 4,
  })[k] ?? null;
  const row = (names, n, time) => ({ time: range(n, time), ...Object.fromEntries(names.map((k) => [k, range(n, () => one(k))])) });
  const out = { latitude: lat, longitude: lon, elevation: 560, utc_offset_seconds: offset, timezone: nearest(lat, lon).timezone };
  if (fields.current) out.current = { time: stamp(Math.floor(local / (HOUR / 4)) * (HOUR / 4)), interval: 900, ...Object.fromEntries(fields.current.map((k) => [k, one(k)])) };
  if (fields.hourly) out.hourly = row(fields.hourly, days * 24, (i) => stamp(start + i * HOUR));
  if (fields.daily) out.daily = { ...row(fields.daily, days, (i) => stamp(start + i * 24 * HOUR).slice(0, 10)), sunrise: range(days, (i) => stamp(start + (i * 24 + 7) * HOUR)), sunset: range(days, (i) => stamp(start + (i * 24 + 18) * HOUR)) };
  return out;
}

const iso = (hours) => new Date(Date.now() + hours * HOUR).toISOString();
const FEED = "https://sachet.ndma.gov.in/cap_public_website/FetchXMLFile?identifier=E2E-1";
const cap = () => `<?xml version="1.0"?><cap:alert xmlns:cap="urn:oasis:names:tc:emergency:cap:1.2"><cap:identifier>E2E-1</cap:identifier><cap:sender>test@example.org</cap:sender>
<cap:sent>${iso(-1)}</cap:sent><cap:status>Actual</cap:status><cap:msgType>Alert</cap:msgType><cap:scope>Public</cap:scope><cap:info><cap:language>en-IN</cap:language><cap:category>Met</cap:category>
<cap:event>Heavy rain</cap:event><cap:urgency>Expected</cap:urgency><cap:severity>Severe</cap:severity><cap:certainty>Likely</cap:certainty><cap:effective>${iso(-1)}</cap:effective><cap:expires>${iso(6)}</cap:expires>
<cap:senderName>Test Weather Office</cap:senderName><cap:headline>Heavy rain warning for Pune district</cap:headline><cap:description>Heavy rain is likely over Pune.</cap:description><cap:instruction>Avoid flooded roads.</cap:instruction>
<cap:area><cap:areaDesc>Pune</cap:areaDesc><cap:polygon>18.0,73.3 18.0,74.4 19.0,74.4 19.0,73.3 18.0,73.3</cap:polygon></cap:area></cap:info></cap:alert>`;

const json = (body) => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
const xml = (body) => new Response(body, { headers: { "Content-Type": "application/xml" } });

function reply(url) {
  const q = url.searchParams;
  const list = (k) => q.get(k)?.split(",");
  switch (url.host) {
    case "api.open-meteo.com":
    case "air-quality-api.open-meteo.com": {
      if (url.pathname.startsWith("/data/")) return json({ last_run_initialisation_time: Date.now() / 1000 - 6 * 3600, last_run_availability_time: Date.now() / 1000 - 2 * 3600, update_interval_seconds: 21_600, temporal_resolution_seconds: 3600 });
      if (url.pathname.endsWith("/elevation")) return json({ elevation: [560] });
      const lats = list("latitude"), lons = list("longitude");
      const rows = lats.map((lat, i) => weather(Number(lat), Number(lons[i]), { current: list("current"), hourly: list("hourly"), daily: list("daily")?.filter((k) => k !== "sunrise" && k !== "sunset") }, Number(q.get("forecast_days") ?? 7), q.get("timezone") !== "GMT"));
      return json(rows.length > 1 ? rows : rows[0]);
    }
    case "geocoding-api.open-meteo.com": return json({ results: PLACES.filter((p) => p.name.toLowerCase().startsWith((q.get("name") ?? "").toLowerCase())) });
    case "nominatim.openstreetmap.org": {
      const p = nearest(Number(q.get("lat")), Number(q.get("lon")));
      return json(url.pathname === "/reverse" ? { name: p.name, lat: String(p.latitude), lon: String(p.longitude), addresstype: "city", display_name: `${p.name}, ${p.admin1}, ${p.country}`, address: { city: p.name, state: p.admin1, country: p.country, country_code: p.country_code.toLowerCase() } } : []);
    }
    case "sachet.ndma.gov.in": return xml(url.pathname.includes("rss") ? `<rss version="2.0"><channel><title>Alerts</title><item><title>Heavy rain</title><link>${FEED}</link></item></channel></rss>` : cap());
    case "www.gdacs.org": return json({ type: "FeatureCollection", features: [] });
    case "api.rainviewer.com": {
      const now = Math.floor(Date.now() / 600_000) * 600;
      return json({ version: "2.0", generated: now, host: "https://tilecache.rainviewer.com", radar: { past: range(13, (i) => ({ time: now - (12 - i) * 600, path: `/v2/radar/${i}` })), nowcast: [] }, satellite: { infrared: [] } });
    }
    default: return new Response("not part of the test", { status: 404 });
  }
}

const real = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(typeof input === "string" ? input : input.url ?? input.href);
  if (url.hostname === "localhost" || url.hostname === "127.0.0.1") return real(input, init);
  if (process.env.E2E_PROVIDERS === "down") throw new TypeError("fetch failed");
  return reply(url);
};
