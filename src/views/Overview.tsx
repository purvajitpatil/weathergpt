import { ArrowUp, Droplets, Eye, Gauge, Leaf, RefreshCw, Sparkles, Star, Sun, Sunrise, Umbrella, Wind, type LucideIcon } from "lucide-react";
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { conditionText } from "../../shared/i18n/conditions";
import { at } from "../lib/api";
import { MISSING, nowAt } from "../lib/format";
import { useSkyBar } from "../lib/hooks";
import { colours, phaseOf, sceneOf, Sky, type Scene } from "../components/Sky";
import { samePlace, toggleSaved, type Place } from "../lib/store";
import type { DailyForecastPoint, GlobalWeather, HourlyForecastPoint, MapLayersResponse, Risk, WeatherPayload } from "../lib/types";
import { askAssistant, type Outcome, type Progress } from "../lib/ask";
import { advice } from "../lib/advice";
import { AnswerText, Writing } from "../components/Answer";
import { ModelRisks } from "../components/Models";
import { RiskList } from "./Intelligence";
import { useApi } from "../lib/useApi";
import { Button, Card, IconButton, Loader, Source, Status, useApp, Waiting, WeatherIcon } from "../components/ui";
import { stillActive, WarningCard, WarningsState } from "../components/Warnings";
import { choosePlace, toPlace } from "../lib/store";

const WorldMap = lazy(() => import("../components/WorldMap"));

export const isNight = (time: string, day?: DailyForecastPoint) => (day?.sunrise && day.sunset ? time < day.sunrise || time >= day.sunset : Number(time.slice(11, 13)) < 6 || Number(time.slice(11, 13)) >= 19);
/** Wall time in a time zone, for the moment before the server has answered. */
const localNow = (zone?: string) => { try { return new Date().toLocaleString("sv-SE", { timeZone: zone }).replace(" ", "T"); } catch { return new Date().toLocaleString("sv-SE").replace(" ", "T"); } };
/** Hours from now on, in the place's own time. */
export const upcoming = (d: WeatherPayload) => (d.forecast?.hourly ?? []).filter((h) => h.time.slice(0, 13) >= nowAt(d.forecast?.utcOffsetSeconds).slice(0, 13));

/** The coming hours, with the temperature drawn as one line through all of them. */
export function HourStrip({ hours, days, offset }: { hours: HourlyForecastPoint[]; days: DailyForecastPoint[]; offset?: number }) {
  const { f, t, s } = useApp();
  const temps = hours.map((h) => h.temperatureC).filter((v): v is number => v !== undefined && v !== null);
  const [lo, hi] = [Math.min(...temps), Math.max(...temps)];
  const [W, H] = [64, 34];
  const y = (v: number) => (hi - lo < 0.5 ? H / 2 : 5 + (1 - (v - lo) / (hi - lo)) * (H - 10));
  const points = hours.flatMap((h, i) => (typeof h.temperatureC === "number" ? [[i * W + W / 2, y(h.temperatureC)]] : []));
  const line = points.map(([x, v], i) => (i === 0 ? `M${x} ${v}` : `S${x - W / 2} ${v} ${x} ${v}`)).join("");
  return (
    <div className="no-scrollbar relative overflow-x-auto overscroll-x-contain" tabIndex={0} role="group" aria-label={t("hourly")}>
      <div className="relative w-max min-w-full">
        <ul className="flex">
          {hours.map((h, i) => (
            <li key={h.time} className="flex w-16 shrink-0 flex-col items-center text-sm">
              <span className={`whitespace-nowrap text-xs ${i === 0 ? "font-semibold" : "text-muted"}`}>{i === 0 ? t("now") : f.hour(h.time, offset)}</span>
              <WeatherIcon className="mt-1.5 size-7" code={h.weatherCode} night={isNight(h.time, days.find((d) => d.date === h.time.slice(0, 10)))} /><span className="sr-only">{conditionText(h.weatherCode, s.lang)}</span>
              <span className="mt-1 text-base font-semibold tabular-nums">{f.temp(h.temperatureC)}</span>
              <span style={{ height: H }} aria-hidden />
              <span className="whitespace-nowrap text-xs font-medium tabular-nums text-[var(--series-1)]">{h.precipitationProbability !== undefined ? f.percent(h.precipitationProbability) : h.precipitationMm ? f.rain(h.precipitationMm) : "\u00a0"}</span>
            </li>
          ))}
        </ul>
        <svg aria-hidden width={hours.length * W} height={H} className="pointer-events-none absolute bottom-4 left-0 overflow-visible"><path d={line} fill="none" stroke="var(--sun)" strokeWidth="2.5" strokeLinecap="round" />{points[0] && <circle cx={points[0][0]} cy={points[0][1]} r="4.5" fill="var(--sun)" />}</svg>
      </div>
    </div>
  );
}

