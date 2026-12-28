import { useEffect, useState } from "react";
import { House, Trash2 } from "lucide-react";
import { conditionText } from "../../shared/i18n/conditions";
import { ApiError, at } from "../lib/api";
import { choosePlace, samePlace, toggleSaved, update, type Place } from "../lib/store";
import type { WeatherPayload } from "../lib/types";
import { useApi } from "../lib/useApi";
import { stillActive } from "../components/Warnings";
import { PlaceSearch } from "../components/PlaceSearch";
import { Button, Card, IconButton, Status, useApp, WeatherIcon } from "../components/ui";

/** Places are asked one after another, so a long list does not hit the server all at once. */
function PlaceRow({ place, turn, open }: { place: Place; turn: number; open: () => void }) {
  const { t, f, s } = useApp();
  const [on, setOn] = useState(turn === 0);
  useEffect(() => { const timer = setTimeout(() => setOn(true), turn * 400); return () => clearTimeout(timer); }, [turn]);
  const weather = useApi<WeatherPayload>(on ? `/weather?${at(place)}` : null, 15);
  const c = weather.data?.current;
  const alerts = weather.data?.alerts.filter(stillActive).length ?? 0;
  const main = samePlace(place, s.defaultPlace);
  return (
    <li className="rounded-2xl border border-line bg-surface p-4">
      <button type="button" onClick={open} className="flex min-h-12 w-full items-center gap-4 text-left">
        <WeatherIcon code={c?.weatherCode} night={c?.isDay === false} className="size-9 shrink-0" />
        <span className="min-w-0 flex-1"><span className="flex items-center gap-1.5 font-medium"><span className="truncate">{place.name}</span>{main && <House className="size-3.5 shrink-0 text-accent" aria-label={t("isDefault")} />}</span>
          <span className="block truncate text-xs text-muted">{c ? conditionText(c.weatherCode, s.lang) ?? place.fullLabel : weather.error instanceof ApiError ? t("unavailable") : t("loading")}</span>
          {alerts > 0 && <span className="mt-0.5 block text-xs font-medium text-critical">{t("officialWarnings")}: {alerts}</span>}</span>
        <span className="text-3xl font-light tabular-nums">{f.temp(c?.temperatureC)}</span>
      </button>
      <div className="mt-2 flex items-center gap-1"><Status state={weather.data?.componentStatus.current} savedAt={weather.savedAt} /><span className="flex-1" />
        <Button kind="quiet" aria-pressed={main} onClick={() => update({ defaultPlace: main ? null : place })}>{t(main ? "isDefault" : "makeDefault")}</Button>
        <IconButton label={`${t("remove")}: ${place.name}`} onClick={() => toggleSaved(place)}><Trash2 className="size-4" aria-hidden /></IconButton></div>
    </li>
  );
}

export function Places({ go }: { go: (v: string) => void }) {
  const { t, s } = useApp();
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold tracking-tight">{t("savedPlaces")}</h1>
      <Card><PlaceSearch placeholder={t("addPlace")} onPick={(p) => { if (!s.saved.some((x) => samePlace(x, p))) toggleSaved(p); }} /></Card>
      {s.saved.length === 0 ? <p className="text-sm text-muted">{t("nothingSaved")}</p>
        : <ul className="grid gap-3 sm:grid-cols-2">{s.saved.map((p, i) => <PlaceRow key={p.fullLabel} place={p} turn={i} open={() => { choosePlace(p); go("overview"); }} />)}</ul>}
    </div>
  );
}
