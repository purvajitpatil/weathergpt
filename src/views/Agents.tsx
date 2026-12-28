/** My Agents: what runs for the person in the background, what it found, and what it may know. */
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { BellRing, Bot, ChevronDown, Pause, Pencil, Play, Plus, RefreshCw, Trash2 } from "lucide-react";
import { ApiError, hasSession, own } from "../lib/api";
import type { Key } from "../lib/i18n";
import { samePlace, type Place } from "../lib/store";
import type { AgentsOverview, AgentsStatus, ExecutionDetail, Metric, Profile, TaskSpec, TaskView } from "../lib/types";
import { useApi } from "../lib/useApi";
import { Approval, METRIC_LABEL, Rich, Tools, watchText } from "../components/Answer";
import { Button, Card, Field, IconButton, inputClass, Notice, Spinner, Toggle, useApp } from "../components/ui";

const TONE: Record<string, string> = { active: "var(--good)", completed: "var(--good)", running: "var(--accent)", waiting_approval: "var(--warning)", paused: "var(--warning)", interrupted: "var(--warning)", failed: "var(--critical)" };
const State = ({ of }: { of: TaskView["status"] | AgentsOverview["executions"][number]["status"] }) => {
  const { t } = useApp();
  return <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full bg-raised px-2.5 py-1 text-xs font-medium"><span className="size-2 rounded-full" style={{ background: TONE[of] ?? "var(--muted)" }} aria-hidden />{t(`status_${of}`)}</span>;
};
const Empty = ({ children }: { children: ReactNode }) => <p className="text-sm text-muted">{children}</p>;

const AGENT_LABEL: Record<string, Key> = { weather: "forecast", forecast_comparison: "compareModels", risk: "riskTitle", travel: "trip", agriculture: "farm", air_quality: "airQuality", disaster: "alerts", personal: "myAgents", monitoring: "monitoring" };

