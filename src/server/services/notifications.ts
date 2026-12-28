/**
 * WeatherGPT — weather notifications the person has asked for.
 *
 * Rules are checked on the server every five minutes, right after the warnings (see jobs.ts). A notice goes to the in-app list and,
 * when web push is set up, to the browser. Quiet hours hold everything back except a red
 * official warning.
 */
import * as webpush from "web-push";
import { z } from "zod";
import type { AppConfig } from "../config";
import type { WeatherGPTEngine } from "../engine";
import type { AlertService } from "./alertsService";
import type { Intelligence } from "./intelligence";
import type { ResolvedLocation } from "../core/models";
import { logger } from "../logger";
import { next24h } from "./riskEngine";
import { toLocalIso } from "../utils/localTime";
import { say } from "../assistant/phrases";
import { isLang } from "../../../shared/i18n/conditions";
import type { Item, SessionStore } from "./sessionStore";

const place = z.object({
  name: z.string().min(1).max(120), latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180),
  timezone: z.string().max(60).optional(), countryCode: z.string().length(2).optional(), state: z.string().max(120).optional(), district: z.string().max(120).optional(),
}).strict();

export const ruleSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("rain"), place, threshold: z.number().min(10).max(100).default(60), enabled: z.boolean().default(true) }).strict(),
  z.object({ type: z.literal("heat"), place, threshold: z.number().min(20).max(60).default(38), enabled: z.boolean().default(true) }).strict(),
  z.object({ type: z.literal("aqi"), place, threshold: z.number().min(50).max(500).default(150), enabled: z.boolean().default(true) }).strict(),
  z.object({ type: z.literal("warning"), place, threshold: z.enum(["yellow", "orange", "red"]).default("yellow"), enabled: z.boolean().default(true) }).strict(),
  z.object({ type: z.literal("trip"), place, to: place, mode: z.enum(["driving", "train", "flight"]).default("driving"), departure: z.iso.datetime({ offset: true }), enabled: z.boolean().default(true) }).strict(),
]);
export type Rule = z.infer<typeof ruleSchema>;
type StoredRule = Rule & { lastSentAt?: string; lastKey?: string };

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
export const settingsSchema = z.object({
  quietHours: z.object({ start: time, end: time }).strict().nullable().default(null),
  timezone: z.string().max(60).refine((tz) => { try { new Intl.DateTimeFormat("en", { timeZone: tz }); return true; } catch { return false; } }, "Unknown timezone").default("UTC"),
  language: z.string().refine(isLang, "Unsupported language").default("en"),
}).strict();
export type NotificationSettings = z.infer<typeof settingsSchema>;

/** Only real browser push services: the server posts to this address, so it must not be any URL. */
const PUSH_HOSTS = /^(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|[a-z0-9.-]+\.push\.services\.mozilla\.com|web\.push\.apple\.com|[a-z0-9.-]+\.push\.apple\.com|[a-z0-9.-]+\.notify\.windows\.com)$/;
export const pushSchema = z.object({
  endpoint: z.url().max(1000).refine((u) => { const x = new URL(u); return x.protocol === "https:" && PUSH_HOSTS.test(x.hostname) && !x.port; }, "Not a known push service"),
  expirationTime: z.number().nullable().optional(),
  keys: z.object({ p256dh: z.string().max(200), auth: z.string().max(100) }).strict(),
}).strict();
export type PushSubscriptionData = z.infer<typeof pushSchema>;

export interface Notice { title: string; body: string; type: Rule["type"] | "monitoring"; url: string; read: boolean; ruleId: string }
interface Finding { key: string; title: string; body: string; urgent?: boolean; official?: boolean }

export const MAX_RULES = 20;
const COOLDOWN_MS = 6 * 3_600_000;
const SEVERITY = ["green", "yellow", "orange", "red"];

export function inQuietHours(s: NotificationSettings, now = Date.now()): boolean {
  if (!s.quietHours) return false;
  const local = toLocalIso(now, s.timezone).slice(11, 16);
  const { start, end } = s.quietHours;
  return start <= end ? local >= start && local < end : local >= start || local < end;
}

export class NotificationService {
  private running = false;
  readonly pushEnabled: boolean;

  constructor(private d: { cfg: AppConfig; engine: WeatherGPTEngine; intel: Intelligence; alerts: AlertService; store: SessionStore; send?: typeof webpush.sendNotification }) {
    const { vapidPublicKey: pub, vapidPrivateKey: priv, vapidSubject } = d.cfg;
    this.pushEnabled = !!pub && !!priv && !!vapidSubject;
    if (this.pushEnabled) webpush.setVapidDetails(vapidSubject!, pub!, priv!);
  }

  async settings(sessionId: string): Promise<NotificationSettings> {
    return (await this.d.store.list<NotificationSettings>("settings", sessionId, 1))[0]?.data ?? settingsSchema.parse({});
  }

