/**
 * WeatherGPT — Temporal & Timezone Intelligence Service.
 *
 * Implements:
 * - Sub-second timezone offset, DST state, local date and time resolution.
 * - Astronomical solar calculations (sunrise, sunset, solar noon, day length, isDay).
 * - Deterministic relative time resolver ("today", "tomorrow", "tonight",
 *   "this evening", "tomorrow morning", "next weekend", "yesterday")
 *   strictly bounded to the target location's IANA timezone.
 * - Never lets an LLM calculate temporal coordinates independently.
 */

export interface LocationTemporalContext {
  latitude: number;
  longitude: number;
  timezone: string;
  utcOffset: string;        // e.g. "+05:30", "-04:00"
  utcOffsetMinutes: number; // e.g. 330, -240
  isDst: boolean;
  localDate: string;        // "YYYY-MM-DD"
  localTime: string;        // "HH:mm:ss"
  localFormatted: string;   // e.g. "Monday, 21 September 2026, 10:45 PM"
  sunrise: string;          // ISO in UTC or local HH:mm
  sunset: string;           // ISO in UTC or local HH:mm
  solarNoon: string;        // local HH:mm
  dayLengthMinutes: number;
  dayLengthFormatted: string; // e.g. "12h 14m"
  isDay: boolean;
}

export interface ResolvedTimeWindow {
  bucket:
    | "now"
    | "today"
    | "tomorrow"
    | "tonight"
    | "this_evening"
    | "tomorrow_morning"
    | "weekend"
    | "yesterday"
    | "custom";
  label: string;
  startISO: string;
  endISO: string;
  localStartDate: string;
  localEndDate: string;
}

/**
 * High-precision solar calculator based on standard NOAA solar geometry.
 */
function calculateSunTimes(
  lat: number,
  lon: number,
  localDateStr: string,
  utcOffsetMinutes: number
): { sunriseMin: number; sunsetMin: number; solarNoonMin: number } {
  const [y, m, d] = localDateStr.split("-").map(Number);
  // Day of the year
  const startOfYear = Date.UTC(y, 0, 1);
  const currentDay = Date.UTC(y, m - 1, d);
  const dayOfYear = Math.floor((currentDay - startOfYear) / 86400000) + 1;

  // Fractional year in radians
  const gamma = (2 * Math.PI / 365) * (dayOfYear - 1);

  // Equation of time in minutes
  const eqtime =
    229.18 *
    (0.000075 +
      0.001868 * Math.cos(gamma) -
      0.032077 * Math.sin(gamma) -
      0.014615 * Math.cos(2 * gamma) -
      0.040849 * Math.sin(2 * gamma));

  // Solar declination in radians
  const decl =
    0.006918 -
    0.399912 * Math.cos(gamma) +
    0.070257 * Math.sin(gamma) -
    0.006758 * Math.cos(2 * gamma) +
    0.000907 * Math.sin(2 * gamma) -
    0.002697 * Math.cos(3 * gamma) +
    0.00148 * Math.sin(3 * gamma);

  const latRad = (lat * Math.PI) / 180;
  // Zenith for sunrise/sunset (90.833° for atmospheric refraction)
  const zenithRad = (90.833 * Math.PI) / 180;

  const cosHourAngle =
    (Math.cos(zenithRad) - Math.sin(latRad) * Math.sin(decl)) /
    (Math.cos(latRad) * Math.cos(decl));

  let hourAngleDeg = 90;
  if (cosHourAngle >= 1) {
    // Polar night (sun never rises)
    hourAngleDeg = 0;
  } else if (cosHourAngle <= -1) {
    // Midnight sun (sun never sets)
    hourAngleDeg = 180;
  } else {
    hourAngleDeg = (Math.acos(cosHourAngle) * 180) / Math.PI;
  }

  // Solar noon in minutes from midnight UTC
  const solarNoonUtcMin = 720 - 4 * lon - eqtime;
  // Convert to local time minutes
  const solarNoonMin = Math.round((solarNoonUtcMin + utcOffsetMinutes + 1440) % 1440);
  const halfDayMin = hourAngleDeg * 4;

  const sunriseMin = Math.round((solarNoonMin - halfDayMin + 1440) % 1440);
  const sunsetMin = Math.round((solarNoonMin + halfDayMin + 1440) % 1440);

  return { sunriseMin, sunsetMin, solarNoonMin };
}

