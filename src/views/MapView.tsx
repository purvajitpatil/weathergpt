import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { Bell, Bot, CalendarDays, ChevronDown, Globe, Layers, Pause, Play, Scale, Star, X } from "lucide-react";
import { conditionText } from "../../shared/i18n/conditions";
import { at } from "../lib/api";
import { nowAt } from "../lib/format";
import { colourOf, isGrid, LAYERS, LOOKS, type Layer } from "../lib/mapLayers";
import { choosePlace, samePlace, toggleSaved, toPlace, type Place } from "../lib/store";
import type { AlertOutline, Hazards, MapGrid, MapLayersResponse, WeatherPayload } from "../lib/types";
import { useApi } from "../lib/useApi";
import type { Bounds, MapPoint, Tiles } from "../components/WorldMap";
import { Button, Choice, IconButton, Loader, Notice, Spinner, Status, useApp, WeatherIcon } from "../components/ui";
import { stillActive } from "../components/Warnings";
import { HourStrip, isNight, upcoming } from "./Overview";

const WorldMap = lazy(() => import("../components/WorldMap"));
type Pick = { latitude: number; longitude: number; eventId?: string };
/** Whole degrees outwards, so small moves reuse the same answer. */
function box(b: Bounds): string {
  const width = b.east - b.west;
  const step = width > 60 ? 10 : width > 15 ? 2 : width > 3 ? 0.5 : 0.1;
  const lo = (v: number) => Math.floor(v / step) * step;
  const hi = (v: number) => Math.ceil(v / step) * step;
  const n = (v: number) => Number(v.toFixed(2));
  return `west=${n(Math.max(-540, lo(b.west)))}&south=${n(Math.max(-85, lo(b.south)))}&east=${n(Math.min(540, hi(b.east)))}&north=${n(Math.min(85, hi(b.north)))}`;
}

