import { useEffect, useState } from "react";
import { MapPin, Star, Trash2 } from "lucide-react";
import { ApiError, dropSession, hasSession, own } from "../lib/api";
import { LANG_NAMES } from "../lib/i18n";
import { LANGS } from "../../shared/i18n/conditions";
import { DEFAULTS, forgetPlaces, samePlace, toggleSaved, update, type Place, type Settings } from "../lib/store";
import type { NotificationState } from "../lib/types";
import { useApi } from "../lib/useApi";
import { PlaceSearch } from "../components/PlaceSearch";
import { Button, Card, Choice, Field, IconButton, inputClass, Loader, Notice, Toggle, useApp } from "../components/ui";

export function SettingsView({ place }: { place: Place | null }) {
  const { t, s } = useApp();
  const row = <K extends "theme" | "temperature" | "wind" | "distance" | "clock">(key: K, label: string, options: { id: Settings[K]; label: string }[]) => (
    <div className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm"><span>{label}</span><Choice<Settings[K]> label={label} value={s[key]} options={options} onChange={(v) => update({ [key]: v } as Partial<Settings>)} /></div>
  );
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <h1 className="text-xl font-semibold">{t("settings")}</h1>
      <Card title={t("display")}>
        <Field label={t("language")}><select className={inputClass} value={s.lang} onChange={(e) => update({ lang: e.target.value as Settings["lang"] })}>{LANGS.map((l) => <option key={l} value={l} lang={l}>{LANG_NAMES[l]}</option>)}</select></Field>
        <div className="mt-2 divide-y divide-line">
          {row("theme", t("theme"), [{ id: "auto", label: t("automatic") }, { id: "light", label: t("light") }, { id: "dark", label: t("dark") }])}
          {row("temperature", t("temperature"), [{ id: "C", label: "°C" }, { id: "F", label: "°F" }])}
          {row("wind", t("wind"), [{ id: "kmh", label: "km/h" }, { id: "mph", label: "mph" }, { id: "ms", label: "m/s" }])}
          {row("distance", t("distance"), [{ id: "km", label: "km" }, { id: "mi", label: "mi" }])}
          {row("clock", t("times"), [{ id: "local", label: t("localTime") }, { id: "utc", label: "UTC" }])}
        </div>
      </Card>
      <Card title={t("locations")} id="places">
        <Toggle label={t("autoLocation")} hint={t("autoLocationHint")} checked={s.autoLocation} onChange={(autoLocation) => update({ autoLocation })} />
        <Toggle label={t("followLocation")} hint={t("followLocationHint")} checked={s.followLocation} onChange={(followLocation) => update({ followLocation })} />
        <Toggle label={t("rememberPlaces")} hint={t("rememberPlacesHint")} checked={s.rememberPlaces} onChange={(rememberPlaces) => update({ rememberPlaces })} />
        <div className="mt-3"><PlaceSearch placeholder={t("addPlace")} onPick={(p) => { if (!s.saved.some((x) => samePlace(x, p))) toggleSaved(p); }} /></div>
        {s.saved.length === 0 ? <p className="mt-3 text-sm text-muted">{t("nothingSaved")}</p> : <ul className="mt-3 divide-y divide-line">{s.saved.map((p) => { const main = samePlace(p, s.defaultPlace); return (
          <li key={p.fullLabel} className="flex items-center gap-2 py-1 text-sm"><Star className="size-4 shrink-0 text-muted" aria-hidden /><span className="min-w-0 flex-1 truncate">{p.fullLabel}</span>
            <Button kind="quiet" aria-pressed={main} onClick={() => update({ defaultPlace: main ? null : p })}>{t(main ? "isDefault" : "makeDefault")}</Button>
            <IconButton label={`${t("remove")}: ${p.name}`} onClick={() => toggleSaved(p)}><Trash2 className="size-4" aria-hidden /></IconButton></li>); })}</ul>}
      </Card>
      <Notifications place={place} />
      <Privacy />
      <Sources />
    </div>
  );
}

