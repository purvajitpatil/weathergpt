import { lazy, Suspense, useEffect, useState } from "react";
import { Activity, Bell, Bot, CalendarDays, CloudSun, Ellipsis, History as HistoryIcon, Info, LocateFixed, Map as MapIcon, Radar, Route, Scale, Settings as SettingsIcon, Sprout, WifiOff, Wind, X, type LucideIcon } from "lucide-react";
import { DeviceNotice, LocationPrompt } from "./components/LocationHelp";
import { PlaceSearch } from "./components/PlaceSearch";
import { Card, IconButton, Spinner, useApp } from "./components/ui";
import { loadLanguage, type Key } from "./lib/i18n";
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
const SettingsView = lazy(() => import("./views/SettingsView").then((m) => ({ default: m.SettingsView })));

interface Page { id: string; label: Key; icon: LucideIcon; needsPlace?: boolean; more?: boolean }
const PAGES: Page[] = [
  { id: "overview", label: "overview", icon: CloudSun, needsPlace: true },
  { id: "forecast", label: "forecast", icon: CalendarDays, needsPlace: true },
  { id: "map", label: "worldMap", icon: MapIcon },
  { id: "radar", label: "radar", icon: Radar },
  { id: "air", label: "airQuality", icon: Wind, needsPlace: true },
  { id: "alerts", label: "alerts", icon: Bell },
  { id: "history", label: "history", icon: HistoryIcon, needsPlace: true },
  { id: "assistant", label: "assistant", icon: Bot },
  { id: "trip", label: "trip", icon: Route, more: true },
  { id: "farm", label: "farm", icon: Sprout, needsPlace: true, more: true },
  { id: "outdoor", label: "outdoor", icon: Activity, needsPlace: true, more: true },
  { id: "compare", label: "compare", icon: Scale, more: true },
  { id: "settings", label: "settings", icon: SettingsIcon, more: true },
];
const TABS = ["overview", "forecast", "map", "assistant"];