export function MapView({ place, start, dark, ask, go, compare }: { place: Place | null; start: Layer; dark: boolean; ask: (q: string) => void; go: (v: string) => void; compare: (p: Place) => void }) {
  const { t, f, s } = useApp();
  const [layer, setLayer] = useState<Layer>(start);
  const [globe, setGlobe] = useState(false);
  const [menu, setMenu] = useState(false);
  const [info, setInfo] = useState(true);
  const [bounds, setBounds] = useState<Bounds | null>(null);
  const [area, setArea] = useState("");
  const [pick, setPick] = useState<Pick | null>(null);
  const [failed, setFailed] = useState(false);
  const [tileError, setTileError] = useState(false);
  const [frame, setFrame] = useState(-1);
  const [playing, setPlaying] = useState(false);
  const [satellite, setSatellite] = useState("viirs-true-colour");
  const [center, setCenter] = useState(() => (place ? { latitude: place.latitude, longitude: place.longitude, zoom: start === "radar" ? 5 : 4.5 } : { latitude: 20, longitude: 20, zoom: 1.6 }));

  // A place chosen in the search box above the map.
  const seen = useRef(place);
  useEffect(() => {
    if (!place || place === seen.current) return;
    seen.current = place;
    setCenter({ latitude: place.latitude, longitude: place.longitude, zoom: 7 });
    setPick(place);
  }, [place]);
  useEffect(() => { setTileError(false); setPlaying(false); }, [layer, satellite]);
  useEffect(() => {
    if (!bounds) return;
    const timer = setTimeout(() => setArea(box(bounds)), 500);
    return () => clearTimeout(timer);
  }, [bounds]);

  const grid = useApi<MapGrid>(isGrid(layer) && area ? `/map/grid?${area}&layer=${layer === "airQuality" ? "air" : "weather"}` : null, 20);
  const tiles = useApi<MapLayersResponse>(layer === "radar" || layer === "satellite" ? "/map/layers" : null, 5);
  const outlines = useApi<AlertOutline[]>(layer === "warnings" ? "/alerts/outlines" : null, 10);
  const events = useApi<Hazards>(layer === "events" ? "/hazards" : null, 15);

  const frames = tiles.data?.radar.frames ?? [];
  const shown = frames[frame] ?? frames[frames.length - 1];
  useEffect(() => {
    if (!playing || frames.length < 2) return;
    const timer = setInterval(() => setFrame((i) => ((i < 0 ? frames.length - 1 : i) + 1) % frames.length), 700);
    return () => clearInterval(timer);
  }, [playing, frames.length]);
  const picture = tiles.data?.satellite.find((x) => x.id === satellite);
  const overlay: Tiles | null = layer === "radar" && shown ? { url: shown.tileUrlTemplate, size: 256, maxZoom: tiles.data!.radar.maxZoom, opacity: 0.75 }
    : layer === "satellite" && picture?.available ? { url: picture.tileUrlTemplate, size: 256, maxZoom: picture.maxZoom, opacity: 0.9 } : null;

  const points = useMemo<MapPoint[]>(() => {
    if (!isGrid(layer) || !grid.data) return [];
    const look = LOOKS[layer];
    return grid.data.points.flatMap((p) => {
      const v = look.value(p);
      if (v === undefined) return [];
      const c = colourOf(layer, v);
      return [{ latitude: p.latitude, longitude: p.longitude, label: look.show(v, f, s).replace(/ ?(mm|in|%)$/, ""), fill: c.fill, text: c.text, direction: layer === "wind" && p.windDirectionDeg !== undefined ? (p.windDirectionDeg + 180) % 360 : undefined }];
    });
    // `f` is rebuilt on every render from `s`.
  }, [grid.data, layer, s]);
  const active = useMemo(() => outlines.data?.filter((o) => Date.parse(o.expiresAt) > Date.now()), [outlines.data]);
  const saved = useMemo(() => [...(place ? [place] : []), ...s.saved.filter((p) => !samePlace(p, place))], [place, s.saved]);
  const event = events.data?.events.find((e) => e.id === pick?.eventId);

  const current = isGrid(layer) ? grid : layer === "radar" || layer === "satellite" ? tiles : layer === "warnings" ? outlines : layer === "events" ? events : null;
  const state = isGrid(layer) ? grid.data?.dataStatus : layer === "radar" ? tiles.data?.radar.dataStatus : layer === "satellite" ? (picture?.dataStatus === "LIVE" && (picture.ageHours ?? 99) > 1 ? undefined : picture?.dataStatus) : layer === "events" ? events.data?.dataStatus : layer === "warnings" && outlines.data ? "LIVE" : undefined;

  return (
    <div className="relative h-[calc(100dvh-8.5rem)] min-h-[26rem] overflow-hidden rounded-3xl border border-line bg-raised lg:h-[calc(100dvh-6rem)]">
      {failed ? <div className="p-6 pt-20"><Notice kind="warning">{t("mapFailed")}</Notice></div> : (
        <Suspense fallback={<div className="p-6 pt-20"><Spinner label={t("loading")} /></div>}>
          <WorldMap label={t("map")} dark={dark} center={center} globe={globe} tiles={overlay} points={points} outlines={active} events={layer === "events" ? events.data?.events : undefined} places={saved} selected={pick}
            onMove={setBounds} onPick={setPick} onTileError={() => setTileError(true)} onFailed={() => setFailed(true)} />
        </Suspense>
      )}

      <div className="pointer-events-none absolute inset-x-3 top-3 flex flex-wrap items-start gap-2 [&>*]:pointer-events-auto">
        <div className="relative">
          <Button onClick={() => setMenu(!menu)} aria-expanded={menu} aria-haspopup="true"><Layers className="size-4" aria-hidden />{t(`layer_${layer}`)}<ChevronDown className="size-4" aria-hidden /></Button>
          {menu && (
            <div role="group" aria-label={t("layers")} className="absolute top-full z-20 mt-2 max-h-[60vh] w-56 overflow-auto rounded-2xl border border-line bg-surface p-1 shadow-xl left-0">
              {LAYERS.map((l) => <button key={l} type="button" aria-pressed={l === layer} onClick={() => { setLayer(l); setMenu(false); setInfo(true); }} className={`flex min-h-10 w-full items-center rounded-xl px-3 text-left text-sm hover:bg-raised ${l === layer ? "bg-raised font-medium" : ""}`}>{t(`layer_${l}`)}</button>)}
            </div>
          )}
        </div>
        <IconButton label={t(globe ? "flatMap" : "globe")} aria-pressed={globe} onClick={() => setGlobe(!globe)} className={`border border-line ${globe ? "bg-accent text-on-accent hover:bg-accent" : "bg-surface"}`}><Globe className="size-5" aria-hidden /></IconButton>
      </div>

      {layer !== "none" && !(pick && window.innerWidth < 640) && (
        <aside aria-label={t("aboutLayer")} data-testid="layer-info" className="absolute bottom-12 left-3 max-h-[45%] sm:bottom-3 w-[min(20rem,calc(100%-4.5rem))] overflow-auto rounded-2xl border border-line bg-surface p-3 text-xs shadow-lg">
          <button type="button" onClick={() => setInfo(!info)} aria-expanded={info} className="flex w-full items-center justify-between gap-2 text-left"><strong className="text-sm font-semibold">{t(`layer_${layer}`)}</strong><span className="flex items-center gap-1"><Status state={state} savedAt={current?.savedAt} /><ChevronDown className={`size-4 ${info ? "" : "rotate-180"}`} aria-hidden /></span></button>
          {layer === "radar" && frames.length > 0 && (
            <div className="mt-2 flex items-center gap-2">
              <IconButton label={t(playing ? "pause" : "play")} onClick={() => setPlaying(!playing)}>{playing ? <Pause className="size-4" aria-hidden /> : <Play className="size-4" aria-hidden />}</IconButton>
              <input type="range" min={0} max={frames.length - 1} value={frame < 0 ? frames.length - 1 : frame} onChange={(e) => { setPlaying(false); setFrame(Number(e.target.value)); }} aria-label={t("radarTime")} aria-valuetext={shown && f.moment(shown.isoTime, place?.timezone)} className="min-w-0 flex-1 accent-[var(--accent)]" />
            </div>
          )}
          {info && (
            <div className="mt-2 space-y-2 text-muted">
              {current && !current.data && (current.loading || !area ? <p role="status">{t("loading")}</p> : current.error && <p role="alert">{t("unavailable")}. {current.error.message}</p>)}
              {tileError && <p role="alert">{t("tilesFailed")}</p>}
              {isGrid(layer) && <>
                <div aria-hidden><div className="h-2 rounded-full" style={{ background: `linear-gradient(to right, ${LOOKS[layer].stops.map(([, c]) => c).join(", ")})` }} />
                  <div className="mt-1 flex justify-between text-ink">{LOOKS[layer].stops.map(([v]) => <span key={v}>{LOOKS[layer].show(v, f, s).replace(/[^\d.,-]+$/, "")}</span>)}</div></div>
                <p>{LOOKS[layer].unit(f, s)} · {t("gridNote")}</p>
                {grid.data && <p>{t("source")}: {grid.data.sources.join(", ") || t("none")}. {grid.data.validTime && `${t("validAt")} ${f.moment(grid.data.validTime, place?.timezone)}.`} {t("updated")} {f.ago(grid.data.retrievedAt)}. {t("wholeWorld")}</p>}
              </>}
              {layer === "radar" && tiles.data && <>
                {shown && <p className="text-ink">{t("radarPicture")}: <strong data-testid="radar-time">{f.moment(shown.isoTime, place?.timezone)}</strong> ({f.ago(shown.isoTime)})</p>}
                {!tiles.data.radar.available && <p role="alert">{t("unavailable")}. {tiles.data.radar.message}</p>}
                <p>{t("radarColours")}</p><p>{t("coverage")}: {tiles.data.radar.coverage}</p>
                <p>{t("source")}: <a className="underline" href={tiles.data.radar.attributionUrl} target="_blank" rel="noreferrer">RainViewer</a>. {tiles.data.radar.terms}</p>
              </>}
              {layer === "satellite" && tiles.data && <>
                <select aria-label={t("satellitePicture")} value={satellite} onChange={(e) => setSatellite(e.target.value)} className="min-h-10 w-full rounded-lg border border-line bg-surface px-2 text-sm text-ink">{tiles.data.satellite.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}</select>
                {picture?.imageTime ? <p className="text-ink">{t("pictureTaken")}: <strong>{picture.kind === "daily" ? f.date(picture.imageTime.slice(0, 10)) : f.moment(picture.imageTime, place?.timezone)}</strong> ({f.ago(picture.imageTime)})</p> : <p role="alert">{t("unavailable")}</p>}
                {picture && <p>{picture.description} {t("coverage")}: {picture.coverage}. {t("resolution")}: {picture.resolution}. {t("source")}: {picture.attribution}.</p>}
              </>}
              {layer === "warnings" && active && <><p>{t("severity_yellow")} · {t("severity_orange")} · {t("severity_red")}</p><p>{t("outlinesNote", { count: String(active.length) })}</p></>}
              {layer === "events" && events.data && <><p>{t("eventsNote")}</p><p>{t("source")}: <a className="underline" href={events.data.provenance.sourceUrl} target="_blank" rel="noreferrer">{events.data.provenance.sourceLabel}</a> ({f.ago(events.data.provenance.retrievedAt)})</p></>}
            </div>
          )}
        </aside>
      )}
      {pick && <Detail key={`${pick.latitude},${pick.longitude}`} pick={pick} event={event} close={() => setPick(null)} ask={ask} go={go} compare={compare} />}
    </div>
  );
}