const RULES = { rain: 60, heat: 38, aqi: 150, warning: "yellow" } as const;
type SimpleRule = keyof typeof RULES;
const toKey = (b64: string) => Uint8Array.from(atob(b64.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

function Notifications({ place }: { place: Place | null }) {
  const { t, f, s } = useApp();
  // Nothing is stored on the server until the person turns this on.
  const [on, setOn] = useState(hasSession());
  const [state, setState] = useState<NotificationState | null>(null);
  const [error, setError] = useState("");
  const [type, setType] = useState<SimpleRule | "trip">("rain");
  const [limit, setLimit] = useState<string>("60");
  const [to, setTo] = useState<Place | null>(null);
  const [when, setWhen] = useState("");
  const run = async (work: () => Promise<unknown>) => {
    try { setError(""); await work(); setState(await own<NotificationState>("GET", "/notifications")); } catch (e) { setError(e instanceof ApiError ? e.message : String(e)); }
  };
  useEffect(() => { if (on) void run(async () => undefined); }, [on]);
  const spot = (p: Place) => ({ name: p.name, latitude: Number(p.latitude.toFixed(3)), longitude: Number(p.longitude.toFixed(3)), timezone: p.timezone, countryCode: p.countryCode, state: p.state, district: p.district });
  const add = () => run(() => own("POST", "/notifications/rules", type === "trip" ? { type, place: spot(place!), to: spot(to!), departure: new Date(when).toISOString() }
    : { type, place: spot(place!), threshold: type === "warning" ? limit : type === "heat" && s.temperature === "F" ? Math.round(((Number(limit) - 32) / 1.8) * 10) / 10 : Number(limit) }));
  const settings = (change: Partial<NotificationState["settings"]>) => run(() => own("PUT", "/notifications/settings", { ...state!.settings, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, language: s.lang, ...change }));
  const push = () => run(async () => {
    if (!("serviceWorker" in navigator) || !("PushManager" in window)) throw new Error(t("pushUnsupported"));
    if ((await Notification.requestPermission()) !== "granted") throw new Error(t("pushDenied"));
    const reg = await navigator.serviceWorker.getRegistration();
    if (!reg) throw new Error(t("pushUnsupported"));
    const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: toKey(state!.vapidPublicKey!) });
    await own("POST", "/notifications/push", sub.toJSON());
    await own("PUT", "/notifications/settings", { ...state!.settings, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, language: s.lang });
  });
  const pushOff = () => run(async () => {
    const reg = await navigator.serviceWorker?.getRegistration();
    await (await reg?.pushManager.getSubscription())?.unsubscribe();
    await own("DELETE", "/notifications/push");
  });
  const choose = (v: typeof type) => { setType(v); if (v !== "trip") setLimit(v === "heat" && s.temperature === "F" ? "100" : String(RULES[v])); };
  const quiet = state?.settings.quietHours;

  return (
    <Card title={t("notifications")} id="notifications">
      {!on ? <><p className="mb-3 text-sm text-muted">{t("notificationsHint")}</p><Button onClick={() => setOn(true)}>{t("setUp")}</Button></> : (
        <div className="space-y-4">
          {error && <Notice kind="warning">{error}</Notice>}
          {place ? (
            <div className="flex flex-wrap items-end gap-3">
              <div className="w-48"><Field label={t("notifyMe")}><select className={inputClass} value={type} onChange={(e) => choose(e.target.value as typeof type)}>{(["rain", "heat", "aqi", "warning", "trip"] as const).map((k) => <option key={k} value={k}>{t(`rule_${k}`)}</option>)}</select></Field></div>
              {type === "trip" ? <><div className="w-60 text-sm"><span className="text-muted">{t("to")}</span><PlaceSearch value={to?.fullLabel} clearOnPick={false} onPick={setTo} placeholder={t("to")} /></div><Field label={t("departure")}><input type="datetime-local" className={inputClass} value={when} onChange={(e) => setWhen(e.target.value)} /></Field></>
                : type === "warning" ? <Field label={t("fromLevel")}><select className={inputClass} value={limit} onChange={(e) => setLimit(e.target.value)}>{(["yellow", "orange", "red"] as const).map((k) => <option key={k} value={k}>{t(`severity_${k}`)}</option>)}</select></Field>
                : <div className="w-28"><Field label={type === "rain" ? "%" : type === "heat" ? f.tempUnit : "US AQI"}><input type="number" className={inputClass} value={limit} onChange={(e) => setLimit(e.target.value)} /></Field></div>}
              <Button kind="primary" disabled={!state || !limit || (type === "trip" && (!to || !when))} onClick={() => void add()}>{t("addFor", { place: place.name })}</Button>
            </div>
          ) : <p className="text-sm text-muted">{t("noPlaceChosen")}</p>}
          {state && <>
            {state.rules.length > 0 && <ul className="divide-y divide-line">{state.rules.map(({ id, data: r }) => <li key={id} className="flex items-center gap-2 text-sm"><span className="flex-1">{t(`rule_${r.type}`)} · {r.place.name}{r.type === "trip" ? ` – ${r.to.name}, ${f.moment(r.departure)}` : r.type === "warning" ? ` · ${t(`severity_${r.threshold}`)}` : ` · ${r.type === "heat" ? f.temp(r.threshold) : r.threshold}${r.type === "rain" ? "%" : ""}`}</span><IconButton label={t("remove")} onClick={() => void run(() => own("DELETE", `/notifications/rules/${id}`))}><Trash2 className="size-4" aria-hidden /></IconButton></li>)}</ul>}
            <Toggle label={t("quietHours")} hint={t("quietHoursHint")} checked={!!quiet} onChange={(v) => void settings({ quietHours: v ? { start: "22:00", end: "07:00" } : null })} />
            {quiet && <div className="flex gap-3">{(["start", "end"] as const).map((k) => <Field key={k} label={t(k === "start" ? "from" : "until")}><input type="time" className={inputClass} value={quiet[k]} onChange={(e) => { if (e.target.value) void settings({ quietHours: { ...quiet, [k]: e.target.value } }); }} /></Field>)}</div>}
            {state.pushAvailable ? <Toggle label={t("push")} hint={t("pushHint")} checked={state.pushSubscriptions > 0} onChange={(v) => void (v ? push() : pushOff())} /> : <p className="text-xs text-muted">{t("pushOff")}</p>}
            {!state.persistent && <p className="text-xs text-muted">{t("notPersistent")}</p>}
            {state.notices.length > 0 && <div><h3 className="text-sm font-medium">{t("received")}</h3><ul className="mt-1 space-y-2">{state.notices.slice(0, 10).map((n) => <li key={n.id} className="rounded-xl bg-raised p-3 text-sm"><span className="font-medium">{n.data.title}</span><span className="block text-xs text-muted">{n.data.body} · {f.ago(n.createdAt)}</span></li>)}</ul></div>}
          </>}
        </div>
      )}
    </Card>
  );
}

