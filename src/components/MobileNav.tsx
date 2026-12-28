/** The bar at the bottom of a phone and its "More" panel. The panel keeps its own state, so opening it does not draw the page behind it again. */
import { useEffect, useRef, useState } from "react";
import { Ellipsis, X, type LucideIcon } from "lucide-react";
import { Card, IconButton, useApp } from "./ui";
import type { Key } from "../lib/i18n";

export interface NavPage { id: string; label: Key; icon: LucideIcon; load?: () => Promise<unknown> }

export function MobileNav({ pages, tabs, section, route }: { pages: NavPage[]; tabs: string[]; section: string; route: string }) {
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

  const link = (p: NavPage, className: string) => (
    <a key={p.id} href={`#/${p.id}`} onClick={() => setOpen(false)} aria-current={p.id === section ? "page" : undefined} className={className}><p.icon className="size-5 shrink-0" aria-hidden /><span className="truncate">{t(p.label)}</span></a>
  );
  return (
    <div className="lg:hidden">
      {open && <>
        <div data-testid="more-backdrop" onClick={() => setOpen(false)} className="fixed inset-0 z-30 bg-black/40" />
        <div id="more-panel" className="fixed inset-x-0 bottom-[calc(3.5rem+env(safe-area-inset-bottom))] z-40 p-3">
          <Card title={t("more")} action={<IconButton label={t("close")} onClick={() => setOpen(false)}><X className="size-5" aria-hidden /></IconButton>}>
            <nav aria-label={t("more")} className="grid grid-cols-2 gap-1">
              {rest.map((p) => link(p, `flex min-h-11 items-center gap-3 rounded-xl px-3 text-sm ${p.id === section ? "bg-accent-soft font-medium text-accent" : "text-muted active:bg-raised"}`))}
            </nav>
          </Card>
        </div>
      </>}
      <nav aria-label={t("mainMenu")} className="fixed inset-x-0 bottom-0 z-40 grid grid-cols-5 border-t border-line bg-surface pb-[env(safe-area-inset-bottom)]">
        {tabs.map((id) => link(pages.find((p) => p.id === id)!, `flex min-h-14 min-w-0 flex-col items-center justify-center gap-0.5 px-1 text-[11px] ${id === section ? "font-medium text-accent" : "text-muted"}`))}
        <button ref={button} type="button" aria-expanded={open} aria-controls="more-panel" onClick={() => setOpen(!open)} className={`flex min-h-14 flex-col items-center justify-center gap-0.5 text-[11px] ${open || !tabs.includes(section) ? "font-medium text-accent" : "text-muted"}`}><Ellipsis className="size-5" aria-hidden />{t("more")}</button>
      </nav>
    </div>
  );
}