/** One fixed scale from cold to hot, so a colour means the same temperature everywhere. */
const SCALE = [[-10, "#6c7fe0"], [0, "#4aa0ea"], [12, "#3fbdb4"], [20, "#e9c03c"], [30, "#f2872f"], [40, "#d63a2c"]] as const;
const heat = (c: number) => { const i = SCALE.findIndex(([v]) => c <= v); if (i <= 0) return SCALE[i === 0 ? 0 : SCALE.length - 1][1]; const [[a, from], [b, to]] = [SCALE[i - 1], SCALE[i]]; return `color-mix(in srgb, ${to} ${Math.round(((c - a) / (b - a)) * 100)}%, ${from})`; };

export function DayList({ days, today }: { days: DailyForecastPoint[]; today: string }) {
  const { f, t, s } = useApp();
  const all = days.flatMap((d) => [d.tempMaxC, d.tempMinC]).filter((v): v is number => v !== undefined);
  const [lo, hi] = [Math.min(...all), Math.max(...all)];
  const pos = (v: number) => ((v - lo) / Math.max(1, hi - lo)) * 100;
  return (
    <ul className="flex flex-1 flex-col justify-between">
      {days.map((d) => (
        <li key={d.date} className="relative grid grid-cols-[3.5rem_1.75rem_3.5rem_1fr] items-center gap-2 py-2.5 text-[15px] sm:grid-cols-[4.5rem_1.75rem_5rem_1fr] sm:gap-3">
          <span className="font-medium">{d.date === today ? t("today") : f.day(d.date)}{d.partialDay && <span className="block text-[11px] font-normal text-muted">{t("restOfDay")}</span>}</span>
          <WeatherIcon code={d.weatherCode} className="size-7" /><span className="sr-only">{conditionText(d.weatherCode, s.lang)}</span>
          <span className="text-xs text-muted">{d.precipitationProbabilityMax !== undefined ? f.percent(d.precipitationProbabilityMax) : f.rain(d.precipitationSumMm)}</span>
          <span className="flex items-center gap-2 tabular-nums">
            <span className="w-9 text-right text-muted">{f.temp(d.tempMinC)}</span>
            <span className="relative h-2 flex-1 rounded-full bg-raised" aria-hidden>
              {d.tempMinC !== undefined && d.tempMaxC !== undefined && <span className="absolute inset-y-0 min-w-1.5 rounded-full" style={{ left: `${pos(d.tempMinC)}%`, right: `${100 - pos(d.tempMaxC)}%`, background: `linear-gradient(to right, ${heat(d.tempMinC)}, ${heat(d.tempMaxC)})` }} />}
            </span>
            <span className="w-9">{f.temp(d.tempMaxC)}</span>
          </span>
        </li>
      ))}
    </ul>
  );
}

