import { useEffect, useState, type ButtonHTMLAttributes, type ReactNode } from "react";
import { CircleAlert, CircleCheck, CloudOff, Cloud, CloudDrizzle, CloudFog, CloudHail, CloudLightning, CloudMoon, CloudRain, CloudRainWind, CloudSnow, CloudSun, LoaderCircle, Moon, RefreshCw, Snowflake, Sun, type LucideIcon } from "lucide-react";
import { conditionOf, type Condition } from "../../shared/i18n/conditions";
import { useSettings } from "../lib/store";
import { formatter } from "../lib/format";
import { translator, useLanguageVersion } from "../lib/i18n";
import type { Loaded } from "../lib/useApi";
import type { DataStatus } from "../lib/types";

export function useApp() {
  const s = useSettings();
  useLanguageVersion();
  return { s, f: formatter(s), t: translator(s.lang) };
}

export const Card = ({ title, action, children, className = "", id }: { title?: ReactNode; action?: ReactNode; children: ReactNode; className?: string; id?: string }) => (
  <section id={id} className={`rounded-2xl border border-line bg-surface p-4 sm:p-5 ${className}`}>
    {(title || action) && (
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        {title && <h2 className="text-sm font-semibold text-muted">{title}</h2>}
        {action}
      </div>
    )}
    {children}
  </section>
);

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & { kind?: "primary" | "plain" | "quiet" };
export const Button = ({ kind = "plain", className = "", ...p }: ButtonProps) => (
  <button type="button" {...p} className={`inline-flex min-h-10 items-center justify-center gap-2 rounded-full px-4 text-sm font-medium transition-colors ${
    kind === "primary" ? "bg-accent text-on-accent hover:opacity-90" : kind === "plain" ? "border border-line bg-surface hover:bg-raised" : "text-accent hover:bg-raised"} ${className}`} />
);
export const IconButton = ({ label, className = "", ...p }: Omit<ButtonProps, "kind"> & { label: string }) => (
  <button type="button" aria-label={label} title={label} {...p} className={`grid size-10 shrink-0 place-items-center rounded-full hover:bg-raised ${className}`} />
);

export function Choice<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: { id: NoInfer<T>; label: string }[]; onChange: (v: NoInfer<T>) => void }) {
  return (
    <div role="group" aria-label={label} className="no-scrollbar flex w-fit max-w-full gap-1 overflow-x-auto rounded-full bg-raised p-1">
      {options.map((o) => (
        <button key={o.id} type="button" aria-pressed={o.id === value} onClick={() => onChange(o.id)}
          className={`min-h-8 whitespace-nowrap rounded-full px-3 text-sm ${o.id === value ? "bg-surface font-medium shadow-sm" : "text-muted hover:text-ink"}`}>{o.label}</button>
      ))}
    </div>
  );
}

export const Field = ({ label, children }: { label: string; children: ReactNode }) => (
  <label className="flex flex-col gap-1 text-sm"><span className="text-muted">{label}</span>{children}</label>
);
export const inputClass = "min-h-10 w-full rounded-xl border border-line bg-surface px-3 text-base text-ink sm:text-sm";

export function Toggle({ label, hint, checked, onChange }: { label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="flex items-center justify-between gap-4 py-2">
      <div className="min-w-0"><div className="text-sm">{label}</div>{hint && <div className="text-xs text-muted">{hint}</div>}</div>
      <button type="button" role="switch" aria-checked={checked} aria-label={label} onClick={() => onChange(!checked)}
        className={`relative h-7 w-12 shrink-0 rounded-full transition-colors ${checked ? "bg-accent" : "bg-raised ring-1 ring-line"}`}>
        <span className={`absolute left-0.5 top-0.5 size-6 rounded-full bg-white shadow transition-transform ${checked ? "translate-x-5" : ""}`} />
      </button>
    </div>
  );
}

/** What kind of data is on screen. A saved copy is never called live. */
export function Status({ state, savedAt }: { state?: DataStatus; savedAt?: string }) {
  const { t, f } = useApp();
  if (!state) return null;
  const shown = savedAt && state !== "DEMO" ? "SAVED" : state;
  const look = {
    LIVE: ["var(--good)", t("live")], STALE: ["var(--warning)", t("stale")], PARTIAL: ["var(--warning)", t("partial")],
    UNAVAILABLE: ["var(--muted)", t("unavailable")], DEMO: ["var(--series-2)", t("demo")], SAVED: ["var(--muted)", `${t("savedCopy")} · ${savedAt ? f.ago(savedAt) : ""}`],
  }[shown];
  return (
    <span data-testid="data-status" data-state={shown} className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full bg-raised px-2.5 py-1 text-xs font-medium">
      <span className="size-2 rounded-full" style={{ background: look[0] }} aria-hidden />{look[1]}
    </span>
  );
}