  /** One pass over every rule. Returns how many notices were created. */
  async run(now = Date.now()): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    let sent = 0;
    try {
      for (const rule of await this.d.store.list<StoredRule>("rule", undefined, 5000)) {
        try {
          if (rule.data.enabled && (await this.check(rule, now))) sent += 1;
        } catch (err) {
          logger.warn("Notification rule failed", { type: rule.data.type, error: (err as Error).message });
        }
      }
    } finally {
      this.running = false;
    }
    return sent;
  }

  private async check(rule: Item<StoredRule>, now: number): Promise<boolean> {
    const settings = await this.settings(rule.sessionId);
    const found = await this.evaluate(rule.data, settings.language, now);
    if (!found) return false;
    const { lastSentAt, lastKey } = rule.data;
    // Every official warning is told once. Other conditions wait six hours before repeating.
    if (found.key === lastKey && (found.official || (lastSentAt && now - Date.parse(lastSentAt) < COOLDOWN_MS))) return false;
    if (inQuietHours(settings, now) && !found.urgent) return false;
    const notice: Notice = { title: found.title, body: found.body, type: rule.data.type, url: rule.data.type === "warning" ? "/#/alerts" : "/#/overview", read: false, ruleId: rule.id };
    await this.d.store.put(rule.sessionId, "rule", { ...rule.data, lastSentAt: new Date(now).toISOString(), lastKey: found.key }, rule.id);
    await this.deliver(rule.sessionId, notice, found.urgent);
    return true;
  }

  /** Puts a notice in the in-app list and sends it to the person's devices. */
  async deliver(sessionId: string, notice: Notice, urgent = false): Promise<void> {
    await this.d.store.put(sessionId, "notice", notice);
    await this.push(sessionId, notice, urgent);
  }

  async evaluate(rule: Rule, lang: string, now = Date.now()): Promise<Finding | null> {
    const loc: ResolvedLocation = { ...rule.place, fullLabel: rule.place.name, source: "user-supplied", isDemo: false };
    const day = (t: number) => toLocalIso(t, loc.timezone).slice(0, 10);
    switch (rule.type) {
      case "rain": {
        const steps = next24h(await this.d.engine.fetcher.getForecast(loc), 12);
        const hit = steps.find((h) => (h.precipitationProbability ?? -1) >= rule.threshold) ?? steps.find((h) => h.precipitationProbability === undefined && (h.precipitationMm ?? 0) / (h.stepHours ?? 1) >= 0.5);
        if (!hit) return null;
        const amount = hit.precipitationProbability !== undefined ? `${say(lang, "rainChance")} ${Math.round(hit.precipitationProbability)}%` : `${say(lang, "rainAmount")} ${hit.precipitationMm} mm`;
        return { key: `rain:${hit.time.slice(0, 10)}`, title: `${loc.name}: ${say(lang, "rainLikely")}`, body: `${hit.time.slice(11, 16)}, ${amount}` };
      }
      case "heat": {
        const steps = next24h(await this.d.engine.fetcher.getForecast(loc));
        const top = steps.reduce<{ t: number; at: string } | null>((a, h) => { const t = h.feelsLikeC ?? h.temperatureC; return t !== undefined && (!a || t > a.t) ? { t, at: h.time } : a; }, null);
        return top && top.t >= rule.threshold ? { key: `heat:${top.at.slice(0, 10)}`, title: `${loc.name}: ${Math.round(top.t)}°C`, body: `${top.at.slice(11, 16)}. ${say(lang, "adviceHeat")}` } : null;
      }
      case "aqi": {
        const value = (await this.d.engine.fetcher.getAqi(loc)).usAqi;
        return value !== undefined && value >= rule.threshold ? { key: `aqi:${day(now)}`, title: `${loc.name}: US AQI ${Math.round(value)}`, body: say(lang, "adviceAir") } : null;
      }
      case "warning": {
        const a = (await this.d.alerts.getActiveForLocation(loc)).find((x) => !x.provenance.isDemo && SEVERITY.indexOf(x.severity) >= SEVERITY.indexOf(rule.threshold));
        return a ? { key: `warning:${a.id}`, official: true, urgent: a.severity === "red", title: `${say(lang, "officialWarning")}: ${loc.name}`, body: `${a.title} (${a.authority ?? a.source})` } : null;
      }
      case "trip": {
        const left = Date.parse(rule.departure) - now;
        if (left < 0 || left > 24 * 3_600_000) return null;
        const to: ResolvedLocation = { ...rule.to, fullLabel: rule.to.name, source: "user-supplied", isDemo: false };
        const trip = await this.d.intel.travel(loc, to, rule.mode, new Date(rule.departure));
        const worst = trip.waypoints.find((w) => w.hazards.some((h) => h.level === "severe")) ?? trip.waypoints.find((w) => w.hazards.length > 0);
        return worst ? { key: `trip:${trip.summary.level}`, title: `${loc.name} → ${to.name}`, body: `${worst.place}: ${worst.hazards[0].detail}` } : null;
      }
    }
  }

  private async push(sessionId: string, notice: Notice, urgent = false): Promise<void> {
    if (!this.pushEnabled) return;
    for (const sub of await this.d.store.list<PushSubscriptionData>("push", sessionId, 10)) {
      try {
        await (this.d.send ?? webpush.sendNotification)(sub.data as webpush.PushSubscription, JSON.stringify({ title: notice.title, body: notice.body, url: notice.url }), { TTL: 3600, urgency: urgent ? "high" : "normal", timeout: 10_000 });
      } catch (err) {
        const status = (err as { statusCode?: number }).statusCode;
        if (status === 404 || status === 410) await this.d.store.remove(sessionId, "push", sub.id);
        else logger.warn("Push delivery failed", { status, error: (err as Error).message });
      }
    }
  }
}