export default function App() {
  const { t, s } = useApp();
  const [route, go] = useRoute(PAGES.map((p) => p.id));
  const dark = useDark(s.theme);
  const online = useOnline();
  const changed = useAlertChanges();
  const device = useDevicePlace();
  const [question, setQuestion] = useState<string | null>(null);
  const [comparing, setComparing] = useState<Place[]>([]);
  const [sheet, setSheet] = useState(false);
  const page = PAGES.find((p) => p.id === route)!;
  const { place } = s;

  useEffect(() => { document.documentElement.lang = s.lang; void loadLanguage(s.lang); }, [s.lang]);
  useEffect(() => { document.title = `${place && page.needsPlace ? `${place.name} · ` : ""}${t(page.label)} · WeatherGPT`; setSheet(false); });
  const ask = (q: string) => { setQuestion(q); go("assistant"); };
  const compare = (p: Place) => { setComparing((l) => (l.some((x) => x.fullLabel === p.fullLabel) ? l : [...l, p].slice(-5))); go("compare"); };

  const link = (p: Page, className: string) => (
    <a key={p.id} href={`#/${p.id}`} aria-current={p.id === route ? "page" : undefined} className={className}><p.icon className="size-5 shrink-0" aria-hidden /><span className="truncate">{t(p.label)}</span></a>
  );
  const side = (p: Page) => link(p, `flex min-h-10 items-center gap-3 rounded-xl px-3 text-sm ${p.id === route ? "bg-accent-soft font-medium text-accent" : "text-muted hover:bg-raised hover:text-ink"}`);

  return (
    <div className="min-h-dvh lg:pl-60">
      <a href="#main" onClick={(e) => { e.preventDefault(); document.getElementById("main")?.focus(); }} className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-lg focus:bg-surface focus:p-3">{t("skip")}</a>
      <aside className="fixed inset-y-0 left-0 hidden w-60 flex-col gap-1 overflow-y-auto border-r border-line bg-surface p-3 lg:flex">
        <p className="flex items-center gap-2 px-3 py-3 font-semibold"><CloudSun className="size-6 text-accent" aria-hidden />WeatherGPT</p>
        <nav aria-label={t("mainMenu")} className="flex flex-1 flex-col gap-1">{PAGES.filter((p) => !p.more).map(side)}<div className="my-2 border-t border-line" />{PAGES.filter((p) => p.more).map(side)}</nav>
      </aside>

      <header className="sticky top-0 z-30 border-b border-line bg-page/90 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center gap-2 px-3 py-2.5 sm:px-6">
          <div className="min-w-0 flex-1 sm:max-w-md"><PlaceSearch onPick={(p) => { choosePlace(p); if (["trip", "compare", "settings"].includes(route)) go("overview"); }} onDevice={() => void device.ask(true)} placeholder={place ? `${place.name} – ${t("searchPlaces")}` : undefined} /></div>
          <IconButton label={t("useMyLocation")} disabled={device.state.step === "asking"} onClick={() => void device.ask(true)}><LocateFixed className={`size-5 ${device.state.step === "asking" ? "animate-pulse" : ""} ${place?.device ? "text-accent" : ""}`} aria-hidden /></IconButton>
          <a href="#/settings" aria-label={t("settings")} title={t("settings")} className="ml-auto grid size-10 shrink-0 place-items-center rounded-full hover:bg-raised"><SettingsIcon className="size-5" aria-hidden /></a>
        </div>
      </header>

      <main id="main" tabIndex={-1} className="mx-auto max-w-6xl space-y-4 px-3 pb-28 pt-4 outline-none sm:px-6 lg:pb-8">
        {!online && <p role="status" data-testid="offline" className="flex items-center gap-2 rounded-xl bg-warning-soft p-3 text-sm"><WifiOff className="size-4 shrink-0" aria-hidden />{t("offlineNote")}</p>}
        {place && <DeviceNotice device={device} />}
        <Suspense fallback={<Spinner label={t("loading")} />}>
          {page.needsPlace && !place ? <><LocationPrompt device={device} /><WorldNow /></>
            : route === "overview" ? <Overview key={place!.fullLabel} place={place!} changed={changed} ask={ask} go={go} />
            : route === "forecast" ? <Forecast key={place!.fullLabel} place={place!} />
            : route === "map" ? <MapView key="map" start="temperature" place={place} dark={dark} ask={ask} go={go} compare={compare} />
            : route === "radar" ? <MapView key="radar" start="radar" place={place} dark={dark} ask={ask} go={go} compare={compare} />
            : route === "air" ? <Air place={place!} />
            : route === "alerts" ? <Alerts key={place?.fullLabel} place={place} changed={changed} />
            : route === "history" ? <History place={place!} />
            : route === "assistant" ? <Assistant place={place} question={question} done={() => setQuestion(null)} />
            : route === "trip" ? <Trip place={place} dark={dark} />
            : route === "farm" ? <Farm key={place!.fullLabel} place={place!} />
            : route === "outdoor" ? <Activities place={place!} />
            : route === "compare" ? <Compare places={comparing} setPlaces={setComparing} />
            : <SettingsView place={place} />}
        </Suspense>
        <p className="flex items-start gap-2 pt-2 text-xs text-muted"><Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />{t("safetyNote")}</p>
      </main>

      <nav aria-label={t("mainMenu")} className="fixed inset-x-0 bottom-0 z-40 grid grid-cols-5 border-t border-line bg-surface pb-[env(safe-area-inset-bottom)] lg:hidden">
        {TABS.map((id) => link(PAGES.find((p) => p.id === id)!, `flex min-h-14 min-w-0 flex-col items-center justify-center gap-0.5 px-1 text-[11px] ${id === route ? "font-medium text-accent" : "text-muted"}`))}
        <button type="button" aria-expanded={sheet} onClick={() => setSheet(!sheet)} className={`flex min-h-14 flex-col items-center justify-center gap-0.5 text-[11px] ${TABS.includes(route) ? "text-muted" : "font-medium text-accent"}`}><Ellipsis className="size-5" aria-hidden />{t("more")}</button>
      </nav>
      {sheet && (
        <div className="fixed inset-x-0 bottom-14 z-40 p-3 lg:hidden"><Card title={t("more")} action={<IconButton label={t("close")} onClick={() => setSheet(false)}><X className="size-5" aria-hidden /></IconButton>} className="shadow-2xl"><nav aria-label={t("more")} className="grid grid-cols-2 gap-1">{PAGES.filter((p) => !TABS.includes(p.id)).map(side)}</nav></Card></div>
      )}
    </div>
  );
}
