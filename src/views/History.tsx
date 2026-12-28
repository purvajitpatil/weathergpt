import { useState } from "react";
import { at } from "../lib/api";
import type { Place } from "../lib/store";
import type { History as HistoryData } from "../lib/types";
import { useApi } from "../lib/useApi";
import { TimeChart } from "../components/TimeChart";
import { Card, Choice, Loader, Source, Status, useApp } from "../components/ui";

export function History({ place }: { place: Place }) {
  const { t, f } = useApp();
  const [range, setRange] = useState<"yesterday" | "7d" | "30d" | "90d" | "1y">("30d");
  const past = useApi<HistoryData>(`/weather/history?${at(place)}&range=${range}`, 0);
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3"><h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">{t("history")} · {place.name}</h1><Status state={past.data && (past.savedAt || past.data.dataStatus !== "LIVE") ? past.data.dataStatus : undefined} savedAt={past.savedAt} /></div>
      <Choice label={t("period")} value={range} onChange={setRange} options={[{ id: "yesterday", label: `1 ${t("day")}` }, ...([["7d", 7], ["30d", 30], ["90d", 90], ["1y", 365]] as const).map(([id, n]) => ({ id, label: `${n} ${t("days")}` }))]} />
      <Loader from={past}>{(d) => {
        const labels = d.points.map((p) => f.date(p.date));
        const every = Math.max(1, Math.ceil(d.points.length / 7));
        const tick = (i: number) => (i % every === 0 && i < d.points.length - every / 2 ? labels[i] : null);
        return (
          <>
            <p className="text-sm text-muted">{d.startDate && f.date(d.startDate)} – {d.endDate && f.date(d.endDate)}. {t("historyDelay")}</p>
            <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">{([["avgHigh", f.temp(d.summary.avgTempMaxC)], ["avgLow", f.temp(d.summary.avgTempMinC)], ["totalRain", f.rain(d.summary.totalPrecipitationMm)], ["strongestWind", f.wind(d.summary.maxWindSpeedKmh)]] as const).map(([k, v]) => <div key={k} className="rounded-2xl border border-line bg-surface p-4"><dt className="text-xs text-muted">{t(k)}</dt><dd className="text-xl font-semibold">{v}</dd></div>)}</dl>
            <Card><TimeChart title={`${t("temperature")} (${f.tempUnit})`} labels={labels} tick={tick} format={(v) => `${f.num(v)}°`} series={[{ name: t("high"), values: d.points.map((p) => f.toTemp(p.tempMaxC)), color: "var(--series-2)" }, { name: t("low"), values: d.points.map((p) => f.toTemp(p.tempMinC)), color: "var(--series-1)" }]} /></Card>
            <Card><TimeChart title={t("rainAmount")} kind="bar" allZero={t("noRain")} least={2} labels={labels} tick={tick} format={f.rain} series={[{ name: t("rainAmount"), values: d.points.map((p) => p.precipitationMm), color: "var(--series-1)" }]} /></Card>
            <Source list={[{ label: d.provenance.sourceLabel, url: d.provenance.sourceUrl, retrievedAt: d.provenance.retrievedAt }]}>{t("reanalysisNote")}</Source>
          </>
        );
      }}</Loader>
    </div>
  );
}