function pad(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

function formatMinutes(min: number): string {
  const h = Math.floor(min / 60) % 24;
  const m = Math.floor(min % 60);
  return `${pad(h)}:${pad(m)}`;
}

/**
 * Get time parts and offset in a given timezone for a specific UTC date.
 */
export function getTimezoneInfo(timezone: string, date: Date = new Date()): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  dateStr: string;
  timeStr: string;
  formatted: string;
  utcOffsetMinutes: number;
  utcOffsetStr: string;
  isDst: boolean;
} {
  const validTimezone = isValidTimezone(timezone) ? timezone : "UTC";

  // Use Intl.DateTimeFormat with timeZone
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone: validTimezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });

  const parts = dtf.formatToParts(date);
  const getPart = (type: string) => Number(parts.find((p) => p.type === type)?.value || 0);

  const year = getPart("year");
  const month = getPart("month");
  const day = getPart("day");
  const hour = getPart("hour");
  const minute = getPart("minute");
  const second = getPart("second");

  const dateStr = `${year}-${pad(month)}-${pad(day)}`;
  const timeStr = `${pad(hour)}:${pad(minute)}:${pad(second)}`;

  // Calculate exact offset: local time created in UTC minus actual UTC
  const localAsUtc = Date.UTC(year, month - 1, day, hour, minute, second);
  const utcOffsetMinutes = Math.round((localAsUtc - date.getTime()) / 60000);

  const sign = utcOffsetMinutes >= 0 ? "+" : "-";
  const absOffset = Math.abs(utcOffsetMinutes);
  const offH = Math.floor(absOffset / 60);
  const offM = absOffset % 60;
  const utcOffsetStr = `${sign}${pad(offH)}:${pad(offM)}`;

  // Check DST by comparing standard January vs July offsets
  const janOffset = getStandardOffset(validTimezone, year, 0);
  const julOffset = getStandardOffset(validTimezone, year, 6);
  const stdOffset = Math.min(janOffset, julOffset);
  const isDst = utcOffsetMinutes > stdOffset;

  const longFormatter = new Intl.DateTimeFormat("en-US", {
    timeZone: validTimezone,
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });

  return {
    year,
    month,
    day,
    hour,
    minute,
    second,
    dateStr,
    timeStr,
    formatted: longFormatter.format(date),
    utcOffsetMinutes,
    utcOffsetStr,
    isDst,
  };
}

function getStandardOffset(timezone: string, year: number, month: number): number {
  const d = new Date(Date.UTC(year, month, 1));
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const parts = dtf.formatToParts(d);
  const getPart = (type: string) => Number(parts.find((p) => p.type === type)?.value || 0);
  const localAsUtc = Date.UTC(
    getPart("year"),
    getPart("month") - 1,
    getPart("day"),
    getPart("hour"),
    getPart("minute")
  );
  return Math.round((localAsUtc - d.getTime()) / 60000);
}

