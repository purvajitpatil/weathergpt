/** Numbers, units and times in the person's language. A missing value is shown as missing. */
import type { Settings } from "./store";

const LOCALE = { en: "en-GB", hi: "hi-IN", mr: "mr-IN", ta: "ta-IN", te: "te-IN", bn: "bn-IN", gu: "gu-IN", kn: "kn-IN" } as const;
type Maybe = number | null | undefined;
export const MISSING = "–";

export function formatter(s: Settings) {
  // Latin digits everywhere: tables stay aligned and match the official warnings.
  const locale = `${s.lang === "en" ? navigator.language.startsWith("en") ? navigator.language : LOCALE.en : LOCALE[s.lang]}-u-nu-latn`;
  const num = (v: Maybe, digits = 0) => (v === null || v === undefined || !Number.isFinite(v) ? null : new Intl.NumberFormat(locale, { maximumFractionDigits: digits }).format(Number(v.toFixed(digits)) || 0));
  const unit = (v: Maybe, digits: number, u: string) => { const n = num(v, digits); return n === null ? MISSING : `${n}${u}`; };
  const f = (v: Maybe) => (v === null || v === undefined ? v : v * 1.8 + 32);
  const wall = (iso: string) => Date.parse(`${iso.length === 10 ? `${iso}T00:00` : iso.slice(0, 16)}Z`);
  const intl = (o: Intl.DateTimeFormatOptions, ms: number) => new Intl.DateTimeFormat(locale, o).format(ms);
  return {
    locale,
    num: (v: Maybe, digits = 0) => num(v, digits) ?? MISSING,
    toTemp: (v: Maybe) => (s.temperature === "F" ? f(v) : v),
    temp: (v: Maybe) => unit(s.temperature === "F" ? f(v) : v, 0, "°"),
    tempUnit: `°${s.temperature}`,
    toWind: (v: Maybe) => (v === null || v === undefined ? v : s.wind === "mph" ? v / 1.609 : s.wind === "ms" ? v / 3.6 : v),
    windUnit: { kmh: "km/h", mph: "mph", ms: "m/s" }[s.wind],
    wind(v: Maybe) { return unit(this.toWind(v), 0, ` ${this.windUnit}`); },
    distance: (km: Maybe) => (s.distance === "mi" ? unit(km === null || km === undefined ? km : km / 1.609, (km ?? 99) < 16 ? 1 : 0, " mi") : unit(km, (km ?? 99) < 10 ? 1 : 0, " km")),
    rain: (mm: Maybe) => (s.temperature === "F" ? unit(mm === null || mm === undefined ? mm : mm / 25.4, 2, " in") : unit(mm, 1, " mm")),
    percent: (v: Maybe) => unit(v, 0, "%"),
    /** `iso` is wall time at the place. With the UTC setting it is shifted by the place's offset. */
    time(iso: string, offsetSeconds?: number) {
      const utc = s.clock === "utc" && offsetSeconds !== undefined;
      return intl({ hour: "2-digit", minute: "2-digit", timeZone: "UTC" }, wall(iso) - (utc ? offsetSeconds * 1000 : 0)) + (utc ? " UTC" : "");
    },
    hour: (iso: string, offsetSeconds?: number) => intl({ hour: "numeric", timeZone: "UTC" }, wall(iso) - (s.clock === "utc" ? (offsetSeconds ?? 0) * 1000 : 0)),
    day: (date: string) => intl({ weekday: "short", timeZone: "UTC" }, wall(date)),
    date: (date: string) => intl({ day: "numeric", month: "short", timeZone: "UTC" }, wall(date)),
    /** an absolute moment, in the time zone of the place when it is known */
    moment: (iso: string, zone?: string) => intl({ day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: s.clock === "utc" ? "UTC" : zone, timeZoneName: "short" }, Date.parse(iso)),
    ago: (iso: string) => {
      const minutes = Math.round((Date.parse(iso) - Date.now()) / 60_000);
      const r = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
      return Math.abs(minutes) < 60 ? r.format(minutes, "minute") : Math.abs(minutes) < 2880 ? r.format(Math.round(minutes / 60), "hour") : r.format(Math.round(minutes / 1440), "day");
    },
    listed: (n: number) => num(n, 0),
  };
}
export type Format = ReturnType<typeof formatter>;

/** The place's wall time now, "YYYY-MM-DDTHH:mm". */
export const nowAt = (offsetSeconds = 0) => new Date(Date.now() + offsetSeconds * 1000).toISOString().slice(0, 16);