const Tile = ({ icon: Icon, label, value, note, picture, wide }: { icon: LucideIcon; label: string; value: ReactNode; note?: ReactNode; picture?: ReactNode; wide?: boolean }) => (
  <div className={`flex min-w-0 flex-col rounded-3xl bg-surface p-4 sm:p-5 ${wide ? "col-span-2" : "min-h-40"}`}>
    <div className="flex items-start gap-1.5 text-sm font-medium text-muted"><Icon className="mt-0.5 size-4 shrink-0" aria-hidden /><span className="min-w-0 break-words leading-tight">{label}</span></div>
    <div className={`mt-2 flex flex-1 gap-3 ${wide ? "items-center justify-between" : "flex-col justify-between"}`}>
      <div className="min-w-0"><div className="text-[1.65rem] font-semibold leading-tight tracking-tight">{value}</div>{note && <div className="mt-0.5 text-xs text-muted">{note}</div>}</div>
      {picture}
    </div>
  </div>
);
/** The small pictures repeat the number next to them, so a screen reader skips them. */
const Meter = ({ value, max, colours }: { value?: number; max: number; colours: string }) => (
  <div className="relative h-2 rounded-full" style={{ background: colours, opacity: value === undefined ? 0.3 : 1 }} aria-hidden>
    {value !== undefined && <span className="absolute top-1/2 size-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-[3px] border-surface bg-ink" style={{ left: `${Math.min(97, Math.max(3, (value / max) * 100))}%` }} />}
  </div>
);
const Bars = ({ values, max }: { values: number[]; max: number }) => (
  <div className="flex h-16 w-1/2 items-end gap-1" aria-hidden>{values.map((v, i) => <span key={i} className="flex-1 rounded-full bg-[var(--series-1)]" style={{ height: `${Math.max(6, Math.min(100, (v / max) * 100))}%`, opacity: 0.35 + 0.65 * Math.min(1, v / max) }} />)}</div>
);
/** The arrow points where the wind goes to. */
const Dial = ({ from }: { from?: number }) => (
  <svg viewBox="0 0 100 100" className="size-24 shrink-0" aria-hidden>
    <circle cx="50" cy="50" r="46" fill="none" stroke="var(--raised)" strokeWidth="6" />
    {Array.from({ length: 24 }, (_, i) => <path key={i} d="M50 1.5v5" stroke="var(--muted)" strokeWidth={i % 6 ? 1 : 2.5} transform={`rotate(${i * 15} 50 50)`} />)}
    <text x="50" y="21" textAnchor="middle" fontSize="11" fontWeight="600" fill="var(--muted)">N</text>
    {from !== undefined && <g transform={`rotate(${from + 180} 50 50)`}><path d="M50 26v50" stroke="var(--accent)" strokeWidth="5" strokeLinecap="round" /><path d="m50 18 11 18H39z" fill="var(--accent)" /></g>}
  </svg>
);
/** Where the sun is between rising and setting. */
const minutes = (iso: string) => Number(iso.slice(11, 13)) * 60 + Number(iso.slice(14, 16));
const SunArc = ({ rise, set, now }: { rise: string; set: string; now: string }) => {
  const p = (minutes(now) - minutes(rise)) / Math.max(1, minutes(set) - minutes(rise));
  const up = p >= 0 && p <= 1;
  const a = Math.PI * (1 - p);
  return (
    <svg viewBox="0 0 160 72" className="w-1/2 max-w-44 shrink-0" aria-hidden>
      <path d="M12 60a68 52 0 0 1 136 0" fill="none" stroke="var(--raised)" strokeWidth="5" strokeLinecap="round" />
      {up && <path d="M12 60a68 52 0 0 1 136 0" pathLength={1} strokeDasharray={`${p} 1`} fill="none" stroke="var(--sun)" strokeWidth="5" strokeLinecap="round" />}
      <path d="M2 60h156" stroke="var(--axis)" strokeWidth="1.5" />
      {up && <circle cx={80 + 68 * Math.cos(a)} cy={60 - 52 * Math.sin(a)} r="9" fill="var(--sun)" stroke="var(--surface)" strokeWidth="3" />}
    </svg>
  );
};
const COMPASS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
export const compass = (deg?: number) => (deg === undefined ? "" : COMPASS[Math.round(deg / 45) % 8]);