export function Agents({ place, ask }: { place: Place | null; ask: (q: string) => void }) {
  const { t, f, s } = useApp();
  // Nothing is stored on the server before the person starts.
  const [on, setOn] = useState(hasSession());
  const [data, setData] = useState<AgentsOverview | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [form, setForm] = useState<TaskView | "new" | null>(null);
  const status = useApi<AgentsStatus>("/agents/status", 2);

  const load = useCallback(async () => {
    try { setData(await own<AgentsOverview>("GET", "/agents/overview")); setError(""); } catch (e) { setError(e instanceof ApiError ? e.message : String(e)); }
  }, []);
  useEffect(() => {
    if (!on) return;
    void load();
    const timer = setInterval(() => { if (!document.hidden) void load(); }, 60_000);
    return () => clearInterval(timer);
  }, [on, load]);
  const act = async (id: string, work: () => Promise<unknown>) => {
    setBusy(id);
    try { await work(); await load(); } catch (e) { setError(e instanceof ApiError ? e.message : String(e)); } finally { setBusy(""); }
  };

  const m = status.data?.monitoring;
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <div><h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">{t("myAgents")}</h1><p className="mt-1 max-w-xl text-sm text-muted">{t("agentsIntro")}</p></div>
      {!on ? (
        <Card><div className="flex flex-col items-start gap-3"><Bot className="size-8 text-accent" aria-hidden /><p className="text-sm">{t("agentsStart")}</p><Button kind="primary" onClick={() => setOn(true)}>{t("setUp")}</Button></div></Card>
      ) : <>
        {error && <Notice kind="warning">{error} <Button className="mt-2" onClick={() => void load()}>{t("tryAgain")}</Button></Notice>}
        {!data ? !error && <Spinner label={t("loading")} /> : <>
          {data.approvals.length > 0 && <section aria-label={t("pendingApprovals")} className="space-y-3"><h2 className="text-sm font-semibold">{t("pendingApprovals")}</h2>{data.approvals.map((a) => <Approval key={a.id} id={a.id} title={a.title} spec={a.spec} onDone={() => void load()} />)}</section>}

          <Card title={t("monitoring")} action={<Button onClick={() => setForm("new")}><Plus className="size-4" aria-hidden />{t("newWatch")}</Button>}>
            {form && <WatchForm key={form === "new" ? "new" : form.id} task={form === "new" ? undefined : form} place={place} saved={s.saved} close={() => setForm(null)} save={async (spec, task) => { await own(task ? "PUT" : "POST", `/agents/tasks${task ? `/${task.id}` : ""}`, { spec }); setForm(null); await load(); }} />}
            {data.tasks.length === 0 && !form && <div className="space-y-3"><Empty>{t("noWatches")}</Empty><Button onClick={() => ask(t("q_watch"))}>{t("q_watch")}</Button></div>}
            <ul className="divide-y divide-line" data-testid="watches">{data.tasks.map((task) => {
              const live = task.status === "active";
              const change = (status: "active" | "paused") => act(task.id, () => own("PUT", `/agents/tasks/${task.id}`, { status }));
              return (
                <li key={task.id} className="py-3 first:pt-0 last:pb-0">
                  <div className="flex flex-wrap items-start justify-between gap-2"><div className="min-w-0 flex-1"><p className="font-medium">{task.spec.place.name}</p><p className="text-sm">{watchText(t, f, task.spec)}</p></div><State of={task.status} /></div>
                  <p className="mt-1 text-xs text-muted">{task.lastRunAt ? `${t("lastCheck")}: ${f.ago(task.lastRunAt)}` : t("notCheckedYet")}{live && ` · ${t("nextCheck")}: ${f.ago(task.nextRunAt)}`} · {t("until")} {f.moment(task.expiresAt, task.spec.place.timezone)}{task.failures > 0 && ` · ${t("failedChecks", { count: String(task.failures) })}`}</p>
                  <div className="-ml-2 mt-1 flex flex-wrap items-center">
                    {live && <Button kind="quiet" disabled={busy === task.id} onClick={() => void act(task.id, () => own("POST", `/agents/tasks/${task.id}/check`))}><RefreshCw className={`size-4 ${busy === task.id ? "animate-spin" : ""}`} aria-hidden />{t("checkNow")}</Button>}
                    {(live || task.status === "paused") && <Button kind="quiet" onClick={() => void change(live ? "paused" : "active")}>{live ? <Pause className="size-4" aria-hidden /> : <Play className="size-4" aria-hidden />}{t(live ? "pause" : "resume")}</Button>}
                    {(live || task.status === "paused") && <IconButton label={`${t("edit")}: ${task.spec.place.name}`} onClick={() => setForm(task)}><Pencil className="size-4" aria-hidden /></IconButton>}
                    <IconButton label={`${t("remove")}: ${task.spec.place.name}`} onClick={() => void act(task.id, () => own("DELETE", `/agents/tasks/${task.id}`))}><Trash2 className="size-4" aria-hidden /></IconButton>
                  </div>
                </li>
              );
            })}</ul>
            {m && <p className="mt-3 border-t border-line pt-3 text-xs text-muted">{m.lastPassAt ? t("lastPass", { time: f.ago(m.lastPassAt) }) : t("noPass")} {t(m.wakeUpConfigured ? "wakeNote" : "wakeOff")}{!m.persistent && ` ${t("notPersistent")}`}</p>}
          </Card>

          <Card title={t("findings")}>{data.events.length === 0 ? <Empty>{t("noFindings")}</Empty> : <ul className="space-y-2">{data.events.slice(0, 8).map((e) => (
            <li key={`${e.taskId}${e.key}`} className="flex gap-3 rounded-xl bg-raised p-3 text-sm"><BellRing className="mt-0.5 size-4 shrink-0 text-accent" aria-hidden /><div className="min-w-0"><p className="font-medium">{e.title}</p><p className="mt-0.5">{e.body}</p><p className="mt-0.5 text-xs text-muted">{f.ago(e.createdAt)}</p></div></li>
          ))}</ul>}</Card>

          <Card title={t("activityLog")}>{data.executions.length === 0 ? <Empty>{t("noRuns")}</Empty> : <ul className="divide-y divide-line">{data.executions.slice(0, 15).map((e) => <Run key={e.id} run={e} />)}</ul>}</Card>
          <Knows profile={data.profile} saved={s.saved} reload={load} />
        </>}
      </>}
    </div>
  );
}

/** One run, with its steps on request. */
function Run({ run }: { run: AgentsOverview["executions"][number] }) {
  const { t, f } = useApp();
  const [open, setOpen] = useState(false);
  const [detail, setDetail] = useState<ExecutionDetail | null>(null);
  const show = () => {
    setOpen(!open);
    if (!detail) own<{ detail: ExecutionDetail }>("GET", `/agents/executions/${run.id}`).then((d) => setDetail(d.detail), () => setDetail({}));
  };
  return (
    <li className="py-2 first:pt-0">
      <button type="button" aria-expanded={open} onClick={show} className="flex min-h-11 w-full items-center gap-3 text-left text-sm">
        <span className="min-w-0 flex-1"><span className="block truncate">{run.request}</span><span className="block text-xs text-muted">{t(AGENT_LABEL[run.agent] ?? "myAgents")} · {f.ago(run.startedAt)}</span></span>
        <State of={run.status} /><ChevronDown className={`size-4 shrink-0 text-muted ${open ? "rotate-180" : ""}`} aria-hidden /></button>
      {open && <div className="space-y-2 pb-2 text-sm">
        {!detail ? <Spinner label={t("loading")} /> : <>
          <Tools list={detail.tools ?? []} />
          {detail.response && <div className="space-y-1"><Rich text={detail.response} /></div>}
          {detail.errors?.map((e, i) => <p key={i} className="text-xs">{t("unavailable")}: {e.message}</p>)}
          {detail.evidence && detail.evidence.length > 0 && <p className="text-xs text-muted">{t("source")}: {[...new Set(detail.evidence.map((e) => e.label))].join(", ")}</p>}
          {detail.usage && detail.usage.requests > 0 && <p className="text-xs text-muted">{detail.usage.model} · {f.num(detail.usage.inputTokens + detail.usage.outputTokens)} tokens</p>}
        </>}
      </div>}
    </li>
  );
}

