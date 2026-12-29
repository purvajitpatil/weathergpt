/**
 * WeatherGPT — Local wall-clock helpers.
 *
 * Providers report forecast hours as local wall time without an offset
 * ("2026-12-28T15:00"). `new Date()` would read those in the *server's* zone,
 * so all comparisons go through these helpers instead.
 */

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-CA", {
      timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
    });
    formatters.set(timeZone, f);
  }
  return f;
}

/** Instant → "YYYY-MM-DDTHH:mm" in the given IANA zone (UTC when unknown). */
export function toLocalIso(instant: Date | number, timeZone = "UTC"): string {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = formatter(timeZone).formatToParts(instant);
  } catch {
    parts = formatter("UTC").formatToParts(instant);
  }
  const p = Object.fromEntries(parts.map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

/** Seconds east of UTC at the given instant. */
export function utcOffsetSeconds(instant: Date | number, timeZone = "UTC"): number {
  const ms = Math.floor(Number(instant) / 60_000) * 60_000;
  return (Date.parse(`${toLocalIso(ms, timeZone)}:00Z`) - ms) / 1000;
}

/** "YYYY-MM-DDTHH:mm" local wall time → epoch ms. Strings with an explicit offset are honoured. */
export function localIsoToEpoch(local: string, timeZone = "UTC"): number {
  if (/(Z|[+-]\d{2}:?\d{2})$/.test(local)) return Date.parse(local);
  const guess = Date.parse(`${local.length === 16 ? `${local}:00` : local}Z`);
  if (!Number.isFinite(guess)) return NaN;
  const first = guess - utcOffsetSeconds(guess, timeZone) * 1000;
  // Second pass settles the hours next to a daylight-saving change.
  return guess - utcOffsetSeconds(first, timeZone) * 1000;
}

/** Moves a local wall time ("YYYY-MM-DDTHH:mm"). */
export function addMinutes(local: string, minutes: number): string {
  return new Date(Date.parse(`${local.slice(0, 16)}:00Z`) + minutes * 60_000).toISOString().slice(0, 16);
}

export function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}