export function isValidTimezone(tz?: string): boolean {
  if (!tz) return false;
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/**
 * Compute complete location temporal context.
 */
export function computeLocationTemporal(
  lat: number,
  lon: number,
  timezone: string,
  nowUtc: Date = new Date()
): LocationTemporalContext {
  const tzInfo = getTimezoneInfo(timezone, nowUtc);
  const { sunriseMin, sunsetMin, solarNoonMin } = calculateSunTimes(
    lat,
    lon,
    tzInfo.dateStr,
    tzInfo.utcOffsetMinutes
  );

  const currentMin = tzInfo.hour * 60 + tzInfo.minute;
  const isDay = currentMin >= sunriseMin && currentMin < sunsetMin;

  let dayLengthMin = sunsetMin >= sunriseMin ? sunsetMin - sunriseMin : 1440 - sunriseMin + sunsetMin;
  const dlH = Math.floor(dayLengthMin / 60);
  const dlM = dayLengthMin % 60;

  return {
    latitude: lat,
    longitude: lon,
    timezone: isValidTimezone(timezone) ? timezone : "UTC",
    utcOffset: tzInfo.utcOffsetStr,
    utcOffsetMinutes: tzInfo.utcOffsetMinutes,
    isDst: tzInfo.isDst,
    localDate: tzInfo.dateStr,
    localTime: tzInfo.timeStr,
    localFormatted: tzInfo.formatted,
    sunrise: formatMinutes(sunriseMin),
    sunset: formatMinutes(sunsetMin),
    solarNoon: formatMinutes(solarNoonMin),
    dayLengthMinutes: dayLengthMin,
    dayLengthFormatted: `${dlH}h ${dlM}m`,
    isDay,
  };
}

/**
 * Resolve relative temporal expressions to exact UTC window ranges
 * using the location's specific timezone.
 */
export function resolveTemporalQuery(
  rawExpression: string,
  timezone: string,
  referenceDate: Date = new Date()
): ResolvedTimeWindow {
  const expr = rawExpression.toLowerCase().trim();
  const tzInfo = getTimezoneInfo(timezone, referenceDate);

  const localY = tzInfo.year;
  const localM = tzInfo.month;
  const localD = tzInfo.day;

  // Helper to convert local Y-M-D H:M:S back into UTC ISO
  const toUtcIso = (y: number, m: number, d: number, h: number, min: number, s: number): string => {
    // calculate offset for that specific date in the timezone
    const approx = new Date(Date.UTC(y, m - 1, d, h, min, s));
    const offMin = getTimezoneInfo(timezone, approx).utcOffsetMinutes;
    const exactUtcMs = approx.getTime() - offMin * 60000;
    return new Date(exactUtcMs).toISOString();
  };

  const addDays = (baseDateStr: string, days: number): { y: number; m: number; d: number; dateStr: string } => {
    const [y, m, d] = baseDateStr.split("-").map(Number);
    const dateObj = new Date(Date.UTC(y, m - 1, d + days, 12, 0, 0));
    const ny = dateObj.getUTCFullYear();
    const nm = dateObj.getUTCMonth() + 1;
    const nd = dateObj.getUTCDate();
    return { y: ny, m: nm, d: nd, dateStr: `${ny}-${pad(nm)}-${pad(nd)}` };
  };

  if (expr.includes("tomorrow morning") || expr.includes("udya sakali") || expr.includes("kal subah")) {
    const tmr = addDays(tzInfo.dateStr, 1);
    return {
      bucket: "tomorrow_morning",
      label: `Tomorrow morning (${tmr.dateStr}, 06:00 - 12:00)`,
      startISO: toUtcIso(tmr.y, tmr.m, tmr.d, 6, 0, 0),
      endISO: toUtcIso(tmr.y, tmr.m, tmr.d, 12, 0, 0),
      localStartDate: tmr.dateStr,
      localEndDate: tmr.dateStr,
    };
  }

  if (expr.includes("tonight") || expr.includes("aaj ratri") || expr.includes("aaj raat")) {
    const tmr = addDays(tzInfo.dateStr, 1);
    return {
      bucket: "tonight",
      label: `Tonight (${tzInfo.dateStr} 20:00 - ${tmr.dateStr} 04:00)`,
      startISO: toUtcIso(localY, localM, localD, 20, 0, 0),
      endISO: toUtcIso(tmr.y, tmr.m, tmr.d, 4, 0, 0),
      localStartDate: tzInfo.dateStr,
      localEndDate: tmr.dateStr,
    };
  }

  if (expr.includes("this evening") || expr.includes("aaj sandhyakali") || expr.includes("aaj shaam")) {
    return {
      bucket: "this_evening",
      label: `This evening (${tzInfo.dateStr} 17:00 - 22:00)`,
      startISO: toUtcIso(localY, localM, localD, 17, 0, 0),
      endISO: toUtcIso(localY, localM, localD, 22, 0, 0),
      localStartDate: tzInfo.dateStr,
      localEndDate: tzInfo.dateStr,
    };
  }

  if (expr.includes("tomorrow") || expr.includes("udya") || expr.includes("kal")) {
    const tmr = addDays(tzInfo.dateStr, 1);
    return {
      bucket: "tomorrow",
      label: `Tomorrow (${tmr.dateStr})`,
      startISO: toUtcIso(tmr.y, tmr.m, tmr.d, 0, 0, 0),
      endISO: toUtcIso(tmr.y, tmr.m, tmr.d, 23, 59, 59),
      localStartDate: tmr.dateStr,
      localEndDate: tmr.dateStr,
    };
  }

  if (expr.includes("yesterday") || expr.includes("kaal") || expr.includes("beeta kal")) {
    const yest = addDays(tzInfo.dateStr, -1);
    return {
      bucket: "yesterday",
      label: `Yesterday (${yest.dateStr})`,
      startISO: toUtcIso(yest.y, yest.m, yest.d, 0, 0, 0),
      endISO: toUtcIso(yest.y, yest.m, yest.d, 23, 59, 59),
      localStartDate: yest.dateStr,
      localEndDate: yest.dateStr,
    };
  }

  if (expr.includes("weekend") || expr.includes("next weekend") || expr.includes("shaniwar raviwar")) {
    // Day of week in local time (0 = Sunday, 6 = Saturday)
    const refDayOfWeek = new Date(Date.UTC(localY, localM - 1, localD, 12, 0, 0)).getUTCDay();
    const daysUntilSaturday = (6 - refDayOfWeek + 7) % 7;
    const sat = addDays(tzInfo.dateStr, daysUntilSaturday);
    const sun = addDays(sat.dateStr, 1);
    return {
      bucket: "weekend",
      label: `Weekend (${sat.dateStr} - ${sun.dateStr})`,
      startISO: toUtcIso(sat.y, sat.m, sat.d, 0, 0, 0),
      endISO: toUtcIso(sun.y, sun.m, sun.d, 23, 59, 59),
      localStartDate: sat.dateStr,
      localEndDate: sun.dateStr,
    };
  }

  // Default: "today"
  return {
    bucket: "today",
    label: `Today (${tzInfo.dateStr})`,
    startISO: toUtcIso(localY, localM, localD, 0, 0, 0),
    endISO: toUtcIso(localY, localM, localD, 23, 59, 59),
    localStartDate: tzInfo.dateStr,
    localEndDate: tzInfo.dateStr,
  };
}
