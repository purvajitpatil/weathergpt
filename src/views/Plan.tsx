/** Trip weather, farm advice, outdoor activities and comparing places. */
import { lazy, Suspense, useState } from "react";
import { ArrowRight, X } from "lucide-react";
import { conditionText } from "../../shared/i18n/conditions";
import { ApiError, at, post } from "../lib/api";
import { nowAt } from "../lib/format";
import type { Place } from "../lib/store";
import type { Activity, Advice, Outdoor, PlaceComparison, Travel, TravelMode } from "../lib/types";
import { useApi } from "../lib/useApi";
import { PlaceSearch } from "../components/PlaceSearch";
import { Button, Card, Choice, Field, IconButton, inputClass, Loader, Notice, Source, Spinner, Status, useApp, WeatherIcon } from "../components/ui";

const WorldMap = lazy(() => import("../components/WorldMap"));
const spot = (p: Place) => ({ latitude: Number(p.latitude.toFixed(3)), longitude: Number(p.longitude.toFixed(3)), name: p.name });

function useSubmit<T>() {
  const [state, setState] = useState<{ data?: T; error?: string; busy: boolean }>({ busy: false });
  return { ...state, run: async (path: string, body: unknown) => {
    setState({ busy: true });
    try { setState({ busy: false, data: await post<T>(path, body) }); } catch (e) { setState({ busy: false, error: e instanceof ApiError ? e.message : String(e) }); }
  } };
}