/** What the weather is at the point that was clicked. */
function Detail({ pick, event, close, ask, go, compare }: { pick: Pick; event?: Hazards["events"][number]; close: () => void; ask: (q: string) => void; go: (v: string) => void; compare: (p: Place) => void }) {
  const { t, f, s } = useApp();
  const weather = useApi<WeatherPayload>(`/weather?${at(pick)}`);
  return (
    <aside aria-label={t("placeDetails")} data-testid="place-panel" className="absolute inset-x-3 bottom-3 max-h-[70%] overflow-auto rounded-2xl border border-line bg-surface p-4 shadow-xl sm:bottom-auto sm:left-auto sm:right-3 sm:top-16 sm:w-80">
      <IconButton label={t("close")} onClick={close} className="absolute right-2 top-2"><X className="size-4" aria-hidden /></IconButton>
      {event && <div className="mb-3 mr-10 text-sm"><p className="text-xs font-medium text-muted">{t("disasterEvents")}</p><p className="font-medium">{event.title}</p>{event.severityText && <p className="text-xs text-muted">{event.severityText}</p>}{event.url && /^https:/.test(event.url) && <a className="text-xs text-accent underline" href={event.url} target="_blank" rel="noreferrer">{t("openOriginal")}</a>}</div>}
      <Loader from={weather}>{(d) => {
        const place = toPlace(d.location);
        const { current: c } = d;
        const hours = upcoming(d);
        const offset = d.forecast?.utcOffsetSeconds ?? c?.utcOffsetSeconds;
        const saved = s.saved.some((p) => samePlace(p, place));
        const open = (view: string) => { choosePlace(place); go(view); };
        const alerts = d.alerts.filter(stillActive);
        return (
          <>
            <h2 className="mr-10 truncate font-semibold">{place.name}</h2>
            <p className="mr-10 truncate text-xs text-muted">{[place.state !== place.name && place.state, place.country].filter(Boolean).join(", ")}{offset !== undefined && ` · ${f.time(nowAt(offset), offset)}`}</p>
            <div className="my-3 flex items-center gap-3"><WeatherIcon code={c?.weatherCode} night={c ? isNight(c.timestamp, d.forecast?.daily[0]) : false} className="size-9" /><span className="text-3xl font-light">{f.temp(c?.temperatureC)}</span>
              <span className="text-sm">{c ? conditionText(c.weatherCode, s.lang) ?? c.weatherText : t("unavailable")}{c?.feelsLikeC !== undefined && <span className="block text-xs text-muted">{t("feelsLike")} {f.temp(c.feelsLikeC)}</span>}</span></div>
            {alerts.length > 0 && <button type="button" onClick={() => open("alerts")} className="mb-3 flex w-full items-center gap-2 rounded-xl bg-critical-soft p-2 text-left text-xs"><Bell className="size-4 shrink-0" aria-hidden /><span className="line-clamp-2">{alerts[0].title}</span></button>}
            <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs">{([[t("rainChance"), f.percent(hours[0]?.precipitationProbability)], [t("wind"), f.wind(c?.windSpeedKmh)], [t("humidity"), f.percent(c?.humidityPercent)], ["US AQI", f.num(d.aqi?.usAqi)]]).map(([k, v]) => <div key={k} className="flex justify-between gap-2"><dt className="text-muted">{k}</dt><dd>{v}</dd></div>)}</dl>
            {hours.length > 0 && <div className="mt-2"><HourStrip hours={hours.slice(0, 8)} days={d.forecast!.daily} offset={offset} /></div>}
            <div className="mt-3 flex flex-wrap gap-2">
              <Button kind="primary" onClick={() => open("overview")}><CalendarDays className="size-4" aria-hidden />{t("openForecast")}</Button>
              <IconButton label={t(saved ? "removeSaved" : "save")} aria-pressed={saved} onClick={() => toggleSaved(place)} className="border border-line"><Star className={`size-4 ${saved ? "fill-[var(--series-4)] text-[var(--series-4)]" : ""}`} aria-hidden /></IconButton>
              <IconButton label={t("compare")} onClick={() => compare(place)} className="border border-line"><Scale className="size-4" aria-hidden /></IconButton>
              <IconButton label={t("askAi")} onClick={() => { choosePlace(place); ask(t("q_rain")); }} className="border border-line"><Bot className="size-4" aria-hidden /></IconButton>
            </div>
            <div className="mt-3 flex items-center gap-2"><Status state={d.componentStatus.current} savedAt={weather.savedAt} /><span className="text-xs text-muted">{t("modelEstimate")}</span></div>
          </>
        );
      }}</Loader>
    </aside>
  );
}