const AQI_COLOURS = "linear-gradient(to right, #35b24a 0 16.6%, #f0c419 0 33.3%, #f08a24 0 50%, #dd3b34 0 66.6%, #8f3f97 0 83.3%, #7e0023 0)";
/** The six bands are drawn equally wide, so the mark is placed inside its own band. */
const aqiPosition = (v: number) => { const ends = [0, 50, 100, 150, 200, 300, 500]; const i = Math.max(1, ends.findIndex((e) => v <= e)); return v > 500 ? 6 : i - 1 + (v - ends[i - 1]) / (ends[i] - ends[i - 1]); };
const UV_COLOURS = "linear-gradient(to right, #35b24a, #f0c419 35%, #f08a24 58%, #dd3b34 78%, #8f3f97)";

/** The first thing on the page: the place under its own sky, on the ground the coming hours. */
function Hero({ place, scene, wind, tools, children, ground }: { place: Place; scene: Scene; wind?: number; tools?: ReactNode; children: ReactNode; ground?: ReactNode }) {
  const { f } = useApp();
  useSkyBar(colours(scene)[0]);
  return (
    <section aria-label={place.fullLabel} className="-mx-4 sm:-mx-6 lg:mx-0">
      <div className="overflow-hidden rounded-b-[2rem] lg:rounded-[2rem]">
      <Sky scene={scene} wind={wind} className="min-h-[32rem] lg:min-h-[29rem]">
        <div className="px-5 pb-32 pt-4 sm:px-8 lg:px-10 lg:pt-8">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <h1 className="break-words text-3xl font-semibold leading-tight tracking-tight sm:text-4xl" data-testid="place">{place.name}</h1>
              <p className="text-sm text-muted">{[place.district !== place.name && place.district !== place.state && place.district, place.state !== place.name && place.state, place.country].filter(Boolean).join(", ")}{place.elevationM !== undefined && ` · ${f.num(place.elevationM)} m`}</p>
            </div>
            <div className="flex shrink-0 gap-1">{tools}</div>
          </div>
          {children}
        </div>
      </Sky>
      {ground && <div className="on-sky px-1 pb-5 sm:px-4 lg:px-6" style={{ background: colours(scene)[5] }}>{ground}</div>}
      </div>
    </section>
  );
}

