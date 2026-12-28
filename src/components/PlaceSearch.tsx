/** Finds a place anywhere. Several places with the same name are all listed; none is picked for the person. */
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { Clock, LoaderCircle, LocateFixed, MapPin, Search, Star, X } from "lucide-react";
import { ApiError, get } from "../lib/api";
import { toPlace, useSettings, type Place } from "../lib/store";
import type { ResolvedLocation } from "../lib/types";
import { useApp } from "./ui";

interface Props { onPick: (p: Place) => void; onDevice?: () => void; autoFocus?: boolean; placeholder?: string; value?: string; clearOnPick?: boolean }

export function PlaceSearch({ onPick, onDevice, autoFocus, placeholder, value = "", clearOnPick = true }: Props) {
  const { t } = useApp();
  const { saved, recent, lang } = useSettings();
  const [text, setText] = useState(value);
  const [open, setOpen] = useState(false);
  const [found, setFound] = useState<{ for: string; list: Place[]; error?: string } | null>(null);
  const [active, setActive] = useState(-1);
  const [hint, setHint] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const id = useId();
  const query = text.trim();
  const typed = query.length >= 2 && query !== value;

  useEffect(() => setText(value), [value]);
  useEffect(() => {
    setActive(-1); setHint("");
    if (!typed) return setFound(null);
    const stop = new AbortController();
    const timer = setTimeout(() => {
      get<ResolvedLocation[]>(`/locations/search?q=${encodeURIComponent(query)}&lang=${lang}`, stop.signal).then(
        ({ data }) => setFound({ for: query, list: data.map(toPlace) }),
        (e) => { if (!stop.signal.aborted) setFound({ for: query, list: [], error: e instanceof ApiError ? e.message : String(e) }); },
      );
    }, 300);
    return () => { clearTimeout(timer); stop.abort(); };
  }, [query, typed, lang]);
  useEffect(() => {
    const away = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, []);

  const list = typed ? found?.list ?? [] : [...saved, ...recent.filter((r) => !saved.some((s) => s.fullLabel === r.fullLabel))].slice(0, 8);
  const waiting = typed && found?.for !== query;
  const pick = (p: Place) => { onPick(p); setOpen(false); setText(clearOnPick ? "" : p.fullLabel); };
  const keys = (e: KeyboardEvent) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault(); setOpen(true);
      if (list.length) setActive((a) => (a + (e.key === "ArrowDown" ? 1 : -1) + list.length) % list.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      if (active >= 0 && list[active]) pick(list[active]);
      else if (typed && !waiting && list.length === 1) pick(list[0]);
      else if (typed && list.length > 1) { setOpen(true); setHint(t("chooseOne")); }
    } else if (e.key === "Escape") setOpen(false);
  };

  return (
    <div ref={box} className="on-page relative w-full">
      <div className="flex on-page min-h-12 items-center gap-2 rounded-full border border-line bg-surface pl-4 pr-1 focus-within:ring-2 focus-within:ring-accent">
        {waiting ? <LoaderCircle className="size-4 shrink-0 animate-spin text-muted" aria-hidden /> : <Search className="size-4 shrink-0 text-muted" aria-hidden />}
        <input role="combobox" aria-expanded={open} aria-controls={`${id}l`} aria-autocomplete="list" aria-activedescendant={active >= 0 ? `${id}${active}` : undefined}
          aria-label={placeholder ?? t("searchPlaces")} placeholder={placeholder ?? t("searchPlaces")} value={text} autoFocus={autoFocus} autoComplete="off" spellCheck={false} enterKeyHint="search"
          onChange={(e) => { setText(e.target.value); setOpen(true); }} onFocus={() => setOpen(true)} onKeyDown={keys}
          className="min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted sm:text-sm" />
        {text && <button type="button" aria-label={t("clear")} onClick={() => setText("")} className="grid size-9 place-items-center rounded-full hover:bg-raised"><X className="size-4" aria-hidden /></button>}
      </div>
      {open && (typed || list.length > 0 || onDevice) && (
        <div className="absolute inset-x-0 top-full z-50 mt-2 max-h-[60vh] overflow-auto rounded-2xl border border-line bg-surface p-1 shadow-xl">
          {onDevice && !typed && (
            <button type="button" onClick={() => { setOpen(false); onDevice(); }} className="flex min-h-11 w-full items-center gap-3 rounded-xl px-3 text-left text-sm text-accent hover:bg-raised"><LocateFixed className="size-4" aria-hidden />{t("useMyLocation")}</button>
          )}
          {hint && <p role="alert" className="px-3 py-2 text-sm font-medium">{hint}</p>}
          <ul id={`${id}l`} role="listbox" aria-label={t("places")}>
            {list.map((p, i) => {
              const [first, ...rest] = p.fullLabel.split(", ");
              const Icon = typed ? MapPin : i < saved.length ? Star : Clock;
              return (
                <li key={`${p.latitude},${p.longitude}`} id={`${id}${i}`} role="option" aria-selected={i === active} onClick={() => pick(p)} onPointerMove={() => setActive(i)}
                  className={`flex min-h-11 cursor-pointer items-center gap-3 rounded-xl px-3 py-1.5 ${i === active ? "bg-raised" : ""}`}>
                  <Icon className="size-4 shrink-0 text-muted" aria-hidden />
                  <span className="min-w-0 text-sm"><span className="block truncate">{first}</span>
                    <span className="block truncate text-xs text-muted">{[p.district !== first && p.district !== p.state ? p.district : null, ...rest].filter(Boolean).join(", ") || `${p.latitude.toFixed(2)}, ${p.longitude.toFixed(2)}`}</span></span>
                </li>
              );
            })}
          </ul>
          {typed && !waiting && list.length === 0 && <p className="px-3 py-3 text-sm text-muted">{found?.error ?? t("noPlaceFound")}</p>}
        </div>
      )}
    </div>
  );
}
