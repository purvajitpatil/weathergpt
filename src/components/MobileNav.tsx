/** The bar at the bottom of a phone and its "More" panel. The panel keeps its own state, so opening it does not draw the page behind it again. */
import { useEffect, useRef, useState } from "react";
import { LayoutGrid, X, type LucideIcon } from "lucide-react";
import { IconButton, useApp } from "./ui";
import type { Key } from "../lib/i18n";

export interface NavPage { id: string; label: Key; icon: LucideIcon; load?: () => Promise<unknown> }

export function MobileNav({ pages, tools, tabs, section, route }: { pages: NavPage[]; tools: NavPage[]; tabs: string[]; section: string; route: string }) {
  const { t } = useApp();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const rest = pages.filter((p) => !tabs.includes(p.id));

  useEffect(() => setOpen(false), [route]);
  useEffect(() => {
    if (!open) return;
    // The pages behind the panel are fetched while the person is choosing. A failed download is tried again when the page is opened.
    rest.forEach((p) => void p.load?.().catch(() => undefined));
    const key = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpen(false); button.current?.focus(); } };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [open]);

  const tab = "flex min-h-16 min-w-0 flex-col items-center justify-center gap-1 px-0.5 text-[11px] font-medium";
  const pill = (on: boolean) => `grid h-7 w-14 place-items-center rounded-full ${on ? "bg-accent text-on-accent" : ""}`;
  const close = () => setOpen(false);
  return (
    <div className="lg:hidden">
      {open && <>
        <div data-testid="more-backdrop" onClick={close} className="fixed inset-0 z-30 bg-black/55" />
        <div id="more-panel" className="sheet-up fixed inset-x-0 bottom-[calc(4rem+env(safe-area-inset-bottom))] z-40 max-h-[calc(100dvh-7rem)] overflow-y-auto overscroll-contain rounded-t-[2rem] bg-surface px-4 pb-4 pt-3 shadow-[0_64px_0_0_var(--surface)]">
          <div className="flex items-center justify-between pl-2"><h2 className="text-2xl font-semibold tracking-tight">{t("more")}</h2><IconButton label={t("close")} onClick={close}><X className="size-5" aria-hidden /></IconButton></div>
          <nav aria-label={t("more")} className="mt-2">
            <ul className="grid grid-cols-2 gap-2">
              {rest.map((p, i) => <li key={p.id} className={i === 0 ? "col-span-2" : ""}><a href={`#/${p.id}`} onClick={close} aria-current={p.id === section ? "page" : undefined}
                className={`press flex gap-3 rounded-3xl p-4 font-semibold ${i === 0 ? "min-h-16 items-center" : "min-h-24 flex-col justify-between"} ${p.id === section ? "bg-accent text-on-accent" : "bg-raised"}`}><p.icon className="size-6 shrink-0" aria-hidden /><span className="min-w-0 break-words leading-tight">{t(p.label)}</span></a></li>)}
            </ul>
            <ul className="mt-3 grid grid-cols-2 gap-x-2">
              {tools.map((p) => <li key={p.id} className="min-w-0"><a href={`#/${p.id}`} onClick={close} aria-current={p.id === route ? "page" : undefined}
                className={`flex min-h-11 items-center gap-3 rounded-2xl px-3 text-sm ${p.id === route ? "font-semibold text-accent" : "text-muted"}`}><p.icon className="size-5 shrink-0" aria-hidden /><span className="truncate">{t(p.label)}</span></a></li>)}
            </ul>
          </nav>
        </div>
      </>}
      <nav aria-label={t("mainMenu")} className="fixed inset-x-0 bottom-0 z-40 grid grid-cols-5 border-t border-line bg-surface pb-[env(safe-area-inset-bottom)]">
        {tabs.map((id) => { const p = pages.find((x) => x.id === id)!; const on = id === section && !open; return (
          <a key={id} href={`#/${id}`} onClick={close} aria-current={id === section ? "page" : undefined} className={`${tab} ${on ? "text-ink" : "text-muted"}`}><span className={pill(on)}><p.icon className="size-5" aria-hidden /></span><span className="max-w-full truncate">{t(p.label)}</span></a>); })}
        <button ref={button} type="button" aria-expanded={open} aria-controls="more-panel" onClick={() => setOpen(!open)} className={`${tab} ${open || !tabs.includes(section) ? "text-ink" : "text-muted"}`}><span className={pill(open || !tabs.includes(section))}><LayoutGrid className="size-5" aria-hidden /></span><span className="max-w-full truncate">{t("more")}</span></button>
      </nav>
    </div>
  );
}
