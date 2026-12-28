import { at } from "../lib/api";
import { MISSING } from "../lib/format";
import type { Place } from "../lib/store";
import type { AirQuality } from "../lib/types";
import { useApi } from "../lib/useApi";
import { TimeChart } from "../components/TimeChart";
import { Card, Loader, Notice, Source, Status, useApp } from "../components/ui";
import { aqiKey } from "./Overview";

/** Published US EPA colours; the category is always written next to them. */
const BANDS = [[50, "#00e400"], [100, "#ffff00"], [150, "#ff7e00"], [200, "#ff0000"], [300, "#8f3f97"], [500, "#7e0023"]] as const;
const POLLUTANTS = [["pm25", "PM2.5"], ["pm10", "PM10"], ["o3", "O₃"], ["no2", "NO₂"], ["so2", "SO₂"], ["co", "CO"]] as const;

export function Air({ place }: { place: Place }) {
  const { t, f } = useApp();
  const air = useApi<AirQuality>(`/weather/air-quality?${at(place)}`, 20);
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3"><h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">{t("airQuality")} · {place.name}</h1><Status state={air.data?.dataStatus} savedAt={air.savedAt} /></div>
      <Loader from={air}>{({ aqi, stations, stationStatus, stationMessage, stationProvenance }) => (
        <>
          <div className="grid gap-4 lg:grid-cols-2">
            <Card title={t("modelledIndex")}>
              {aqi?.usAqi === undefined ? <Notice>{t("noData")}</Notice> : (
                <>
                  <div className="flex items-baseline gap-3"><span className="text-5xl font-light">{f.num(aqi.usAqi)}</span><span className="text-lg font-medium">{t(aqiKey(aqi.usAqi))}</span></div>
                  <p className="text-sm text-muted">US AQI</p>
                  <div className="relative mt-4" aria-hidden>
                    <div className="flex h-2 gap-0.5 overflow-hidden rounded-full">{BANDS.map(([to, colour], i) => <span key={to} className="flex-1" style={{ background: colour, opacity: aqi.usAqi! <= to && aqi.usAqi! > (BANDS[i - 1]?.[0] ?? -1) ? 1 : 0.35 }} />)}</div>
                    <div className="mt-1 flex text-[11px] text-muted">{BANDS.map(([to]) => <span key={to} className="flex-1 text-right">{to}</span>)}</div>
                  </div>
                  {aqi.usAqi > 100 && <p className="mt-3 text-sm">{t("airAdvice")}</p>}
                  <ul className="mt-4 space-y-2 text-sm">{aqi.indices?.map((x) => <li key={x.standard} className="border-t border-line pt-2"><span className="flex justify-between gap-3"><span>{x.standardLabel}</span><strong className="font-medium">{f.num(x.value)} · {x.category}</strong></span><span className="block text-xs text-muted">{x.basis}</span></li>)}</ul>
                </>
              )}
            </Card>
            <Card title={t("concentrations")}>
              <dl className="grid grid-cols-2 gap-3">{POLLUTANTS.map(([k, label]) => <div key={k} className="rounded-xl bg-raised p-3"><dt className="text-xs text-muted">{label}</dt><dd className="text-lg font-semibold">{aqi?.[k] === undefined ? MISSING : <>{f.num(aqi[k], 1)} <span className="text-xs font-normal text-muted">µg/m³</span></>}</dd></div>)}</dl>
              <p className="mt-3 text-xs text-muted">{t("concentrationNote")}</p>
            </Card>
          </div>
          {!!aqi?.hourly?.length && <Card><TimeChart title={t("airTrend")} labels={aqi.hourly.map((h) => `${f.day(h.time)} ${f.time(h.time)}`)} tick={(i) => (i % 12 === 0 ? `${f.day(aqi.hourly![i].time)} ${f.hour(aqi.hourly![i].time)}` : null)} zero format={(v) => f.num(v, 0)}
            series={[{ name: "PM2.5 (µg/m³)", values: aqi.hourly.map((h) => h.pm25), color: "var(--series-1)" }, { name: "PM10 (µg/m³)", values: aqi.hourly.map((h) => h.pm10), color: "var(--series-2)" }]} /></Card>}
          <Card title={t("stations")}>
            {stationStatus !== "LIVE" ? <Notice>{t(({ NOT_CONFIGURED: "stationsOff", UNAVAILABLE: "stationsDown", NONE_NEARBY: "stationsNone" } as const)[stationStatus as "UNAVAILABLE"] ?? "stationsDown")}<span className="sr-only">{stationMessage}</span></Notice> : (
              <ul className="divide-y divide-line">{stations.map((s) => (
                <li key={s.id} className="py-3 text-sm"><div className="flex justify-between gap-3"><span className="font-medium">{s.name}</span><span className="shrink-0 text-muted">{f.distance(s.distanceKm)}</span></div>
                  {s.operator && <p className="text-xs text-muted">{s.operator}</p>}
                  <ul className="mt-1 flex flex-wrap gap-x-4 gap-y-1">{s.readings.map((r) => <li key={r.pollutant}>{r.pollutant.toUpperCase()} <strong>{f.num(r.value, 1)}</strong> {r.unit} <span className="text-xs text-muted">{f.ago(r.measuredAt)}</span></li>)}</ul></li>
              ))}</ul>
            )}
            <p className="mt-2 text-xs text-muted">{t("stationsNote")}</p>
          </Card>
          <Source list={[aqi?.provenance, stationProvenance].filter((p) => !!p).map((p) => ({ label: p.sourceLabel, url: p.sourceUrl, retrievedAt: p.retrievedAt }))} />
        </>
      )}</Loader>
    </div>
  );
}
