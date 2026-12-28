import { beforeEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/server/config";
import type { WeatherGPTEngine } from "../src/server/engine";
import type { AlertService } from "../src/server/services/alertsService";
import type { Intelligence } from "../src/server/services/intelligence";
import { inQuietHours, NotificationService, pushSchema, ruleSchema, settingsSchema, type Notice } from "../src/server/services/notifications";
import { SessionStore } from "../src/server/services/sessionStore";
import { toLocalIso } from "../src/server/utils/localTime";

const place = { name: "Pune", latitude: 18.52, longitude: 73.86, timezone: "Asia/Kolkata" };
const at = (hours: number) => toLocalIso(Date.now() + hours * 3_600_000, place.timezone);
let weather: { pop?: number; feels?: number; aqi?: number; alerts: { id: string; severity: string; title: string; source: string; provenance: { isDemo: boolean } }[] };
let store: SessionStore;
let sent: string[];
let service: NotificationService;

beforeEach(() => {
  weather = { alerts: [] };
  store = new SessionStore();
  sent = [];
  service = new NotificationService({
    cfg: loadConfig({ VAPID_PUBLIC_KEY: "BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM", VAPID_PRIVATE_KEY: "tBHItJI5svbpez7KI4CCXg".padEnd(43, "A"), VAPID_SUBJECT: "mailto:a@example.org" }),
    engine: { fetcher: {
      getForecast: async () => ({ location: place, daily: [], hourly: [1, 2, 3].map((h) => ({ time: at(h), precipitationProbability: weather.pop, feelsLikeC: weather.feels, stepHours: 1 })) }),
      getAqi: async () => ({ usAqi: weather.aqi }),
    } } as unknown as WeatherGPTEngine,
    intel: {} as Intelligence,
    alerts: { getActiveForLocation: async () => weather.alerts } as unknown as AlertService,
    store, send: (async (_s: unknown, body: string) => { sent.push(body); }) as never,
  });
});

const add = (type: string, extra = {}) => store.put("s1", "rule", ruleSchema.parse({ type, place, ...extra }));
const warning = (id: string, severity: string, isDemo = false) => ({ id, severity, title: "Heavy rain", source: "NDMA", provenance: { isDemo } });

describe("notification rules", () => {
  it("fires at the threshold, not below, and not twice within six hours", async () => {
    await add("rain", { threshold: 60 });
    weather.pop = 59;
    expect(await service.run()).toBe(0);
    weather.pop = 60;
    expect(await service.run()).toBe(1);
    expect(await service.run()).toBe(0);
    expect((await store.list<Notice>("notice", "s1"))[0].data.title).toContain("Pune");
  });
  it("does not treat a missing value as zero or as a hit", async () => {
    await add("rain"); await add("heat", { threshold: 20 }); await add("aqi", { threshold: 50 });
    expect(await service.run()).toBe(0);
  });
  it("tells each official warning once and never a demo one", async () => {
    await add("warning");
    weather.alerts = [warning("demo", "red", true)];
    expect(await service.run()).toBe(0);
    weather.alerts = [warning("a", "orange")];
    expect(await service.run()).toBe(1);
    expect(await service.run(Date.now() + 24 * 3_600_000)).toBe(0);
    weather.alerts = [warning("b", "orange")];
    expect(await service.run()).toBe(1);
  });
  it("stays quiet at night except for a red warning", async () => {
    const now = at(0).slice(11, 16);
    const later = at(2).slice(11, 16);
    await store.put("s1", "settings", settingsSchema.parse({ quietHours: { start: now, end: later }, timezone: place.timezone }), "settings");
    await add("rain"); weather.pop = 90;
    expect(await service.run()).toBe(0);
    await add("warning"); weather.alerts = [warning("r", "red")];
    expect(await service.run()).toBe(1);
  });
  it("sends to the browser when push is set up", async () => {
    await store.put("s1", "push", { endpoint: "https://fcm.googleapis.com/x", keys: { p256dh: "a", auth: "b" } });
    await add("aqi", { threshold: 100 }); weather.aqi = 160;
    await service.run();
    expect(JSON.parse(sent[0]).title).toContain("160");
  });
});

describe("notification input", () => {
  it("handles quiet hours that cross midnight, in the person's time zone", () => {
    const s = settingsSchema.parse({ quietHours: { start: "22:00", end: "07:00" }, timezone: "Asia/Kolkata" });
    expect(inQuietHours(s, Date.parse("2026-12-28T18:00:00Z"))).toBe(true); // 23:30 in India
    expect(inQuietHours(s, Date.parse("2026-12-28T06:00:00Z"))).toBe(false); // 11:30 in India
  });
  it("only accepts real push services, so the server cannot be pointed at other hosts", () => {
    const sub = (endpoint: string) => pushSchema.safeParse({ endpoint, keys: { p256dh: "a", auth: "b" } }).success;
    expect(sub("https://fcm.googleapis.com/fcm/send/abc")).toBe(true);
    expect(sub("https://updates.push.services.mozilla.com/wpush/v2/x")).toBe(true);
    for (const bad of ["http://fcm.googleapis.com/x", "https://localhost/x", "https://169.254.169.254/", "https://fcm.googleapis.com.evil.test/x", "https://fcm.googleapis.com:8443/x"]) expect(sub(bad), bad).toBe(false);
  });
});
