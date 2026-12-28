/** An answer of the assistant: while it is being written, when it is done, and when it asks for a decision. */
import { useState, type ReactNode } from "react";
import { Check, LoaderCircle, ShieldCheck, X } from "lucide-react";
import type { Answer, Progress } from "../lib/ask";
import { ApiError, own } from "../lib/api";
import type { Key, Translate } from "../lib/i18n";
import type { Format } from "../lib/format";
import type { Metric, TaskSpec } from "../lib/types";
import { Button, Notice, useApp } from "./ui";

export const TOOL_LABEL: Record<string, Key> = {
  search_location: "places", get_current_weather: "now", get_hourly_forecast: "hourly", get_daily_forecast: "nextDays", get_weather_history: "history", compare_forecast_models: "compareModels", get_air_quality: "airQuality",
  get_weather_warnings: "officialWarnings", get_weather_radar: "radar", get_weather_satellite: "layer_satellite", calculate_weather_risk: "riskTitle", predict_rain_risk: "ml_rain", predict_wind_risk: "ml_wind", predict_temperature_error: "ml_temp",
  detect_weather_anomaly: "mlTitle", evaluate_travel_weather: "trip", evaluate_outdoor_conditions: "outdoor", evaluate_agricultural_conditions: "farm", get_marine_forecast: "waves", get_flood_forecast: "river", compare_locations: "compare", search_knowledge: "kind_reference",
};
const toolLabel = (t: Translate, name: string) => t(TOOL_LABEL[name] ?? "myAgents");

export const METRIC_LABEL: Record<Metric, Key> = { rain_probability: "rainChance", rain_mm_per_hour: "rainPerHour", temperature: "temperature", feels_like: "feelsLike", wind_speed: "wind", wind_gust: "gusts", us_aqi: "airQuality", official_warning: "officialWarning" };
const LEVELS = ["severity_green", "severity_yellow", "severity_orange", "severity_red"] as const;
export const metricValue = (t: Translate, f: Format, metric: Metric, v: number) =>
  metric === "official_warning" ? t(LEVELS[v] ?? "severity_red") : metric === "rain_probability" ? f.percent(v) : metric === "rain_mm_per_hour" ? f.rain(v) : metric === "temperature" || metric === "feels_like" ? f.temp(v) : metric === "us_aqi" ? `US AQI ${f.num(v)}` : f.wind(v);
/** The watch in the person's own language, made from the stored fields and not from a model's words. */
export function watchText(t: Translate, f: Format, s: TaskSpec): string {
  const what = s.conditions.map((c) => `${t(METRIC_LABEL[c.metric])} ${t(c.comparison === "at_least" ? "atLeast" : "atMost")} ${metricValue(t, f, c.metric, c.value)}`).join(s.match === "all" ? " + " : " / ");
  const w = s.window;
  const when = w.type === "next_hours" ? t("comingHours", { count: String(w.hours) }) : w.type === "daily" ? `${t("everyDay")} ${w.startHour}:00 – ${w.endHour}:00` : `${f.day(w.from)} ${f.date(w.from)} ${f.time(w.from)} – ${w.from.slice(0, 10) === w.to.slice(0, 10) ? "" : `${f.day(w.to)} ${f.date(w.to)} `}${f.time(w.to)}`;
  return `${what} · ${when}`;
}