export function Overview({ place, dark, changed, ask, go }: { place: Place; dark: boolean; changed: number; ask: (q: string) => void; go: (view: string) => void }) {
  const { t, f, s } = useApp();
  const weather = useApi<WeatherPayload>(`/weather?${at(place)}`);
  const { reload } = weather;
  useEffect(() => { if (changed > 0) reload(); }, [changed, reload]);
  const saved = s.saved.some((p) => samePlace(p, place));
  // While the answer is on its way the sky shows only the time of day.
  if (weather.data === undefined && weather.loading) return <Hero place={place} scene={sceneOf(null, phaseOf(localNow(place.timezone)))}><div className="mt-6"><Waiting /></div></Hero>;
  return (
    <Loader from={weather}>{(d) => {
      const { current: c, forecast, aqi } = d;
      const offset = forecast?.utcOffsetSeconds ?? c?.utcOffsetSeconds;
      const hours = upcoming(d).slice(0, 24);
      const now = nowAt(offset);
      const today = now.slice(0, 10);
      const day = forecast?.daily.find((x) => x.date === today);
      const alerts = d.alerts.filter(stillActive);
      const chance = hours.slice(0, 12).map((h) => h.precipitationProbability).filter((v): v is number => v !== undefined);
      const amounts = hours.slice(0, 12).map((h) => h.precipitationMm).filter((v): v is number => v !== undefined);
      return (
        <div className="space-y-4">
          <Hero place={place} scene={sceneOf(c?.weatherCode, phaseOf(now, day?.sunrise, day?.sunset, c?.isDay))} wind={c?.windSpeedKmh}
            tools={<>
              <IconButton label={t(saved ? "removeSaved" : "save")} aria-pressed={saved} onClick={() => toggleSaved(place)}><Star className={`size-5 ${saved ? "fill-[var(--sun)] text-[var(--sun)]" : ""}`} aria-hidden /></IconButton>
              <IconButton label={t("refresh")} onClick={weather.reload}><RefreshCw className={`size-5 ${weather.loading ? "animate-spin" : ""}`} aria-hidden /></IconButton>
            </>}
            ground={<>{hours.length > 0 ? <HourStrip hours={hours} days={forecast!.daily} offset={offset} /> : <p className="px-4 text-sm text-muted">{t("noData")}</p>}
              <div className="mt-4 flex flex-wrap items-center gap-2 px-4"><Status state={d.componentStatus.current} savedAt={weather.savedAt} /><span className="text-xs text-muted">{t("modelEstimate")}</span></div></>}>
            <p className="mt-5 text-[7.5rem] font-semibold leading-[0.85] tracking-[-0.06em] sm:text-[9rem]" data-testid="temperature">{f.temp(c?.temperatureC)}</p>
            <p className="mt-4 text-2xl font-semibold leading-tight">{c ? conditionText(c.weatherCode, s.lang) ?? c.weatherText ?? MISSING : t("unavailable")}</p>
            <p className="mt-1 text-[15px] font-medium">{t("high")} {f.temp(day?.tempMaxC)} · {t("low")} {f.temp(day?.tempMinC)}{day?.partialDay && ` (${t("restOfDay")})`}</p>
            <p className="text-[15px] font-medium">{c?.feelsLikeC !== undefined && `${t("feelsLike")} ${f.temp(c.feelsLikeC)} · `}{f.day(today)} {f.time(now, offset)}</p>
          </Hero>

          {alerts.map((a) => <WarningCard key={a.id} alert={a} />)}
          <WarningsState info={d.warningsInfo} count={alerts.length} />

          <div className="grid items-stretch gap-4 lg:grid-cols-[3fr_2fr]"><Briefing place={place} ask={ask} /><Recommendations d={d} hours={hours} /></div>
          <div className="grid gap-4 lg:grid-cols-2">
            <Card className="flex flex-col" title={t("nextDays")} action={<Button kind="quiet" onClick={() => go("forecast")}>{t("openForecast")}</Button>}>{forecast?.daily.length ? <DayList days={forecast.daily.slice(0, 7)} today={today} /> : <p className="text-sm text-muted">{t("noData")}</p>}</Card>
            <div className="grid grid-cols-2 gap-3 sm:gap-4">
              <Tile wide icon={Umbrella} label={t("rain12")} value={chance.length ? f.percent(Math.max(...chance)) : amounts.length ? f.rain(amounts.reduce((a, b) => a + b, 0)) : MISSING} note={t(chance.length ? "highestChance" : amounts.length ? "amountNoChance" : "noData")}
                picture={chance.length ? <Bars values={chance} max={100} /> : amounts.length ? <Bars values={amounts} max={Math.max(2, ...amounts)} /> : undefined} />
              <Tile icon={Leaf} label={t("airQuality")} value={aqi?.usAqi !== undefined ? `${f.num(aqi.usAqi)}` : MISSING} note={aqi?.usAqi !== undefined ? `US AQI · ${t(aqiKey(aqi.usAqi))}` : t("noData")} picture={<Meter value={aqi?.usAqi === undefined ? undefined : aqiPosition(aqi.usAqi)} max={6} colours={AQI_COLOURS} />} />
              <Tile icon={Sun} label={t("uvIndex")} value={f.num(c?.uvIndex)} note={day?.uvIndexMax !== undefined && !day.partialDay ? `${t("high")} ${f.num(day.uvIndexMax)}` : undefined} picture={<Meter value={c?.uvIndex ?? undefined} max={12} colours={UV_COLOURS} />} />
              <Tile wide icon={Wind} label={t("wind")} value={f.wind(c?.windSpeedKmh)} note={[compass(c?.windDirectionDeg), c?.windGustKmh !== undefined && `${t("gusts")} ${f.wind(c.windGustKmh)}`].filter(Boolean).join(" · ")} picture={<Dial from={c?.windDirectionDeg} />} />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-5">
            <Tile wide icon={Sunrise} label={t("sun")} value={day?.sunrise ? f.time(day.sunrise, offset) : MISSING} note={day?.sunset ? `${t("sunset")} ${f.time(day.sunset, offset)}` : undefined} picture={day?.sunrise && day.sunset ? <SunArc rise={day.sunrise} set={day.sunset} now={now} /> : undefined} />
            <Tile icon={Droplets} label={t("humidity")} value={f.percent(c?.humidityPercent)} note={`${t("dewPoint")} ${f.temp(c?.dewPointC)}`} picture={<div className="h-2 overflow-hidden rounded-full bg-raised" aria-hidden><span className="block h-full rounded-full bg-[var(--series-1)]" style={{ width: `${c?.humidityPercent ?? 0}%` }} /></div>} />
            <Tile icon={Eye} label={t("visibility")} value={f.distance(c?.visibilityKm)} picture={<Meter value={c?.visibilityKm ?? undefined} max={24} colours="linear-gradient(to right, var(--axis), var(--series-1))" />} />
            <div className="col-span-2 grid lg:col-span-1"><Tile icon={Gauge} label={t("pressure")} value={c?.pressureHpa === undefined ? MISSING : `${f.num(c.pressureHpa)} hPa`} note={`${t("clouds")} ${f.percent(c?.cloudCoverPercent)}`} picture={<Meter value={c?.pressureHpa === undefined || c.pressureHpa === null ? undefined : c.pressureHpa - 960} max={90} colours="linear-gradient(to right, var(--axis), var(--series-1))" />} /></div>
          </div>
          <div className="grid gap-4 lg:grid-cols-2"><RiskCard place={place} go={go} /><MapCard place={place} dark={dark} go={go} /></div>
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
    <section className="space-y-3 pt-4">
      <div className="flex items-center justify-between gap-3"><h2 className="text-2xl font-semibold tracking-tight">{t("worldNow")}</h2><Status state={world.data?.dataStatus} savedAt={world.savedAt} /></div>
      <Loader from={world}>{(d) => (
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {d.cities.map((c) => (
            <li key={c.name} className="min-w-0"><button type="button" onClick={() => choosePlace(toPlace({ ...c, fullLabel: `${c.name}, ${c.country}`, source: "list", isDemo: false }))} className="block w-full text-left">
              <Sky still scene={sceneOf(c.weatherCode, c.isDay === false ? "night" : "day")} className="flex h-44 flex-col rounded-3xl p-4">
                <span className="block truncate font-semibold">{c.name}</span><span className="block truncate text-xs text-muted">{conditionText(c.weatherCode, s.lang)}</span>
                <span className="mt-auto text-4xl font-semibold tracking-tighter">{f.temp(c.temperatureC)}</span>
              </Sky></button></li>
          ))}
        </ul>
      )}</Loader>
    </section>
  );
}

/** Written only when the person asks, because the free model answers a limited number of questions a day. */
const briefings = new Map<string, Outcome>();
function Briefing({ place, ask }: { place: Place; ask: (q: string) => void }) {
  const { t, s } = useApp();
  const id = `${place.fullLabel}|${s.lang}|${new Date().toISOString().slice(0, 13)}`;
  const [state, setState] = useState<{ progress?: Progress; done?: Outcome; error?: string }>({ done: briefings.get(id) });
  const [question, setQuestion] = useState("");
  const write = async () => {
    setState({ progress: { text: "", tools: [] } });
    try {
      const done = await askAssistant(t("q_briefing"), { place, show: (progress) => setState({ progress }) });
      briefings.set(id, done);
      setState({ done });
    } catch (e) { setState({ error: e instanceof Error ? e.message : String(e) }); }
  };
  return (
    <section className="flex flex-col rounded-3xl bg-[#1a4fd6] p-5 text-white sm:p-6">
      <h2 className="flex items-center gap-2 text-lg font-semibold tracking-tight"><Sparkles className="size-5 text-[#ffd23f]" aria-hidden />{t("briefing")}</h2>
      {state.done?.answer || state.progress ? <div className="mt-3 rounded-2xl bg-surface p-4 text-ink">{state.done?.answer ? <AnswerText answer={state.done.answer} /> : <Writing progress={state.progress} />}</div> : (
        <div className="mt-2 space-y-4"><p className="max-w-md text-[15px]">{state.error ?? t("briefingHint")}</p>
          <button type="button" onClick={() => void write()} className="min-h-12 rounded-full bg-[#ffd23f] px-6 text-[15px] font-semibold text-[#14191d]">{t(state.error ? "tryAgain" : "writeBriefing")}</button></div>
      )}
      <div className="mt-auto pt-6">
        <form onSubmit={(e) => { e.preventDefault(); if (question.trim()) ask(question.trim()); }} className="on-page flex items-center gap-1 rounded-full bg-surface p-1.5 focus-within:ring-4 focus-within:ring-[#ffd23f]">
          <input aria-label={t("askAbout")} placeholder={t("askPlaceholder")} maxLength={1000} value={question} onChange={(e) => setQuestion(e.target.value)} enterKeyHint="send" className="min-w-0 flex-1 bg-transparent px-4 py-2 text-base outline-none placeholder:text-muted" />
          <button type="submit" aria-label={t("send")} disabled={!question.trim()} className="grid size-11 shrink-0 place-items-center rounded-full bg-[#14191d] text-white disabled:opacity-40"><ArrowUp className="size-5" aria-hidden /></button>
        </form>
        <div className="mt-3 flex flex-wrap gap-2">{(["q_rain", "q_outdoor", "q_weekend", "q_air"] as const).map((k) => <button key={k} type="button" onClick={() => ask(t(k))} className="min-h-11 rounded-full bg-[#0f3aa8] px-4 text-left text-sm font-medium">{t(k)}</button>)}</div></div>
    </section>
  );
}

/** Fixed rules on the forecast shown above. Each line gives the value it is based on. */
function Recommendations({ d, hours }: { d: WeatherPayload; hours: HourlyForecastPoint[] }) {
  const { t, f } = useApp();
  const list = advice(d, hours);
  const show = { chance: f.percent, uv: (v: number) => `UV ${f.num(v)}`, temp: f.temp, aqi: (v: number) => `US AQI ${f.num(v)}`, wind: f.wind, rain: f.rain };
  return (
    <Card className="flex flex-col" title={t("recommendations")}>
      {hours.length === 0 ? <p className="text-sm text-muted">{t("noData")}</p> : <ul className="space-y-2.5 text-sm" data-testid="recommendations">
        {list.map((a) => <li key={a.key} className="flex items-center justify-between gap-3 rounded-2xl bg-raised px-4 py-3 text-[15px] font-medium"><span>{t(a.key)}</span><span className="shrink-0 font-semibold tabular-nums">{show[a.kind](a.value)}</span></li>)}
        {list.length === 0 && <li>{t("rec_none")}</li>}
      </ul>}
      <p className="mt-auto pt-4 text-xs text-muted">{t("recNote")}</p>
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
