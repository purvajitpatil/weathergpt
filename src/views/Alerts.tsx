import { useEffect, useState } from "react";
import { ExternalLink } from "lucide-react";
import { at } from "../lib/api";
import type { Place } from "../lib/store";
import type { AlertList, Hazards } from "../lib/types";
import { useApi } from "../lib/useApi";
import { Card, Choice, Loader, Notice, Source, Status, useApp } from "../components/ui";
import { severityColour, stillActive, WarningCard, WarningsState } from "../components/Warnings";

export function Alerts({ place, changed }: { place: Place | null; changed: number }) {
  const { t, f } = useApp();
  const [scope, setScope] = useState<"here" | "all">(place ? "here" : "all");
  const here = scope === "here" && place;
  const list = useApi<AlertList>(here ? `/alerts?${at(place)}` : "/alerts", 5);
  const events = useApi<Hazards>(here ? `/hazards?${at(place)}&radiusKm=1000` : "/hazards", 15);
  const { reload } = list;
  useEffect(() => { if (changed > 0) reload(); }, [changed, reload]);
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3"><h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">{t("alerts")}</h1>
        {place && <Choice label={t("area")} value={scope} onChange={setScope} options={[{ id: "here", label: place.name }, { id: "all", label: t("allSources") }]} />}</div>
      <Card title={t("officialWarnings")} action={list.savedAt && <Status state="STALE" savedAt={list.savedAt} />}>
        <Loader from={list}>{(d) => { const active = d.alerts.filter(stillActive); return (
          <div className="space-y-3">
            <WarningsState info={d.warningsInfo} count={active.length} />
            {active.map((a) => <WarningCard key={a.id} alert={a} open={active.length === 1} />)}
            <p className="text-xs text-muted">{t("warningSources")}: {d.sources.map((s) => s.label).join(", ") || t("none")}. {t("warningCoverage")}</p>
          </div>
        ); }}</Loader>
      </Card>
      <Card title={t("disasterEvents")} action={<Status state={events.data?.dataStatus} savedAt={events.savedAt} />}>
        <p className="mb-3 text-sm text-muted">{t("eventsNote")}</p>
        <Loader from={events}>{(d) => d.events.length === 0 ? <Notice>{t("noEvents", { distance: f.distance(d.radiusKm) })}</Notice> : (
          <>
            <ul className="divide-y divide-line">{d.events.slice(0, 40).map((e) => (
              <li key={e.id} className="flex items-start gap-3 py-3 text-sm">
                <span className="mt-1.5 size-2.5 shrink-0 rounded-full" style={{ background: e.impactLevel === "unknown" ? "var(--muted)" : severityColour[e.impactLevel] }} aria-hidden />
                <span className="min-w-0 flex-1"><span className="block font-medium">{e.title}</span><span className="block text-xs text-muted">{[t("impact", { level: t(`impact_${e.impactLevel}`) }), e.severityText, e.distanceKm !== undefined && f.distance(e.distanceKm), e.updatedAt && f.ago(e.updatedAt)].filter(Boolean).join(" · ")}</span></span>
                {e.url && /^https:/.test(e.url) && <a href={e.url} target="_blank" rel="noreferrer" aria-label={`${t("openOriginal")}: ${e.title}`} className="grid size-10 place-items-center rounded-full text-accent hover:bg-raised"><ExternalLink className="size-4" aria-hidden /></a>}
              </li>
            ))}</ul>
            <Source list={[{ label: d.provenance.sourceLabel, url: d.provenance.sourceUrl, retrievedAt: d.provenance.retrievedAt }]} />
          </>
        )}</Loader>
      </Card>
    </div>
  );
}