export const Spinner = ({ label }: { label: string }) => (
  <div role="status" className="flex items-center gap-2 py-6 text-sm text-muted"><LoaderCircle className="size-4 animate-spin" aria-hidden />{label}</div>
);

/** Shows the loading, failed or empty state, and the content once there is some. */
/** A server on a free plan sleeps when nobody visits, so the first answer can take a minute. */
function Waiting() {
  const { t } = useApp();
  const [long, setLong] = useState(false);
  useEffect(() => { const timer = setTimeout(() => setLong(true), 6_000); return () => clearTimeout(timer); }, []);
  return <Spinner label={t(long ? "wakingUp" : "loading")} />;
}

export function Loader<T>({ from, children }: { from: Loaded<T>; children: (data: T) => ReactNode }) {
  const { t } = useApp();
  if (from.data !== undefined) return <>{children(from.data)}</>;
  if (from.loading) return <Waiting />;
  if (!from.error) return null;
  return (
    <div role="alert" className="flex flex-col items-start gap-3 py-2">
      <div className="flex items-start gap-2 text-sm"><CloudOff className="mt-0.5 size-4 shrink-0 text-muted" aria-hidden />
        <span><strong className="font-medium">{t(from.error.code === "offline" ? "offline" : "unavailable")}.</strong> {from.error.code !== "offline" && from.error.message}</span></div>
      <Button onClick={from.reload}><RefreshCw className="size-4" aria-hidden />{t("tryAgain")}</Button>
    </div>
  );
}

export const Notice = ({ kind = "info", children }: { kind?: "info" | "warning" | "critical" | "good"; children: ReactNode }) => {
  const Icon = kind === "good" ? CircleCheck : CircleAlert;
  return (
    <div className={`flex items-start gap-2 rounded-xl p-3 text-sm ${kind === "critical" ? "bg-critical-soft" : kind === "warning" ? "bg-warning-soft" : "bg-raised"}`}>
      <Icon className="mt-0.5 size-4 shrink-0" style={{ color: { info: "var(--muted)", warning: "var(--serious)", critical: "var(--critical)", good: "var(--good)" }[kind] }} aria-hidden />
      <div className="min-w-0">{children}</div>
    </div>
  );
};

const ICONS: Record<Condition, LucideIcon> = {
  clear: Sun, mostly_clear: CloudSun, partly_cloudy: CloudSun, overcast: Cloud, fog: CloudFog, drizzle: CloudDrizzle, freezing_rain: CloudHail, rain_light: CloudDrizzle, rain: CloudRain, rain_heavy: CloudRainWind,
  snow_light: Snowflake, snow: CloudSnow, snow_heavy: CloudSnow, showers: CloudRain, snow_showers: CloudSnow, thunderstorm: CloudLightning, hail: CloudHail,
};
export function WeatherIcon({ code, night, className = "size-6" }: { code?: number | null; night?: boolean; className?: string }) {
  const c = conditionOf(code);
  const Icon = !c ? Cloud : night && c === "clear" ? Moon : night && (c === "mostly_clear" || c === "partly_cloudy") ? CloudMoon : ICONS[c];
  const colour = !c ? "text-muted" : c === "clear" || c === "mostly_clear" ? "text-[var(--series-4)]" : /rain|drizzle|showers|snow|hail/.test(c) ? "text-[var(--series-1)]" : "text-muted";
  return <Icon className={`${className} ${colour}`} strokeWidth={1.75} aria-hidden />;
}

export const Source = ({ list, children }: { list: { label: string; url?: string; retrievedAt?: string; fallbackReason?: string }[]; children?: ReactNode }) => {
  const { t, f } = useApp();
  if (list.length === 0) return null;
  return (
    <p className="text-xs text-muted">{t("source")}: {list.map((s, i) => (
      <span key={`${s.label}${i}`}>{i > 0 && ", "}{s.url && /^https?:/.test(s.url) ? <a className="underline" href={s.url} target="_blank" rel="noreferrer">{s.label}</a> : s.label}{s.retrievedAt && ` (${f.ago(s.retrievedAt)})`}</span>
    ))}{children && <>. {children}</>}</p>
  );
};