export function Trip({ place, dark }: { place: Place | null; dark: boolean }) {
  const { t, f, s } = useApp();
  const [from, setFrom] = useState<Place | null>(place);
  const [to, setTo] = useState<Place | null>(null);
  const [mode, setMode] = useState<TravelMode>("driving");
  // The person picks a time on their own clock.
  const local = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
  const [when, setWhen] = useState(() => local(new Date(Date.now() + 3_600_000)));
  const trip = useSubmit<Travel>();
  const d = trip.data;
  const [middle, setMiddle] = useState({ latitude: 20, longitude: 0, zoom: 2 });
  const go = async () => {
    if (!from || !to) return;
    const span = Math.max(Math.abs(from.latitude - to.latitude), Math.abs(from.longitude - to.longitude), 0.2);
    setMiddle({ latitude: (from.latitude + to.latitude) / 2, longitude: (from.longitude + to.longitude) / 2, zoom: Math.max(1, Math.min(9, Math.log2(300 / span))) });
    await trip.run("/travel/analyze", { from: spot(from), to: spot(to), mode, departure: new Date(when).toISOString() });
  };
  return (
    <div className="space-y-4">
      <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">{t("trip")}</h1>
      <Card>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="space-y-1 text-sm"><span className="text-muted">{t("from")}</span><PlaceSearch value={from?.fullLabel} clearOnPick={false} onPick={setFrom} placeholder={t("from")} /></div>
          <div className="space-y-1 text-sm"><span className="text-muted">{t("to")}</span><PlaceSearch value={to?.fullLabel} clearOnPick={false} onPick={setTo} placeholder={t("to")} /></div>
          <Field label={t("departure")}><input type="datetime-local" className={inputClass} value={when} min={local(new Date())} max={local(new Date(Date.now() + 9 * 86_400_000))} onChange={(e) => setWhen(e.target.value)} /></Field>
          <div className="space-y-1 text-sm"><span className="text-muted">{t("travelMode")}</span><Choice label={t("travelMode")} value={mode} onChange={setMode} options={(["driving", "train", "flight"] as const).map((id) => ({ id, label: t(`mode_${id}`) }))} /></div>
        </div>
        <Button kind="primary" className="mt-4" disabled={!from || !to || !when || trip.busy} onClick={() => void go()}>{t(trip.busy ? "checkingData" : "checkTrip")}</Button>
      </Card>
      {trip.error && <Notice kind="warning">{trip.error}</Notice>}
      {d && <>
        <Notice kind={d.summary.level === "severe" ? "critical" : d.summary.level === "caution" ? "warning" : "info"}><strong className="font-medium">{t(`trip_${d.summary.level}`)}</strong><p className="mt-1">{d.summary.message}</p><p className="mt-1 text-xs text-muted">{t("tripNote")}</p></Notice>
        <Card title={`${f.distance(d.route.distanceKm)} · ${f.num(d.route.durationSeconds / 3600, 1)} ${t("hours")}`} action={<Status state={d.dataStatus} />}>
          <div className="mb-4 h-64 overflow-hidden rounded-xl"><Suspense fallback={<Spinner label={t("loading")} />}><WorldMap label={t("map")} dark={dark} center={middle} line={d.route.coordinates} places={[d.from, d.to] as Place[]} /></Suspense></div>
          <ol className="divide-y divide-line">{d.waypoints.map((w, i) => (
            <li key={i} className="grid grid-cols-[4.5rem_1.5rem_1fr_auto] items-start gap-3 py-3 text-sm">
              <span className="text-xs text-muted">{f.moment(w.eta).replace(/ [^ ]+$/, "")}<span className="block">{f.distance(w.distanceKm)}</span></span>
              <WeatherIcon code={w.weather?.weatherCode} className="size-5" />
              <span className="min-w-0"><span className="block font-medium">{w.place}</span>{w.weather ? <span className="text-xs text-muted">{conditionText(w.weather.weatherCode, s.lang)} · {t("wind")} {f.wind(w.weather.windSpeedKmh)} · {w.weather.precipitationProbability !== undefined ? f.percent(w.weather.precipitationProbability) : f.rain(w.weather.precipitationMm)}</span> : <span className="text-xs text-muted">{t("noForecastThere")}</span>}
                {w.hazards.map((h, k) => <span key={k} className="mt-1 flex items-start gap-1.5 text-xs"><span className="mt-1 size-2 shrink-0 rounded-full" style={{ background: h.level === "severe" ? "var(--critical)" : "var(--warning)" }} aria-hidden />{t(`hazard_${h.code}`)}: {h.detail}</span>)}</span>
              <span className="font-medium">{f.temp(w.weather?.temperatureC)}</span>
            </li>
          ))}</ol>
          <p className="mt-2 text-xs text-muted">{d.route.basis}</p>
          <Source list={[...new Set(d.waypoints.map((w) => w.source).filter((x): x is string => !!x))].map((label) => ({ label }))} />
        </Card>
      </>}
    </div>
  );
}

