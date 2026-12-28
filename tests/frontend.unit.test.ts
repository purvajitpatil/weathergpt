/** The parts of the interface that turn data into text and colours. The pages are tested in tests/e2e. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { formatter, MISSING } from "../src/lib/format";
import { colourOf, GRID_LAYERS } from "../src/lib/mapLayers";
import { choosePlace, DEFAULTS, forgetPlaces, settings, toggleSaved, update, type Place } from "../src/lib/store";
import { translator } from "../src/lib/i18n";
import { en } from "../src/locales/en";
import { asleep, wake } from "../src/lib/wake";
import { coarseRing } from "../src/server/services/alertsService";

const f = formatter({ ...DEFAULTS, lang: "en", temperature: "C", wind: "kmh", distance: "km", clock: "local" });
const us = formatter({ ...DEFAULTS, lang: "en", temperature: "F", wind: "mph", distance: "mi", clock: "local" });

describe("numbers and units", () => {
  it("never shows a missing value as zero", () => {
    for (const show of [f.temp, f.rain, f.percent, f.distance, f.num, (v: undefined) => f.wind(v)]) {
      expect(show(undefined)).toBe(MISSING);
      expect(show(NaN as unknown as undefined)).toBe(MISSING);
    }
    expect(f.rain(0)).toBe("0 mm");
    expect(f.temp(-0.3)).toBe("0°");
  });
  it("converts units", () => {
    expect(us.temp(30)).toBe("86°");
    expect(us.wind(100)).toBe("62 mph");
    expect(us.rain(25.4)).toBe("1 in");
    expect(us.distance(160.9)).toBe("100 mi");
  });
  it("shows wall time at the place, or UTC when chosen", () => {
    expect(f.time("2026-07-01T17:30", 19_800)).toMatch(/^(17:30|05:30\s?PM)$/i);
    const utc = formatter({ ...DEFAULTS, lang: "en", clock: "utc" });
    expect(utc.time("2026-07-01T17:30", 19_800)).toMatch(/12:00.*UTC$/i);
  });
  it("uses Latin digits in every language", () => {
    for (const lang of ["hi", "mr", "ta", "te", "bn", "gu", "kn"] as const) expect(formatter({ ...DEFAULTS, lang, temperature: "C" }).temp(31)).toBe("31°");
  });
});

describe("map colours", () => {
  it("gives every layer a colour and readable text at any value", () => {
    for (const layer of GRID_LAYERS) for (const v of [-80, 0, 15, 60, 1000, 5000]) {
      const c = colourOf(layer, v);
      expect(c.fill, `${layer} ${v}`).toMatch(/^(#|rgb)/);
      expect(c.text).toBeTruthy();
    }
  });
});

describe("translations", () => {
  const placeholders = (s: string) => (s.match(/\{\w+\}/g) ?? []).sort();
  it.each(["hi", "mr", "ta", "te", "bn", "gu", "kn"] as const)("%s has every text, with the same placeholders, in its own script", async (lang) => {
    const texts = (await import(`../src/locales/${lang}.ts`)).default as Record<string, string>;
    expect(Object.keys(texts).sort()).toEqual(Object.keys(en).sort());
    for (const [key, text] of Object.entries(texts)) {
      expect(text.trim(), key).not.toBe("");
      expect(placeholders(text), key).toEqual(placeholders(en[key as keyof typeof en]));
    }
    const own = Object.values(texts).filter((x) => /[\u0900-\u0D7F]/.test(x)).length;
    expect(own / Object.keys(texts).length).toBeGreaterThan(0.9);
  });
  it("fills in values and leaves unknown ones visible", () => {
    const t = translator("en");
    expect(t("askingAbout", { place: "Pune" })).toBe("Asking about Pune");
    expect(t("askingAbout", {})).toContain("{place}");
  });
});

describe("places in this browser", () => {
  const place = (name: string, latitude: number, extra = {}): Place => ({ name, latitude, longitude: 10, fullLabel: name, ...extra });
  afterEach(() => vi.unstubAllGlobals());

  it("keeps recents without repeats, and never lists the device position", () => {
    vi.stubGlobal("window", {});
    vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => undefined });
    choosePlace(place("A", 1)); choosePlace(place("B", 2)); choosePlace(place("A", 1));
    choosePlace(place("Here", 3, { device: { accuracyM: 20, at: "2026-01-01T00:00:00Z" } }));
    expect(settings().recent.map((p) => p.name)).toEqual(["A", "B"]);
    expect(settings().place?.name).toBe("Here");
    toggleSaved(settings().place!);
    expect(settings().saved[0].device).toBeUndefined();
    forgetPlaces();
    expect(settings()).toMatchObject({ place: null, saved: [], recent: [] });
  });

  it("stores no place when remembering is off", () => {
    const written: string[] = [];
    vi.stubGlobal("window", {});
    vi.stubGlobal("localStorage", { getItem: () => null, setItem: (_k: string, v: string) => written.push(v) });
    update({ rememberPlaces: false });
    choosePlace(place("Secret place", 5)); toggleSaved(place("Secret place", 5));
    expect(written.length).toBeGreaterThan(0);
    expect(written.join()).not.toContain("Secret place");
  });
});

describe("warning outlines", () => {
  it("drops detail but keeps a closed ring", () => {
    const ring = Array.from({ length: 721 }, (_, i): [number, number] => [70 + Math.cos((i * Math.PI) / 360), 20 + Math.sin((i * Math.PI) / 360)]);
    const out = coarseRing(ring)!;
    expect(out.length).toBeLessThan(ring.length / 2);
    expect(out.length).toBeGreaterThan(20);
    expect(out[0]).toEqual(out[out.length - 1]);
    expect(coarseRing(undefined)).toBeNull();
  });
});

describe("services that sleep on the free host", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

  it("sees which part an answer was missing", () => {
    expect(asleep({ modelStatus: "UNAVAILABLE" })).toBe("models");
    expect(asleep(undefined, "ml_unavailable")).toBe("models");
    expect(asleep({ ai: { configured: true, reachable: false } })).toBe("ai");
    for (const fine of [{ modelStatus: "LIVE" }, { modelStatus: "NOT_CONFIGURED" }, { ai: { configured: false, reachable: false } }, { ai: { configured: true, reachable: true } }, null, []]) expect(asleep(fine)).toBeNull();
  });
  it("asks from outside until the service answers, once for everybody", async () => {
    vi.useFakeTimers();
    const answers = [new Response("<html>", { status: 502 }), Response.json({ status: "ok" })];
    const fetch = vi.fn(async (_url: string) => answers.shift()!);
    vi.stubGlobal("fetch", fetch);
    const both = Promise.all([wake("ai"), wake("ai")]);
    await vi.advanceTimersByTimeAsync(6_000);
    expect(await both).toEqual([true, true]);
    expect(fetch.mock.calls.map((c) => c[0])).toEqual(["/wake/ai", "/wake/ai"]);
  });
  it("does not wait where nothing sleeps", async () => {
    vi.stubGlobal("fetch", async () => new Response("<!doctype html>", { headers: { "Content-Type": "text/html" } }));
    expect(await wake("models")).toBe(false);
  });
});
