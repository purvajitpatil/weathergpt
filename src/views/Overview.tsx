import { Droplets, Eye, Gauge, Leaf, RefreshCw, Sparkles, Star, Sun, Sunrise, Umbrella, Wind, type LucideIcon } from "lucide-react";
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { conditionText } from "../../shared/i18n/conditions";
import { at } from "../lib/api";
import { MISSING, nowAt } from "../lib/format";
import { samePlace, toggleSaved, type Place } from "../lib/store";
import type { DailyForecastPoint, GlobalWeather, HourlyForecastPoint, MapLayersResponse, Risk, WeatherPayload } from "../lib/types";
import { askAssistant, type Outcome, type Progress } from "../lib/ask";
import { advice } from "../lib/advice";
import { AnswerText, Writing } from "../components/Answer";
import { ModelRisks } from "../components/Models";
import { RiskList } from "./Intelligence";
import { useApi } from "../lib/useApi";
import { Button, Card, IconButton, Loader, Source, Status, useApp, WeatherIcon } from "../components/ui";
import { stillActive, WarningCard, WarningsState } from "../components/Warnings";
import { choosePlace, toPlace } from "../lib/store";

const WorldMap = lazy(() => import("../components/WorldMap"));

export const isNight = (time: string, day?: DailyForecastPoint) => (day?.sunrise && day.sunset ? time < day.sunrise || time >= day.sunset : Number(time.slice(11, 13)) < 6 || Number(time.slice(11, 13)) >= 19);
/** Hours from now on, in the place's own time. */
export const upcoming = (d: WeatherPayload) => (d.forecast?.hourly ?? []).filter((h) => h.time.slice(0, 13) >= nowAt(d.forecast?.utcOffsetSeconds).slice(0, 13));

export function HourStrip({ hours, days, offset }: { hours: HourlyForecastPoint[]; days: DailyForecastPoint[]; offset?: number }) {
  const { f, t, s } = useApp();
  return (
    <ul className="no-scrollbar relative -mx-1 flex gap-1 overflow-x-auto" tabIndex={0} aria-label={t("hourly")}>
      {hours.map((h, i) => (
        <li key={h.time} className="flex min-w-16 flex-col items-center gap-1.5 rounded-xl px-2 py-2 text-sm">
          <span className="whitespace-nowrap text-xs text-muted">{i === 0 ? t("now") : f.hour(h.time, offset)}</span>
          <WeatherIcon code={h.weatherCode} night={isNight(h.time, days.find((d) => d.date === h.time.slice(0, 10)))} /><span className="sr-only">{conditionText(h.weatherCode, s.lang)}</span>
          <span className="font-medium">{f.temp(h.temperatureC)}</span>
          <span className="whitespace-nowrap text-xs text-muted">{h.precipitationProbability !== undefined ? f.percent(h.precipitationProbability) : h.precipitationMm ? f.rain(h.precipitationMm) : "\u00a0"}</span>
        </li>
      ))}
    </ul>
  );
}