interface Crop { id: string; name: string; season: string; stages: { id: string; label: string }[] }
const SOILS = ["unknown", "sandy", "loam", "clay", "black", "red"] as const;
export function Farm({ place }: { place: Place }) {
  const { t } = useApp();
  const crops = useApi<Crop[]>("/agriculture/crops", 0);
  const [crop, setCrop] = useState("");
  const [stage, setStage] = useState("");
  const [soil, setSoil] = useState<(typeof SOILS)[number]>("unknown");
  const [water, setWater] = useState(false);
  const advice = useSubmit<Advice>();
  const a = advice.data?.advisory;
  return (
    <div className="space-y-4">
      <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">{t("farm")} · {place.name}</h1>
      <Card><Loader from={crops}>{(list) => { const chosen = list.find((c) => c.id === crop) ?? list[0]; return (
        <>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t("crop")}><select className={inputClass} value={chosen.id} onChange={(e) => { setCrop(e.target.value); setStage(""); }}>{list.map((c) => <option key={c.id} value={c.id}>{t(`crop_${c.id}` as "crop_rice")}</option>)}</select></Field>
            <Field label={t("cropStage")}><select className={inputClass} value={stage || chosen.stages[0]?.id} onChange={(e) => setStage(e.target.value)}>{chosen.stages.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}</select></Field>
            <Field label={t("soil")}><select className={inputClass} value={soil} onChange={(e) => setSoil(e.target.value as typeof soil)}>{SOILS.map((x) => <option key={x} value={x}>{t(`soil_${x}`)}</option>)}</select></Field>
            <label className="flex min-h-10 items-center gap-2 self-end text-sm"><input type="checkbox" className="size-5 accent-[var(--accent)]" checked={water} onChange={(e) => setWater(e.target.checked)} />{t("irrigation")}</label>
          </div>
          <Button kind="primary" className="mt-4" disabled={advice.busy} onClick={() => void advice.run("/agriculture/analyze", { crop: chosen.id, stage: stage || chosen.stages[0]?.id, soil: soil === "unknown" ? undefined : soil, location: spot(place), irrigationAvailable: water })}>{t(advice.busy ? "checkingData" : "getAdvice")}</Button>
        </>
      ); }}</Loader></Card>
      {advice.error && <Notice kind="warning">{advice.error}</Notice>}
      {a && <Card title={t("decisionSupport")} action={<Status state={advice.data!.dataStatus} />}>
        <p className="text-base font-medium">{a.actionReason}</p>
        {a.furtherAdvice && a.furtherAdvice.length > 0 && <ul className="mt-2 list-disc space-y-1 pl-5 text-sm">{a.furtherAdvice.map((x) => <li key={x}>{x}</li>)}</ul>}
        <h3 className="mt-4 text-sm font-semibold">{t("fieldWork")}</h3>
        <ul className="mt-1 divide-y divide-line text-sm">{a.fieldTasks?.map((x) => <li key={x.task} className="py-2"><span className="flex justify-between gap-3"><span className="font-medium">{t(`task_${x.task}`)}</span><span>{t(x.suitable === null ? "notKnown" : x.suitable ? "suitable" : "notSuitable")}</span></span><span className="text-xs text-muted">{x.reason}</span></li>)}</ul>
        {a.soilNote && <p className="mt-2 text-sm">{a.soilNote}</p>}
        {a.irrigationNote && !water && <p className="mt-2 text-xs text-muted">{a.irrigationNote}</p>}
        {!!a.missingInputs?.length && <p className="mt-2 text-xs text-muted">{t("missing")}: {a.missingInputs.join(", ").replaceAll("_", " ")}</p>}
        <p className="mt-3 text-xs text-muted">{t("farmNote")}</p>
        <Source list={advice.data!.sources} />
      </Card>}
    </div>
  );
}

const ACTIVITIES: Activity[] = ["running", "cycling", "cricket", "football", "hiking", "beach", "general"];
export function Activities({ place }: { place: Place }) {
  const { t, f } = useApp();
  const [activity, setActivity] = useState<Activity>("general");
  const result = useApi<Outdoor>(`/weather/outdoor?${at(place)}&activity=${activity}`);
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3"><h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">{t("outdoor")} · {place.name}</h1><Status state={result.data?.dataStatus} savedAt={result.savedAt} /></div>
      <Choice label={t("activity")} value={activity} onChange={setActivity} options={ACTIVITIES.map((id) => ({ id, label: t(`activity_${id}`) }))} />
      <Loader from={result}>{({ assessment: a, sources }) => (
        <Card>
          <p className="text-2xl font-semibold">{t(a.rating ? `rating_${a.rating}` : "notKnown")}</p>
          {a.limiters.length > 0 && <p className="mt-1 text-sm">{t("because")}: {a.limiters.join(", ")}</p>}
          {a.bestWindow && <p className="mt-3 text-sm">{t("bestTime")}: <strong>{f.time(a.bestWindow.start)} – {f.time(a.bestWindow.end)}</strong></p>}
          {a.missingInputs.length > 0 && <p className="mt-2 text-xs text-muted">{t("missing")}: {a.missingInputs.join(", ").replaceAll("_", " ")}</p>}
          <p className="mt-3 text-xs text-muted">{t("outdoorNote")}</p><Source list={sources} />
        </Card>
      )}</Loader>
    </div>
  );
}

