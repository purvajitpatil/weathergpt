/** Risks: the fixed rules and the trained models side by side, each with its reasons. */
import { useState } from "react";
import { at } from "../lib/api";
import type { Place } from "../lib/store";
import type { Flood, Marine, Risk } from "../lib/types";
import { useApi } from "../lib/useApi";
import { ModelRisks } from "../components/Models";
import { TimeChart } from "../components/TimeChart";
import { Button, Card, Loader, Source, Status, useApp } from "../components/ui";

const HAZARDS = [["heavyRainfall", "risk_rain"], ["windOperational", "risk_wind"], ["outdoorActivity", "risk_outdoor"], ["travelDisruption", "risk_travel"]] as const;
const LEVEL = { LOW: "var(--good)", MODERATE: "var(--warning)", HIGH: "var(--serious)", VERY_HIGH: "var(--critical)", UNKNOWN: "var(--muted)" } as const;

export function RiskList({ risk, brief }: { risk: Risk; brief?: boolean }) {
  const { t } = useApp();
  return (
    <ul className="space-y-2">{HAZARDS.map(([k, label]) => { const h = risk.hazards[k]; return (
      <li key={k} className={brief ? "text-sm" : "rounded-xl bg-raised p-3 text-sm"}>
        <div className="flex flex-wrap justify-between gap-2"><span className={brief ? "" : "font-medium"}>{t(label)}</span><span className="inline-flex items-center gap-1.5 font-medium"><span className="size-2 rounded-full" style={{ background: LEVEL[h.level] }} aria-hidden />{t(`level_${h.level}`)}</span></div>
        {!brief && h.drivers.length > 0 && <p className="mt-1 text-xs text-muted">{t("because")}: {h.drivers.join("; ").replaceAll("_", " ")}</p>}
        {!brief && h.missingInputs.length > 0 && <p className="text-xs text-muted">{t("missing")}: {h.missingInputs.join(", ").replaceAll("_", " ")}</p>}</li>
    ); })}</ul>
  );
}

export function Intelligence({ place }: { place: Place }) {
  const { t } = useApp();
  const risk = useApi<Risk>(`/risk/analyze?${at(place)}`, 30);
  const state = <Status state={risk.data?.dataStatus} savedAt={risk.savedAt} />;
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold tracking-tight">{t("intelligence")} · {place.name}</h1>
      <Loader from={risk}>{(d) => (
        <div className="grid items-start gap-4 lg:grid-cols-2">
          <Card title={t("riskTitle")} action={state}><p className="mb-3 text-sm text-muted">{t("riskHint")}</p><RiskList risk={d} /><p className="mt-3 text-xs text-muted">{t("riskNote")}</p></Card>
          <Card title={t("mlTitle")}><ModelRisks list={d.models} /></Card>
        </div>
      )}</Loader>
      <Water place={place} />
    </div>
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