function Privacy() {
  const { t } = useApp();
  const [done, setDone] = useState("");
  const wipe = async () => {
    try {
      if (hasSession()) await own("DELETE", "/auth/session");
      dropSession();
      forgetPlaces();
      update(DEFAULTS);
      if ("caches" in window) await Promise.all((await caches.keys()).map((k) => caches.delete(k)));
      setDone(t("deleted"));
    } catch (e) {
      setDone(e instanceof ApiError ? e.message : String(e));
    }
  };
  return (
    <Card title={t("privacy")}>
      <ul className="list-disc space-y-1 pl-5 text-sm">{(["privacy1", "privacy2", "privacy3", "privacy4"] as const).map((k) => <li key={k}>{t(k)}</li>)}</ul>
      <div className="mt-4 flex flex-wrap gap-2"><Button onClick={() => { forgetPlaces(); setDone(t("deleted")); }}><MapPin className="size-4" aria-hidden />{t("forgetPlaces")}</Button><Button onClick={() => void wipe()}><Trash2 className="size-4" aria-hidden />{t("deleteAll")}</Button></div>
      {done && <p role="status" className="mt-3 text-sm">{done}</p>}
    </Card>
  );
}

interface Health { providers: { host: string; state: string; lastSuccessAt?: string; lastError?: string }[] }
function Sources() {
  const { t, f } = useApp();
  const health = useApi<Health>("/providers/health", 2);
  return (
    <Card title={t("dataSources")}>
      <ul className="space-y-1 text-sm">{([["Open-Meteo", "https://open-meteo.com/", "CC BY 4.0"], ["MET Norway", "https://api.met.no/", "CC BY 4.0"], ["NASA POWER / GIBS", "https://www.earthdata.nasa.gov/", ""], ["NDMA SACHET", "https://sachet.ndma.gov.in/", ""], ["GDACS", "https://www.gdacs.org/", ""], ["RainViewer", "https://www.rainviewer.com/", ""], ["OpenAQ", "https://openaq.org/", ""], ["OpenStreetMap, OpenFreeMap, OSRM", "https://www.openstreetmap.org/copyright", "ODbL"]] as const).map(([n, u, l]) => <li key={n}><a className="underline" href={u} target="_blank" rel="noreferrer">{n}</a>{l && <span className="text-muted"> · {l}</span>}</li>)}</ul>
      <h3 className="mb-1 mt-4 text-sm font-medium">{t("sourceStatus")}</h3>
      <Loader from={health}>{(d) => d.providers.length === 0 ? <p className="text-sm text-muted">{t("noData")}</p> : <ul className="divide-y divide-line">{d.providers.map((p) => <li key={p.host} className="flex flex-wrap justify-between gap-2 py-2 text-sm"><span>{p.host}</span><span className="text-muted">{t(p.state === "open" ? "unavailable" : "answering")}{p.lastSuccessAt && ` · ${f.ago(p.lastSuccessAt)}`}</span></li>)}</ul>}</Loader>
    </Card>
  );
}