export function Compare({ places, setPlaces }: { places: Place[]; setPlaces: (p: Place[]) => void }) {
  const { t, f, s } = useApp();
  const result = useSubmit<PlaceComparison>();
  const add = (p: Place) => { if (places.length < 5 && !places.some((x) => x.fullLabel === p.fullLabel)) setPlaces([...places, p]); };
  const d = result.data;
  const show = { temperature: f.temp, feelsLike: f.temp, high: f.temp, low: f.temp, humidity: f.percent, wind: (v: number | null) => f.wind(v), rainAmount: f.rain, usAqi: (v: number | null) => f.num(v) };
  const suggestions = [...s.saved, ...s.recent].filter((p) => !places.some((x) => x.fullLabel === p.fullLabel)).slice(0, 5);
  return (
    <div className="space-y-4">
      <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">{t("compare")}</h1>
      <Card>
        <PlaceSearch onPick={add} placeholder={t("addPlace")} />
        <ul className="mt-3 flex flex-wrap gap-2">{places.map((p) => <li key={p.fullLabel} className="flex items-center rounded-full bg-raised pl-4 text-sm">{p.name}<IconButton label={`${t("remove")}: ${p.name}`} onClick={() => setPlaces(places.filter((x) => x !== p))}><X className="size-4" aria-hidden /></IconButton></li>)}</ul>
        {suggestions.length > 0 && places.length < 5 && <div className="mt-2 flex flex-wrap gap-2">{suggestions.map((p) => <Button key={p.fullLabel} onClick={() => add(p)}>+ {p.name}</Button>)}</div>}
        <Button kind="primary" className="mt-4" disabled={places.length < 2 || result.busy} onClick={() => void result.run("/weather/compare-locations", { locations: places.map(spot) })}>{t(result.busy ? "checkingData" : "compare")}<ArrowRight className="size-4" aria-hidden /></Button>
        {places.length < 2 && <p className="mt-2 text-xs text-muted">{t("twoPlaces")}</p>}
      </Card>
      {result.error && <Notice kind="warning">{result.error}</Notice>}
      {d && <Card action={<Status state={d.dataStatus} />} title={t("sideBySide")}>
        <div className="overflow-x-auto"><table className="w-full text-left text-sm" data-testid="comparison">
          <thead><tr><td />{d.places.map((p) => <th key={p.location.fullLabel} scope="col" className="min-w-28 px-2 pb-3 align-bottom font-medium"><WeatherIcon code={p.current?.weatherCode} night={p.current?.isDay === false} /><span className="block">{p.location.name}</span><span className="block text-xs font-normal text-muted">{f.time(nowAt(p.current?.utcOffsetSeconds), p.current?.utcOffsetSeconds)}</span></th>)}</tr></thead>
          <tbody>{d.comparison.rows.filter((r) => r.values.some((v) => v !== null)).map((r) => <tr key={r.metric} className="border-t border-line"><th scope="row" className="py-2 pr-3 text-xs font-normal text-muted">{t(r.metric === "usAqi" ? "airQuality" : r.metric)}</th>{r.values.map((v, i) => <td key={i} className="px-2 py-2 tabular-nums">{show[r.metric](v)}</td>)}</tr>)}
            <tr className="border-t border-line"><th scope="row" className="py-2 pr-3 text-xs font-normal text-muted">{t("officialWarnings")}</th>{d.places.map((p) => <td key={p.location.fullLabel} className="px-2 py-2">{p.alerts.length || t(p.warningsInfo.status === "checked" && p.warningsInfo.coversLocation !== false ? "noneFound" : "unavailable")}</td>)}</tr></tbody>
        </table></div>
        <p className="mt-3 text-xs text-muted">{t("modelEstimate")}. {t("compareNote")}</p><Source list={[...new Map(d.sources.map((x) => [x.label, x])).values()]} />
      </Card>}
    </div>
  );
}
