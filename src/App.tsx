import { lazy, Suspense, useEffect, useState } from "react";
import { Activity, Bell, Bot, CalendarDays, ChartSpline, CloudSun, History as HistoryIcon, Info, LocateFixed, Map as MapIcon, Route, Scale, Settings as SettingsIcon, Sparkles, Sprout, Star, WifiOff, Wind } from "lucide-react";
import { DeviceNotice, LocationPrompt } from "./components/LocationHelp";
import { PlaceSearch } from "./components/PlaceSearch";
import { MobileNav, type NavPage } from "./components/MobileNav";
import { IconButton, Spinner, useApp, WeatherIcon } from "./components/ui";
import { loadLanguage } from "./lib/i18n";
import { choosePlace, type Place } from "./lib/store";
import { useAlertChanges, useDark, useOnline, useRoute } from "./lib/hooks";
import { useDevicePlace } from "./lib/usePlace";
import { Overview, WorldNow } from "./views/Overview";
import { Forecast } from "./views/Forecast";
import { Alerts } from "./views/Alerts";
import { Air } from "./views/Air";
import { History } from "./views/History";

const MapView = lazy(() => import("./views/MapView").then((m) => ({ default: m.MapView })));
const Assistant = lazy(() => import("./views/Assistant").then((m) => ({ default: m.Assistant })));
const plan = () => import("./views/Plan");
const Trip = lazy(() => plan().then((m) => ({ default: m.Trip })));
const Farm = lazy(() => plan().then((m) => ({ default: m.Farm })));
const Activities = lazy(() => plan().then((m) => ({ default: m.Activities })));
const Compare = lazy(() => plan().then((m) => ({ default: m.Compare })));
const loadAgents = () => import("./views/Agents");
const Agents = lazy(() => loadAgents().then((m) => ({ default: m.Agents })));
const loadIntelligence = () => import("./views/Intelligence");
const Intelligence = lazy(() => loadIntelligence().then((m) => ({ default: m.Intelligence })));
const loadPlaces = () => import("./views/Places");
const Places = lazy(() => loadPlaces().then((m) => ({ default: m.Places })));
const loadSettingsView = () => import("./views/SettingsView");
const SettingsView = lazy(() => loadSettingsView().then((m) => ({ default: m.SettingsView })));

interface Page extends NavPage { needsPlace?: boolean }
const PAGES: Page[] = [
  { id: "overview", label: "overview", icon: CloudSun, needsPlace: true },
  { id: "assistant", label: "assistant", icon: Sparkles },
  { id: "map", label: "worldMap", icon: MapIcon },
  { id: "forecast", label: "forecast", icon: CalendarDays, needsPlace: true },
  { id: "intelligence", label: "intelligence", icon: ChartSpline, needsPlace: true, load: loadIntelligence },
  { id: "agents", label: "myAgents", icon: Bot, load: loadAgents },
  { id: "alerts", label: "alerts", icon: Bell },
  { id: "places", label: "savedPlaces", icon: Star, load: loadPlaces },
  { id: "settings", label: "settings", icon: SettingsIcon, load: loadSettingsView },
];
/** Tools that belong to Intelligence. Each keeps its own address, so old links go on working. */
const TOOLS: Page[] = [
  { id: "intelligence", label: "riskTitle", icon: ChartSpline, needsPlace: true },
  { id: "air", label: "airQuality", icon: Wind, needsPlace: true },
  { id: "trip", label: "trip", icon: Route },
  { id: "outdoor", label: "outdoor", icon: Activity, needsPlace: true },
  { id: "farm", label: "farm", icon: Sprout, needsPlace: true },
  { id: "compare", label: "compare", icon: Scale },
  { id: "history", label: "history", icon: HistoryIcon, needsPlace: true },
];
const RADAR: Page = { id: "radar", label: "radar", icon: MapIcon };
const ALL = [...PAGES, ...TOOLS.slice(1), RADAR];
const TABS = ["overview", "assistant", "map", "forecast"];
const sectionOf = (route: string) => (TOOLS.some((p) => p.id === route) ? "intelligence" : route === "radar" ? "map" : route);