const START: Record<Metric, number> = { rain_probability: 60, rain_mm_per_hour: 5, temperature: 38, feels_like: 40, wind_speed: 40, wind_gust: 60, us_aqi: 150, official_warning: 1 };
/** The same fields that the assistant fills in, for people who prefer a form. Other parts of an edited task stay as they are. */
function WatchForm({ task, place, saved, close, save }: { task?: TaskView; place: Place | null; saved: Place[]; close: () => void; save: (spec: Partial<TaskSpec>, task?: TaskView) => Promise<void> }) {
  const { t, f, s } = useApp();
  const old = task?.spec;
  const choices = [...(place ? [place] : []), ...saved.filter((p) => !samePlace(p, place))];
  const [at, setAt] = useState(0);
  const [metric, setMetric] = useState<Metric>(old?.conditions[0].metric ?? "rain_probability");
  const heat = metric === "temperature" || metric === "feels_like";
  const wind = metric === "wind_speed" || metric === "wind_gust";
  // The form shows the person's units; the task is stored in °C and km/h.
  const out = (m: Metric, v: number) => Math.round((m === "temperature" || m === "feels_like" ? f.toTemp(v)! : m === "wind_speed" || m === "wind_gust" ? f.toWind(v)! : v) * 10) / 10;
  const back = (v: number) => Math.round((heat && s.temperature === "F" ? (v - 32) / 1.8 : wind ? v * { kmh: 1, mph: 1.609, ms: 3.6 }[s.wind] : v) * 10) / 10;
  const [value, setValue] = useState(String(out(metric, old?.conditions[0].value ?? START.rain_probability)));
  const [comparison, setComparison] = useState(old?.conditions[0].comparison ?? "at_least");
  const [when, setWhen] = useState<string>(old ? "keep" : "24");
  const [days, setDays] = useState(old ? "keep" : "7");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    const where = old ? old.place : choices[at];
    if (!where) return;
    setBusy(true); setError("");
    const { name, latitude, longitude, timezone, countryCode, state, district } = where;
    try {
      await save({
        ...(old ?? {}), place: { name, latitude: Number(latitude.toFixed(3)), longitude: Number(longitude.toFixed(3)), timezone, countryCode, state, district },
        conditions: [{ metric, comparison: metric === "official_warning" ? "at_least" : comparison, value: back(Number(value)) }, ...(old?.conditions.slice(1) ?? [])],
        window: when === "keep" ? old!.window : when === "daily" ? { type: "daily", startHour: 6, endHour: 21 } : { type: "next_hours", hours: Number(when) },
        ...(days === "keep" ? {} : { expiresAt: new Date(Date.now() + Number(days) * 86_400_000).toISOString() }),
      }, task);
    } catch (e) { setError(e instanceof ApiError ? e.message : String(e)); setBusy(false); }
  };
  if (!old && choices.length === 0) return <div className="mb-4 space-y-2 text-sm text-muted">{t("noPlaceChosen")} <Button onClick={close}>{t("close")}</Button></div>;
  return (
    <form data-testid="watch-form" onSubmit={(e) => { e.preventDefault(); void submit(); }} className="mb-4 space-y-3 rounded-2xl bg-raised p-4">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t("places")}>{old ? <span className="py-2 text-base sm:text-sm">{old.place.name}</span> : <select className={inputClass} value={at} onChange={(e) => setAt(Number(e.target.value))}>{choices.map((p, i) => <option key={p.fullLabel} value={i}>{p.name}</option>)}</select>}</Field>
        <Field label={t("notifyMe")}><select className={inputClass} value={metric} onChange={(e) => { const m = e.target.value as Metric; setMetric(m); setValue(String(out(m, START[m]))); }}>{(Object.keys(START) as Metric[]).map((m) => <option key={m} value={m}>{t(METRIC_LABEL[m])}</option>)}</select></Field>
        {metric === "official_warning" ? <Field label={t("fromLevel")}><select className={inputClass} value={value} onChange={(e) => setValue(e.target.value)}>{(["yellow", "orange", "red"] as const).map((k, i) => <option key={k} value={i + 1}>{t(`severity_${k}`)}</option>)}</select></Field>
          : <div className="grid grid-cols-2 gap-3"><Field label={t("limit")}><select className={inputClass} value={comparison} onChange={(e) => setComparison(e.target.value as typeof comparison)}><option value="at_least">{t("atLeast")}</option><option value="at_most">{t("atMost")}</option></select></Field>
            <Field label={metric === "rain_probability" ? "%" : heat ? f.tempUnit : wind ? f.windUnit : metric === "us_aqi" ? "US AQI" : "mm/h"}><input type="number" step="any" required className={inputClass} value={value} onChange={(e) => setValue(e.target.value)} /></Field></div>}
        <Field label={t("period")}><select className={inputClass} value={when} onChange={(e) => setWhen(e.target.value)}>{old && <option value="keep">{watchText(t, f, old).split(" · ").pop()}</option>}{["12", "24", "48"].map((h) => <option key={h} value={h}>{t("comingHours", { count: h })}</option>)}<option value="daily">{t("everyDay")} 6:00 – 21:00</option></select></Field>
        <Field label={t("until")}><select className={inputClass} value={days} onChange={(e) => setDays(e.target.value)}>{old && <option value="keep">{f.moment(old.expiresAt, old.place.timezone)}</option>}{["1", "7", "30", "90"].map((d) => <option key={d} value={d}>{d} {t(d === "1" ? "day" : "days")}</option>)}</select></Field>
      </div>
      {error && <p role="alert" className="text-sm">{error}</p>}
      <div className="flex gap-2"><Button kind="primary" type="submit" disabled={busy || value === ""}>{t(old ? "saveChanges" : "startWatch")}</Button><Button onClick={close}>{t("cancel")}</Button></div>
    </form>
  );
}

