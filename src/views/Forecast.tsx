import { useState } from "react";
import { at } from "../lib/api";
import { nowAt } from "../lib/format";
import type { Place } from "../lib/store";
import type { Flood, Marine, ModelComparison, Risk, WeatherPayload } from "../lib/types";
import { useApi } from "../lib/useApi";
import { TimeChart } from "../components/TimeChart";
import { Button, Card, Choice, Loader, Notice, Source, Status, useApp } from "../components/ui";
import { DayList, upcoming } from "./Overview";

export function Forecast({ place }: { place: Place }) {
  const { t, f } = useApp();
  const weather = useApi<WeatherPayload>(`/weather?${at(place)}`);
  const [span, setSpan] = useState<"24" | "48" | "168">("48");
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3"><h1 className="text-xl font-semibold">{t("forecast")} · {place.name}</h1><Status state={weather.data?.componentStatus.forecast} savedAt={weather.savedAt} /></div>
      <Loader from={weather}>{(d) => {
        const fc = d.forecast;
        const hours = upcoming(d).slice(0, Number(span));
        if (!fc || hours.length === 0) return <Notice>{t("noData")}</Notice>;
        const offset = fc.utcOffsetSeconds;
        const labels = hours.map((h) => `${f.day(h.time)} ${f.time(h.time, offset)}`);
        const every = Math.max(1, Math.round(hours.length / 6));
        const tick = (i: number) => (i % every === 0 && i < hours.length - every / 2 ? (span === "168" ? f.day(hours[i].time) : f.hour(hours[i].time, offset)) : null);
        const long = hours.some((h) => (h.stepHours ?? 1) > 1);
        const hasChance = hours.some((h) => h.precipitationProbability !== undefined);
        return (
          <>
            <Choice label={t("period")} value={span} onChange={setSpan} options={[{ id: "24", label: `24 ${t("hours")}` }, { id: "48", label: `48 ${t("hours")}` }, { id: "168", label: `7 ${t("days")}` }]} />
            <div className="grid gap-4 xl:grid-cols-2">
              <Card><TimeChart title={`${t("temperature")} (${f.tempUnit})`} labels={labels} tick={tick} format={(v) => (typeof v === "number" ? `${f.num(v)}°` : t("noData"))}
                series={[{ name: t("temperature"), values: hours.map((h) => f.toTemp(h.temperatureC)), color: "var(--series-1)" }, ...(hours.some((h) => h.feelsLikeC !== undefined) ? [{ name: t("feelsLike"), values: hours.map((h) => f.toTemp(h.feelsLikeC)), color: "var(--series-2)" }] : [])]} /></Card>
              {hasChance && <Card><TimeChart title={t("rainChance")} kind="bar" allZero={t("noRain")} labels={labels} tick={tick} format={f.percent} series={[{ name: t("rainChance"), values: hours.map((h) => h.precipitationProbability), color: "var(--series-1)" }]} /></Card>}
              <Card><TimeChart title={t(long ? "rainPerStep" : "rainAmount")} kind="bar" allZero={t("noRain")} least={2} labels={labels} tick={tick} format={f.rain} series={[{ name: t("rainAmount"), values: hours.map((h) => h.precipitationMm), color: "var(--series-1)" }]} /></Card>
              <Card><TimeChart title={`${t("wind")} (${f.windUnit})`} labels={labels} tick={tick} zero format={(v) => f.num(v)}
                series={[{ name: t("wind"), values: hours.map((h) => f.toWind(h.windSpeedKmh)), color: "var(--series-1)" }, ...(hours.some((h) => h.windGustKmh !== undefined) ? [{ name: t("gusts"), values: hours.map((h) => f.toWind(h.windGustKmh)), color: "var(--series-2)" }] : [])]} /></Card>
            </div>
            <Card title={t("nextDays")}><DayList days={fc.daily} today={nowAt(offset).slice(0, 10)} /></Card>
            <Source list={d.sources.filter((x) => x.label === fc.provenance.sourceLabel)}>{t("forecastNotMeasured")}</Source>
          </>
        );
      }}</Loader>
      <Models place={place} />
      <Risks place={place} />
      <Water place={place} />
    </div>
  );
}