export default function App() {
  const { t, s } = useApp();
  const [route, go] = useRoute(ALL.map((p) => p.id));
  const dark = useDark(s.theme);
  const online = useOnline();
  const changed = useAlertChanges();
  const device = useDevicePlace();
  const [question, setQuestion] = useState<string | null>(null);
  const [comparing, setComparing] = useState<Place[]>([]);
  const page = ALL.find((p) => p.id === route)!;
  const section = sectionOf(route);
  const { place } = s;

  useEffect(() => { document.documentElement.lang = s.lang; void loadLanguage(s.lang); }, [s.lang]);
  useEffect(() => { document.title = `${place && page.needsPlace ? `${place.name} · ` : ""}${t(page.label)} · WeatherGPT`; });
  const ask = (q: string) => { setQuestion(q); go("assistant"); };
  const compare = (p: Place) => { setComparing((l) => (l.some((x) => x.fullLabel === p.fullLabel) ? l : [...l, p].slice(-5))); go("compare"); };

  const link = (p: Page, className: string) => (
    <a key={p.id} href={`#/${p.id}`} aria-current={p.id === section ? "page" : undefined} className={className}><p.icon className="size-5 shrink-0" aria-hidden /><span className="truncate">{t(p.label)}</span></a>
  );
  const side = (p: Page) => link(p, `flex min-h-11 items-center gap-3 rounded-2xl px-3 text-[15px] font-medium ${p.id === section ? "bg-accent text-on-accent" : "text-muted hover:bg-raised hover:text-ink"}`);

  return (
    <div className="min-h-dvh lg:pl-60">
      <a href="#main" onClick={(e) => { e.preventDefault(); document.getElementById("main")?.focus(); }} className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-lg focus:bg-surface focus:p-3">{t("skip")}</a>
      <aside className="fixed inset-y-0 left-0 hidden w-60 flex-col gap-1 overflow-y-auto bg-surface p-4 lg:flex">
        <p className="flex items-center gap-2.5 px-2 pb-5 pt-2 text-lg font-bold tracking-tight"><WeatherIcon code={2} className="size-8" />WeatherGPT</p>
        <nav aria-label={t("mainMenu")} className="flex flex-1 flex-col gap-1">{PAGES.map(side)}</nav>
      </aside>

      <header className="app-bar sticky top-0 z-30 bg-page">
        <div className="mx-auto flex max-w-7xl items-center gap-2 px-4 py-2.5 sm:px-6 lg:px-8">
          <div className="min-w-0 flex-1 sm:max-w-md"><PlaceSearch onPick={(p) => { choosePlace(p); if (["trip", "compare", "settings", "agents", "places"].includes(route)) go("overview"); }} onDevice={() => void device.ask(true)} placeholder={place ? `${place.name} – ${t("searchPlaces")}` : undefined} /></div>
          <IconButton label={t("useMyLocation")} disabled={device.state.step === "asking"} onClick={() => void device.ask(true)}><LocateFixed className={`size-5 ${device.state.step === "asking" ? "animate-pulse" : ""} ${place?.device ? "text-accent" : ""}`} aria-hidden /></IconButton>
          <a href="#/settings" aria-label={t("settings")} title={t("settings")} className="ml-auto grid size-10 shrink-0 place-items-center rounded-full hover:bg-raised"><SettingsIcon className="size-5" aria-hidden /></a>
        </div>
      </header>

      <main id="main" tabIndex={-1} className="mx-auto max-w-7xl space-y-4 px-4 pb-28 pt-2 outline-none sm:px-6 lg:px-8 lg:pb-10">
        {!online && <p role="status" data-testid="offline" className="flex items-center gap-2 rounded-xl bg-warning-soft p-3 text-sm"><WifiOff className="size-4 shrink-0" aria-hidden />{t("offlineNote")}</p>}
        {place && <DeviceNotice device={device} />}
        {section === "intelligence" && <nav aria-label={t("intelligence")} className="no-scrollbar -mx-4 flex gap-1 overflow-x-auto px-4 sm:mx-0 sm:px-0">{TOOLS.map((p) => (
          <a key={p.id} href={`#/${p.id}`} aria-current={p.id === route ? "page" : undefined} className={`flex min-h-9 shrink-0 items-center rounded-full px-3.5 text-sm ${p.id === route ? "bg-ink font-medium text-page" : "text-muted hover:bg-raised hover:text-ink"}`}>{t(p.label)}</a>))}</nav>}
        <Suspense fallback={<Spinner label={t("loading")} />}>
          {page.needsPlace && !place ? <><LocationPrompt device={device} /><WorldNow /></>
            : route === "overview" ? <Overview key={place!.fullLabel} place={place!} dark={dark} changed={changed} ask={ask} go={go} />
            : route === "forecast" ? <Forecast key={place!.fullLabel} place={place!} />
            : route === "map" ? <MapView key="map" start="temperature" place={place} dark={dark} ask={ask} go={go} compare={compare} />
            : route === "radar" ? <MapView key="radar" start="radar" place={place} dark={dark} ask={ask} go={go} compare={compare} />
            : route === "air" ? <Air place={place!} />
            : route === "alerts" ? <Alerts key={place?.fullLabel} place={place} changed={changed} />
            : route === "history" ? <History place={place!} />
            : route === "assistant" ? <Assistant place={place} question={question} done={() => setQuestion(null)} />
            : route === "trip" ? <Trip place={place} dark={dark} />
            : route === "intelligence" ? <Intelligence key={place!.fullLabel} place={place!} />
            : route === "agents" ? <Agents place={place} ask={ask} />
            : route === "places" ? <Places go={go} />
            : route === "farm" ? <Farm key={place!.fullLabel} place={place!} />
            : route === "outdoor" ? <Activities place={place!} />
            : route === "compare" ? <Compare places={comparing} setPlaces={setComparing} />
            : <SettingsView place={place} />}
        </Suspense>
        <p className="flex items-start gap-2 pt-2 text-xs text-muted"><Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />{t("safetyNote")}</p>
      </main>

      <MobileNav pages={PAGES} tools={TOOLS.slice(1)} tabs={TABS} section={section} route={route} />
    </div>
  );
}
