/** What the trained models say, always with their test result and never as an official warning. */
import { useState } from "react";
import type { MlPrediction } from "../lib/types";
import type { Key } from "../lib/i18n";
import { useApp } from "./ui";

const HAZARD: Partial<Record<MlPrediction["kind"], Key>> = { "rain-risk": "ml_rain", "heavy-rain-risk": "ml_heavy", "wind-risk": "ml_wind" };

const Bar = ({ value }: { value: number }) => (
  <span className="block h-1.5 overflow-hidden rounded-full bg-raised" aria-hidden><span className="block h-full rounded-full bg-[var(--series-1)]" style={{ width: `${Math.max(1, value * 100)}%` }} /></span>
);

export function ModelRisks({ list, brief }: { list: MlPrediction[]; brief?: boolean }) {
  const { t, f } = useApp();
  const [open, setOpen] = useState(false);
  const of = (kind: MlPrediction["kind"]) => list.find((p) => p.kind === kind && p.status === "ok");
  const hazards = list.filter((p) => HAZARD[p.kind] && p.status === "ok" && p.windows?.length);
  const unusual = of("anomaly-detection")?.anomaly;
  const fixed = of("temperature-correction");
  const range = of("forecast-confidence");
  if (hazards.length === 0) return <p className="text-sm text-muted" data-testid="models-off">{t("ml_off")}</p>;
  // Below one percent a rounded zero would look like a promise.
  const chance = (p: number) => (p < 0.01 ? `< ${f.percent(1)}` : f.percent(p * 100));
  const day = fixed?.hours?.slice(0, 8).map((h) => Number(h.corrected_temperature_c)) ?? [];
  const spread = range?.hours?.slice(0, 8) ?? [];
  return (
    <div data-testid="models" className="space-y-4">
      <ul className="space-y-3">
        {hazards.map((p) => (
          <li key={p.kind} className="text-sm">
            <span className="flex items-baseline justify-between gap-3"><span className="font-medium">{t(HAZARD[p.kind]!)}</span><span className="tabular-nums">{chance(p.windows![0].probability)}</span></span>
            <span className="mt-1.5 block"><Bar value={p.windows![0].probability} /></span>
            <span className="mt-1 flex flex-wrap justify-between gap-x-3 text-xs text-muted"><span>{t("next24")}</span>{p.windows![1] && <span>{t("following24")}: {chance(p.windows![1].probability)}</span>}</span>
          </li>
        ))}
      </ul>
      {!brief && day.length > 0 && <p className="text-sm">{t("ml_temp")}: <strong className="font-medium">{f.temp(Math.min(...day))} – {f.temp(Math.max(...day))}</strong>
        {spread.length > 0 && <span className="text-muted"> · {t("ml_range", { low: f.temp(Math.min(...spread.map((h) => Number(h.low_temperature_c)))), high: f.temp(Math.max(...spread.map((h) => Number(h.high_temperature_c)))) })}</span>}</p>}
      {unusual && <p className="text-sm">{t(unusual.unusual ? "unusual" : "usual")} <span className="text-muted">{t("usualValue", { value: f.temp(Number(unusual.usual_day_mean_temperature_c)), forecast: f.temp(Number(unusual.day_mean_temperature_c)) })}</span></p>}
      <p className="text-xs text-muted">{t("ml_note")}</p>
      {!brief && <div>
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="min-h-10 text-sm font-medium text-accent">{t("aboutModels")}</button>
        {open && <div className="overflow-x-auto"><table className="w-full min-w-[34rem] text-left text-xs"><thead className="text-muted"><tr>{[t("model"), t("testResult"), t("modelRun"), t("because")].map((h) => <th key={h} className="py-1 pr-3 font-medium">{h}</th>)}</tr></thead>
          <tbody>{list.filter((p) => p.status === "ok").map((p) => (
            <tr key={p.kind} className="border-t border-line align-top"><td className="py-2 pr-3"><span className="font-medium">{p.model!.name}</span> {p.model!.version}<span className="block text-muted">{t("trainedThrough", { date: p.model!.trained_through ?? t("notStated") })}</span></td>
              <td className="py-2 pr-3">{Object.entries(p.skill ?? {}).filter(([k]) => k !== "tested_on").map(([k, v]) => <span key={k} className="block">{k.replaceAll("_", " ")}: {String(v)}</span>)}</td>
              <td className="py-2 pr-3">{p.source?.run ? f.moment(p.source.run, "UTC") : t("notStated")}</td>
              <td className="py-2">{p.drivers?.map((d) => <span key={d.feature} className="block">{d.effect === "raises" ? "↑" : "↓"} {d.feature.replaceAll("_", " ")} ({d.value ?? "–"})</span>)}</td></tr>
          ))}</tbody></table></div>}
      </div>}
      {!brief && list.filter((p) => p.status !== "ok").map((p) => <p key={p.kind} className="text-xs text-muted">{t("unavailable")}: {p.kind.replaceAll("-", " ")}. {p.reason}</p>)}
    </div>
  );
}