/** The little markup that answers use: bold, a line in italics and lists. Everything else stays plain text. */
export function Rich({ text }: { text: string }) {
  return <>{text.split("\n").filter((l) => l.trim()).map((line, i) => {
    const note = /^_(.+)_$/.exec(line.trim());
    const item = /^\s*(?:[-*•]|\d+\.) (.+)$/.exec(line);
    const parts = (note?.[1] ?? item?.[1] ?? line.replace(/^#+ /, "")).split(/\*\*(.+?)\*\*/g).map((p, k) => (k % 2 ? <strong key={k} className="font-semibold">{p}</strong> : p));
    return <p key={i} className={note ? "text-sm text-muted" : item ? "relative pl-4 before:absolute before:left-0 before:content-['•']" : ""}>{parts}</p>;
  })}</>;
}

export function Tools({ list }: { list: { name: string; status: string }[] }) {
  const { t } = useApp();
  if (list.length === 0) return null;
  return (
    <ul aria-label={t("toolsUsed")} className="flex flex-wrap gap-1.5" data-testid="tools">{list.map((x, i) => (
      <li key={`${x.name}${i}`} className="inline-flex items-center gap-1.5 rounded-full bg-raised px-2.5 py-1 text-xs text-muted">
        {x.status === "running" ? <LoaderCircle className="size-3 animate-spin" aria-hidden /> : x.status === "ok" ? <Check className="size-3 text-good" aria-hidden /> : <X className="size-3 text-critical" aria-hidden />}
        {toolLabel(t, x.name)}{!["ok", "running"].includes(x.status) && <span className="sr-only"> ({t("unavailable")})</span>}</li>
    ))}</ul>
  );
}

export function Writing({ progress }: { progress?: Progress }) {
  const { t } = useApp();
  return (
    <div className="space-y-3">
      <Tools list={progress?.tools ?? []} />
      {progress?.text ? <div className="space-y-1.5 text-base leading-relaxed"><Rich text={progress.text} /></div>
        : <p role="status" className="animate-pulse text-sm text-muted">{t(progress?.node === "response_generation" ? "writing" : progress?.node === "connecting" ? "startingAi" : "checkingData")}</p>}
    </div>
  );
}

export function AnswerText({ answer: a, children }: { answer: Answer; children?: ReactNode }) {
  const { t, f } = useApp();
  return (
    <article data-testid="answer" data-written-by={a.model ? "model" : "rules"} className="space-y-3 text-sm">
      {a.fallbackReason && <Notice>{t("aiFallback")} <span className="text-muted">({a.fallbackReason})</span></Notice>}
      <div className="space-y-1.5 text-base leading-relaxed"><Rich text={a.text} /></div>
      {a.removed > 0 && <p className="flex items-start gap-1.5 text-xs text-muted"><ShieldCheck className="mt-0.5 size-3.5 shrink-0" aria-hidden />{t("removedNote", { count: String(a.removed) })}</p>}
      {a.citations.length > 0 && <details className="rounded-xl bg-raised p-3 text-xs"><summary className="cursor-pointer font-medium">{t("basedOn", { count: String(a.citations.length) })}</summary>
        <ul className="mt-2 space-y-1.5">{a.citations.map((c, i) => <li key={i}><span className="font-medium">{t(`kind_${c.kind}`)}:</span> {c.url && /^https?:/.test(c.url) ? <a className="underline" href={c.url} target="_blank" rel="noreferrer">{c.label}</a> : c.label}{c.publishedAt ? ` (${c.publishedAt.slice(0, 10)})` : c.retrievedAt ? ` (${f.ago(c.retrievedAt)})` : ""}</li>)}</ul></details>}
      {children}
    </article>
  );
}

/** A change that an agent proposes. Nothing happens before the person decides here. */
export function Approval({ id, title, spec, onDone }: { id: string; title?: string; spec: TaskSpec; onDone?: (approved: boolean) => void }) {
  const { t, f } = useApp();
  const [state, setState] = useState<"open" | "busy" | "approved" | "rejected">("open");
  const [error, setError] = useState("");
  const decide = async (approved: boolean) => {
    setState("busy"); setError("");
    try {
      await own("POST", `/agents/approvals/${id}`, { approved });
      setState(approved ? "approved" : "rejected");
      onDone?.(approved);
    } catch (e) { setState("open"); setError(e instanceof ApiError ? e.message : String(e)); }
  };
  return (
    <section data-testid="approval" aria-label={t("proposal")} className="rounded-2xl border border-line bg-surface p-4 text-sm">
      <p className="text-xs font-medium text-muted">{t("proposal")}</p>
      <p className="mt-1 text-base font-medium">{title && title !== spec.place.name ? `${title} · ` : ""}{spec.place.name}</p>
      <p className="mt-0.5">{watchText(t, f, spec)}</p>
      <p className="mt-0.5 text-xs text-muted">{t("checkEvery")} {f.num(spec.intervalMinutes)} min · {t("until")} {f.moment(spec.expiresAt, spec.place.timezone)}</p>
      {error && <p role="alert" className="mt-2">{error}</p>}
      {state === "approved" ? <p role="status" className="mt-3 font-medium">{t("approvedNote")} <a className="text-accent underline" href="#/agents">{t("myAgents")}</a></p>
        : state === "rejected" ? <p role="status" className="mt-3 text-muted">{t("declinedNote")}</p>
        : <div className="mt-3 flex gap-2"><Button kind="primary" disabled={state === "busy"} onClick={() => void decide(true)}>{t("approve")}</Button><Button disabled={state === "busy"} onClick={() => void decide(false)}>{t("decline")}</Button></div>}
    </section>
  );
}