/** Loaded on request: it asks four forecast services. */
function Models({ place }: { place: Place }) {
  const { t, f } = useApp();
  const [on, setOn] = useState(false);
  const models = useApi<ModelComparison>(on ? `/weather/compare?${at(place)}` : null, 30);
  return (
    <Card title={t("modelsTitle")} action={on ? <Status state={models.data?.dataStatus} savedAt={models.savedAt} /> : <Button onClick={() => setOn(true)}>{t("compareModels")}</Button>}>
      <p className="text-sm text-muted">{t("modelsHint")}</p>
      <Loader from={models}>{(d) => {
        const live = d.models.filter((m) => m.daily.length > 0);
        return (
          <div className="mt-4 space-y-4">
            <div className="overflow-x-auto"><table className="w-full min-w-[36rem] text-left text-sm">
              <thead className="text-xs text-muted"><tr>{[t("model"), t("resolution"), t("modelRun"), t("available")].map((h) => <th key={h} className="py-1 pr-3 font-medium">{h}</th>)}</tr></thead>
              <tbody>{d.models.map((m) => (
                <tr key={m.id} className="border-t border-line"><td className="py-2 pr-3"><span className="font-medium">{m.name}</span><span className="block text-xs text-muted">{m.organisation}</span></td>
                  <td className="py-2 pr-3">{m.resolutionKm ? `${m.resolutionKm} km` : t("notStated")}</td><td className="py-2 pr-3">{m.run.initializedAt ? f.moment(m.run.initializedAt, "UTC") : t("notStated")}</td>
                  <td className="py-2 pr-3">{m.dataStatus === "LIVE" ? m.run.availableAt ? f.moment(m.run.availableAt, "UTC") : t("live") : t("unavailable")}</td></tr>
              ))}</tbody></table></div>
            {live.length > 0 && <div className="overflow-x-auto"><table className="w-full min-w-[36rem] text-left text-sm tabular-nums">
              <thead className="text-xs text-muted"><tr><th className="py-1 pr-3 font-medium">{t("day")}</th>{live.map((m) => <th key={m.id} className="py-1 pr-3 font-medium">{m.name}</th>)}<th className="py-1 font-medium">{t("agreement")}</th></tr></thead>
              <tbody>{(d.agreement?.map((a) => a.date) ?? live[0].daily.map((x) => x.date)).map((date) => (
                <tr key={date} className="border-t border-line"><td className="py-2 pr-3">{f.day(date)} {f.date(date)}</td>
                  {live.map((m) => { const x = m.daily.find((y) => y.date === date); return <td key={m.id} className="py-2 pr-3">{f.temp(x?.tempMaxC)} / {f.temp(x?.tempMinC)}<span className="block text-xs text-muted">{f.rain(x?.precipitationSumMm)}</span></td>; })}
                  <td className="py-2">{(() => { const a = d.agreement?.find((x) => x.date === date); return a ? t(`agree_${a.agreement}`) : t("agree_unknown"); })()}</td></tr>
              ))}</tbody></table></div>}
            <p className="text-xs text-muted">{t("modelsNote")}</p>
          </div>
        );
      }}</Loader>
    </Card>
  );
}