const ACTIVITIES = ["running", "cycling", "cricket", "football", "hiking", "beach"] as const;
/** What agents may use about the person: only what is chosen here. */
function Knows({ profile, saved, reload }: { profile: Profile; saved: Place[]; reload: () => Promise<void> }) {
  const { t } = useApp();
  const [error, setError] = useState("");
  const put = async (p: Profile | null) => {
    try { setError(""); await own(p ? "PUT" : "DELETE", "/agents/profile", p ?? undefined); await reload(); } catch (e) { setError(e instanceof ApiError ? e.message : String(e)); }
  };
  const entry = (p: Place): Profile["places"][number] => ({ name: p.name, latitude: Number(p.latitude.toFixed(3)), longitude: Number(p.longitude.toFixed(3)), timezone: p.timezone, countryCode: p.countryCode, state: p.state, district: p.district, label: p.name.slice(0, 40) });
  const rename = (i: number, label: string) => { const clean = label.trim().slice(0, 40); if (clean !== (profile.places[i].label ?? "")) void put({ ...profile, places: profile.places.map((p, k) => (k === i ? { ...p, label: clean || undefined } : p)) }); };
  return (
    <Card title={t("agentsKnow")}>
      <p className="text-sm text-muted">{t("agentsKnowHint")}</p>
      {error && <p role="alert" className="mt-2 text-sm">{error}</p>}
      <fieldset className="mt-3"><legend className="text-sm">{t("myActivities")}</legend><div className="mt-2 flex flex-wrap gap-2">{ACTIVITIES.map((a) => { const has = profile.activities.includes(a); return (
        <button key={a} type="button" aria-pressed={has} onClick={() => void put({ ...profile, activities: has ? profile.activities.filter((x) => x !== a) : [...profile.activities, a].slice(-5) })}
          className={`min-h-9 rounded-full border px-3 text-sm ${has ? "border-accent bg-accent-soft font-medium text-accent" : "border-line text-muted hover:text-ink"}`}>{t(`activity_${a}`)}</button>); })}</div></fieldset>
      <div className="mt-3"><Toggle label={t("sharePlaces")} hint={t("sharePlacesHint")} checked={profile.places.length > 0} onChange={(v) => { if (!v) void put({ ...profile, places: [] }); else if (saved.length) void put({ ...profile, places: saved.map(entry) }); else setError(t("nothingSaved")); }} />
        {profile.places.length > 0 && <ul className="mt-1 space-y-2">{profile.places.map((p, i) => <li key={`${p.latitude},${p.longitude}`} className="flex items-center gap-3 text-sm"><span className="min-w-0 flex-1 truncate">{p.name}</span><input aria-label={`${t("placeLabel")}: ${p.name}`} placeholder={t("placeLabel")} defaultValue={p.label} maxLength={40} onBlur={(e) => rename(i, e.target.value)} className={`${inputClass} max-w-40`} /></li>)}</ul>}</div>
      {(profile.places.length > 0 || profile.activities.length > 0) && <Button className="mt-3" onClick={() => void put(null)}><Trash2 className="size-4" aria-hidden />{t("clearProfile")}</Button>}
    </Card>
  );
}