export function DayList({ days, today }: { days: DailyForecastPoint[]; today: string }) {
  const { f, t, s } = useApp();
  const all = days.flatMap((d) => [d.tempMaxC, d.tempMinC]).filter((v): v is number => v !== undefined);
  const [lo, hi] = [Math.min(...all), Math.max(...all)];
  const pos = (v: number) => ((v - lo) / Math.max(1, hi - lo)) * 100;
  return (
    <ul className="divide-y divide-line">
      {days.map((d) => (
        <li key={d.date} className="relative grid grid-cols-[3.5rem_1.75rem_3.5rem_1fr] items-center gap-2 py-2.5 text-sm sm:grid-cols-[4.5rem_1.75rem_5rem_1fr] sm:gap-3">
          <span className="font-medium">{d.date === today ? t("today") : f.day(d.date)}{d.partialDay && <span className="block text-[11px] font-normal text-muted">{t("restOfDay")}</span>}</span>
          <WeatherIcon code={d.weatherCode} /><span className="sr-only">{conditionText(d.weatherCode, s.lang)}</span>
          <span className="text-xs text-muted">{d.precipitationProbabilityMax !== undefined ? f.percent(d.precipitationProbabilityMax) : f.rain(d.precipitationSumMm)}</span>
          <span className="flex items-center gap-2 tabular-nums">
            <span className="w-9 text-right text-muted">{f.temp(d.tempMinC)}</span>
            <span className="relative h-1.5 flex-1 rounded-full bg-raised" aria-hidden>
              {d.tempMinC !== undefined && d.tempMaxC !== undefined && <span className="absolute inset-y-0 min-w-1.5 rounded-full bg-[var(--series-1)]" style={{ left: `${pos(d.tempMinC)}%`, right: `${100 - pos(d.tempMaxC)}%` }} />}
            </span>
            <span className="w-9">{f.temp(d.tempMaxC)}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

const Tile = ({ icon: Icon, label, value, note }: { icon: LucideIcon; label: string; value: ReactNode; note?: ReactNode }) => (
  <div className="rounded-2xl border border-line bg-surface p-4">
    <div className="flex items-center gap-2 text-xs text-muted"><Icon className="size-4" aria-hidden />{label}</div>
    <div className="mt-1 text-xl font-semibold">{value}</div>
    {note && <div className="mt-0.5 text-xs text-muted">{note}</div>}
  </div>
);
const COMPASS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
export const compass = (deg?: number) => (deg === undefined ? "" : COMPASS[Math.round(deg / 45) % 8]);

export function Overview({ place, dark, changed, ask, go }: { place: Place; dark: boolean; changed: number; ask: (q: string) => void; go: (view: string) => void }) {
  const { t, f, s } = useApp();
  const weather = useApi<WeatherPayload>(`/weather?${at(place)}`);
  const { reload } = weather;
  useEffect(() => { if (changed > 0) reload(); }, [changed, reload]);
  const saved = s.saved.some((p) => samePlace(p, place));
  return (
    <Loader from={weather}>{(d) => {
      const { current: c, forecast, aqi } = d;
      const offset = forecast?.utcOffsetSeconds ?? c?.utcOffsetSeconds;
      const hours = upcoming(d).slice(0, 24);
      const today = nowAt(offset).slice(0, 10);
      const day = forecast?.daily.find((x) => x.date === today);
      const alerts = d.alerts.filter(stillActive);
      const chance = hours.slice(0, 12).map((h) => h.precipitationProbability).filter((v): v is number => v !== undefined);
      const amounts = hours.slice(0, 12).map((h) => h.precipitationMm).filter((v): v is number => v !== undefined);
      return (
        <div className="space-y-4">
          <section aria-label={place.fullLabel} className="rounded-3xl border border-line bg-surface p-5 sm:p-7">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h1 className="truncate text-2xl font-semibold tracking-tight" data-testid="place">{place.name}</h1>
                <p className="truncate text-sm text-muted">{[place.district !== place.name && place.district !== place.state && place.district, place.state !== place.name && place.state, place.country].filter(Boolean).join(", ")}</p>
                <p className="text-sm text-muted">{f.day(today)} {f.time(nowAt(offset), offset)}{place.elevationM !== undefined && ` · ${f.num(place.elevationM)} m`}</p>
              </div>
              <div className="flex shrink-0">
                <IconButton label={t(saved ? "removeSaved" : "save")} aria-pressed={saved} onClick={() => toggleSaved(place)}><Star className={`size-5 ${saved ? "fill-[var(--series-4)] text-[var(--series-4)]" : ""}`} aria-hidden /></IconButton>
                <IconButton label={t("refresh")} onClick={weather.reload}><RefreshCw className={`size-5 ${weather.loading ? "animate-spin" : ""}`} aria-hidden /></IconButton>
              </div>
            </div>
            <div className="mt-4 flex flex-wrap items-center gap-x-6 gap-y-3">
              <div className="flex items-center gap-4"><WeatherIcon code={c?.weatherCode} night={c?.isDay === false} className="size-16" /><span className="text-7xl font-extralight tracking-tighter" data-testid="temperature">{f.temp(c?.temperatureC)}</span></div>
              <div><p className="text-lg font-medium">{c ? conditionText(c.weatherCode, s.lang) ?? c.weatherText ?? MISSING : t("unavailable")}</p>
                <p className="text-sm text-muted">{c?.feelsLikeC !== undefined && `${t("feelsLike")} ${f.temp(c.feelsLikeC)} · `}{t("high")} {f.temp(day?.tempMaxC)} · {t("low")} {f.temp(day?.tempMinC)}{day?.partialDay && ` (${t("restOfDay")})`}</p></div>
            </div>
            <div className="mt-4 flex flex-wrap items-center gap-2"><Status state={d.componentStatus.current} savedAt={weather.savedAt} /><span className="text-xs text-muted">{t("modelEstimate")}</span></div>
          </section>

          {alerts.map((a) => <WarningCard key={a.id} alert={a} />)}
          <WarningsState info={d.warningsInfo} count={alerts.length} />

          <div className="grid items-start gap-4 lg:grid-cols-2"><Briefing place={place} ask={ask} /><Recommendations d={d} hours={hours} /></div>
          <Card title={t("next24")} action={<Button kind="quiet" onClick={() => go("forecast")}>{t("openForecast")}</Button>}>
            {hours.length > 0 ? <HourStrip hours={hours} days={forecast!.daily} offset={offset} /> : <p className="text-sm text-muted">{t("noData")}</p>}
          </Card>
          <div className="grid gap-4 lg:grid-cols-2">
            <Card title={t("nextDays")}>{forecast?.daily.length ? <DayList days={forecast.daily.slice(0, 7)} today={today} /> : <p className="text-sm text-muted">{t("noData")}</p>}</Card>
            <div className="grid grid-cols-2 content-start gap-3">
              <Tile icon={Umbrella} label={t("rain12")} value={chance.length ? f.percent(Math.max(...chance)) : amounts.length ? f.rain(amounts.reduce((a, b) => a + b, 0)) : MISSING} note={t(chance.length ? "highestChance" : amounts.length ? "amountNoChance" : "noData")} />
              <Tile icon={Wind} label={t("wind")} value={f.wind(c?.windSpeedKmh)} note={[compass(c?.windDirectionDeg), c?.windGustKmh !== undefined && `${t("gusts")} ${f.wind(c.windGustKmh)}`].filter(Boolean).join(" · ")} />
              <Tile icon={Leaf} label={t("airQuality")} value={aqi?.usAqi !== undefined ? `${f.num(aqi.usAqi)}` : MISSING} note={aqi?.usAqi !== undefined ? `US AQI · ${t(aqiKey(aqi.usAqi))}` : t("noData")} />
              <Tile icon={Droplets} label={t("humidity")} value={f.percent(c?.humidityPercent)} note={`${t("dewPoint")} ${f.temp(c?.dewPointC)}`} />
              <Tile icon={Sun} label={t("uvIndex")} value={f.num(c?.uvIndex)} note={day?.uvIndexMax !== undefined && !day.partialDay ? `${t("high")} ${f.num(day.uvIndexMax)}` : undefined} />
              <Tile icon={Gauge} label={t("pressure")} value={c?.pressureHpa === undefined ? MISSING : `${f.num(c.pressureHpa)} hPa`} note={`${t("clouds")} ${f.percent(c?.cloudCoverPercent)}`} />
              <Tile icon={Eye} label={t("visibility")} value={f.distance(c?.visibilityKm)} />
              <Tile icon={Sunrise} label={t("sun")} value={day?.sunrise ? f.time(day.sunrise, offset) : MISSING} note={day?.sunset ? `${t("sunset")} ${f.time(day.sunset, offset)}` : undefined} />
            </div>
          </div>
          <div className="grid items-start gap-4 lg:grid-cols-2"><RiskCard place={place} go={go} /><MapCard place={place} dark={dark} go={go} /></div>
          <Card title={t("askAbout")}>
            <div className="flex flex-wrap gap-2">{(["q_rain", "q_outdoor", "q_weekend", "q_air"] as const).map((k) => <Button key={k} onClick={() => ask(t(k))}>{t(k)}</Button>)}</div>
          </Card>
          <Source list={d.sources}>{t("forecastNotMeasured")}</Source>
        </div>
      );
    }}</Loader>
  );
}

export const aqiKey = (v: number) => (v <= 50 ? "aqi_good" : v <= 100 ? "aqi_moderate" : v <= 150 ? "aqi_sensitive" : v <= 200 ? "aqi_unhealthy" : v <= 300 ? "aqi_very" : "aqi_hazardous") as "aqi_good";

/** Shown before a place is chosen: the world, not a guess about the visitor. */
export function WorldNow() {
  const { t, f, s } = useApp();
  const world = useApi<GlobalWeather>("/weather/global", 30);
  if (world.error && !world.data) return null;
  return (
    <Card title={t("worldNow")} action={<Status state={world.data?.dataStatus} savedAt={world.savedAt} />}>
      <Loader from={world}>{(d) => (
        <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
          {d.cities.map((c) => (
            <li key={c.name}><button type="button" onClick={() => choosePlace(toPlace({ ...c, fullLabel: `${c.name}, ${c.country}`, source: "list", isDemo: false }))} className="flex w-full items-center gap-3 rounded-xl p-2 text-left hover:bg-raised">
              <WeatherIcon code={c.weatherCode} night={c.isDay === false} /><span className="min-w-0 flex-1"><span className="block truncate text-sm">{c.name}</span><span className="block truncate text-xs text-muted">{conditionText(c.weatherCode, s.lang)}</span></span><span className="font-medium">{f.temp(c.temperatureC)}</span></button></li>
          ))}
        </ul>
      )}</Loader>
    </Card>
  );
}

/** Written only when the person asks, because the free model answers a limited number of questions a day. */
const briefings = new Map<string, Outcome>();
function Briefing({ place, ask }: { place: Place; ask: (q: string) => void }) {
  const { t, s } = useApp();
  const id = `${place.fullLabel}|${s.lang}|${new Date().toISOString().slice(0, 13)}`;
  const [state, setState] = useState<{ progress?: Progress; done?: Outcome; error?: string }>({ done: briefings.get(id) });
  const write = async () => {
    setState({ progress: { text: "", tools: [] } });
    try {
      const done = await askAssistant(t("q_briefing"), { place, show: (progress) => setState({ progress }) });
      briefings.set(id, done);
      setState({ done });
    } catch (e) { setState({ error: e instanceof Error ? e.message : String(e) }); }
  };
  return (
    <Card title={t("briefing")}>
      {state.done?.answer ? <AnswerText answer={state.done.answer} /> : state.progress ? <Writing progress={state.progress} /> : (
        <div className="space-y-3"><p className="text-sm text-muted">{state.error ?? t("briefingHint")}</p>
          <div className="flex flex-wrap gap-2"><Button kind="primary" onClick={() => void write()}><Sparkles className="size-4" aria-hidden />{t(state.error ? "tryAgain" : "writeBriefing")}</Button><Button onClick={() => ask(t("q_rain"))}>{t("q_rain")}</Button></div></div>
      )}
    </Card>
  );
}

/** Fixed rules on the forecast shown above. Each line gives the value it is based on. */
function Recommendations({ d, hours }: { d: WeatherPayload; hours: HourlyForecastPoint[] }) {
  const { t, f } = useApp();
  const list = advice(d, hours);
  const show = { chance: f.percent, uv: (v: number) => f.num(v), temp: f.temp, aqi: (v: number) => `US AQI ${f.num(v)}`, wind: f.wind, rain: f.rain };
  return (
    <Card title={t("recommendations")}>
      {hours.length === 0 ? <p className="text-sm text-muted">{t("noData")}</p> : <ul className="space-y-2.5 text-sm" data-testid="recommendations">
        {list.map((a) => <li key={a.key} className="flex justify-between gap-3"><span>{t(a.key)}</span><span className="shrink-0 text-muted">{show[a.kind](a.value)}</span></li>)}
        {list.length === 0 && <li>{t("rec_none")}</li>}
      </ul>}
      <p className="mt-3 text-xs text-muted">{t("recNote")}</p>
    </Card>
  );
}

function RiskCard({ place, go }: { place: Place; go: (v: string) => void }) {
  const { t } = useApp();
  const risk = useApi<Risk>(`/risk/analyze?${at(place)}`, 30);
  return (
    <Card title={t("riskTitle")} action={<Button kind="quiet" onClick={() => go("intelligence")}>{t("details")}</Button>}>
      <Loader from={risk}>{(r) => <div className="space-y-4"><RiskList risk={r} brief /><div className="border-t border-line pt-3"><ModelRisks list={r.models} brief /></div></div>}</Loader>
    </Card>
  );
}

/** The map is large, so it loads when it comes into view. */
function MapCard({ place, dark, go }: { place: Place; dark: boolean; go: (v: string) => void }) {
  const { t, f } = useApp();
  const box = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const seen = new IntersectionObserver(([e]) => { if (e.isIntersecting) { setNear(true); seen.disconnect(); } }, { rootMargin: "100px" });
    if (box.current) seen.observe(box.current);
    return () => seen.disconnect();
  }, []);
  const layers = useApi<MapLayersResponse>(near ? "/map/layers" : null, 10);
  const center = useMemo(() => ({ latitude: place.latitude, longitude: place.longitude, zoom: 5 }), [place]);
  const frame = layers.data?.radar.frames.at(-1);
  const tiles = useMemo(() => (frame ? { url: frame.tileUrlTemplate, size: 256, maxZoom: layers.data!.radar.maxZoom, opacity: 0.75 } : null), [frame?.tileUrlTemplate]);
  return (
    <Card title={t("radar")} action={<Button kind="quiet" onClick={() => go("radar")}>{t("openMap")}</Button>}>
      <div ref={box} className="h-64 overflow-hidden rounded-xl bg-raised">
        {failed ? <p className="p-4 text-sm text-muted">{t("mapFailed")}</p> : near && <Suspense fallback={<div className="size-full animate-pulse" />}><WorldMap dark={dark} center={center} selected={place} tiles={tiles} label={t("radar")} onFailed={() => setFailed(true)} /></Suspense>}
      </div>
      <p className="mt-2 text-xs text-muted">{frame ? <>{t("radarTime")}: {f.moment(frame.isoTime, place.timezone)}. {t("source")}: RainViewer</> : layers.loading || !near ? t("loading") : `${t("radar")}: ${t("unavailable")}`}</p>
    </Card>
  );
}