const HAZARDS = [["heavyRainfall", "risk_rain"], ["windOperational", "risk_wind"], ["outdoorActivity", "risk_outdoor"], ["travelDisruption", "risk_travel"]] as const;
function Risks({ place }: { place: Place }) {
  const { t, f } = useApp();
  const [on, setOn] = useState(false);
  const risk = useApi<Risk>(on ? `/risk/analyze?${at(place)}` : null, 30);
  return (
    <Card title={t("riskTitle")} action={on ? <Status state={risk.data?.dataStatus} savedAt={risk.savedAt} /> : <Button onClick={() => setOn(true)}>{t("assess")}</Button>}>
      <p className="text-sm text-muted">{t("riskHint")}</p>
      <Loader from={risk}>{(d) => (
        <div className="mt-4 space-y-3">
          {HAZARDS.map(([k, label]) => { const h = d.hazards[k]; return (
            <div key={k} className="rounded-xl bg-raised p-3 text-sm"><div className="flex flex-wrap justify-between gap-2"><span className="font-medium">{t(label)}</span><span>{t(`level_${h.level}`)}</span></div>
              {h.drivers.length > 0 && <p className="mt-1 text-xs text-muted">{t("because")}: {h.drivers.join("; ").replaceAll("_", " ")}</p>}
              {h.missingInputs.length > 0 && <p className="text-xs text-muted">{t("missing")}: {h.missingInputs.join(", ").replaceAll("_", " ")}</p>}</div>
          ); })}
          {d.hazardModel && <div className="text-sm"><h3 className="font-medium">{t("mlTitle")}</h3><ul className="mt-1 space-y-1">{d.hazardModel.predictions.map((p) => <li key={p.hazard} className="flex justify-between gap-3"><span>{p.definition}</span><span className="shrink-0">{p.probability === null ? t("withheld") : f.percent(p.probability * 100)}</span></li>)}</ul><p className="mt-1 text-xs text-muted">{d.hazardModel.disclaimer}</p></div>}
          <p className="text-xs text-muted">{t("riskNote")}</p>
        </div>
      )}</Loader>
    </Card>
  );
}

function Water({ place }: { place: Place }) {
  const { t, f } = useApp();
  const [kind, setKind] = useState<"none" | "marine" | "flood">("none");
  const sea = useApi<Marine>(kind === "marine" ? `/weather/marine?${at(place)}` : null, 30);
  const river = useApi<Flood>(kind === "flood" ? `/weather/flood?${at(place)}` : null, 60);
  return (
    <Card title={t("water")}>
      <div className="flex flex-wrap gap-2"><Button aria-pressed={kind === "marine"} onClick={() => setKind("marine")}>{t("waves")}</Button><Button aria-pressed={kind === "flood"} onClick={() => setKind("flood")}>{t("river")}</Button></div>
      <div className="mt-3">
        {kind === "marine" && <Loader from={sea}>{(d) => !d.isAvailable || !d.hourlyForecast ? <p className="text-sm text-muted">{t("noSea")}</p> : (
          <div className="space-y-3"><p className="text-sm">{t("waveHeight")} <strong>{f.num(d.waveHeightM, 1)} m</strong> · {t("wavePeriod")} {f.num(d.wavePeriodSeconds, 1)} s</p>
            <TimeChart title={`${t("waveHeight")} (m)`} zero labels={d.hourlyForecast.map((h) => `${f.day(h.time)} ${f.time(h.time)}`)} tick={(i) => (i % 24 === 0 ? f.day(d.hourlyForecast![i].time) : null)} format={(v) => f.num(v, 1)} series={[{ name: t("waveHeight"), values: d.hourlyForecast.map((h) => h.waveHeightM), color: "var(--series-1)" }]} />
            <Source list={[{ label: d.provenance.sourceLabel, retrievedAt: d.provenance.retrievedAt }]}>{t("forecastNotMeasured")}</Source></div>)}</Loader>}
        {kind === "flood" && <Loader from={river}>{(d) => !d ? <p className="text-sm text-muted">{t("noData")}</p> : (
          <div className="space-y-3"><p className="text-sm">{t("riverLevel")}: <strong>{t(`level_${({ low: "LOW", moderate: "MODERATE", high: "HIGH", extreme: "VERY_HIGH", unknown: "UNKNOWN" } as const)[d.floodRisk.level]}`)}</strong></p>
            <TimeChart title={`${t("discharge")} (m³/s)`} zero labels={d.daily.map((x) => f.date(x.date))} tick={(i) => (i % 7 === 0 ? f.date(d.daily[i].date) : null)} format={(v) => f.num(v, 0)} series={[{ name: t("discharge"), values: d.daily.map((x) => x.riverDischarge), color: "var(--series-1)" }]} />
            <Source list={[{ label: d.provenance.sourceLabel, retrievedAt: d.provenance.retrievedAt }]}>{t("riverNote")}</Source></div>)}</Loader>}
      </div>
    </Card>
  );
}
