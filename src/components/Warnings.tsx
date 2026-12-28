import { ExternalLink, TriangleAlert } from "lucide-react";
import type { Alert, WarningsInfo } from "../lib/types";
import { Notice, useApp } from "./ui";

export const severityColour = { green: "var(--good)", yellow: "var(--warning)", orange: "var(--serious)", red: "var(--critical)" } as const;
/** A saved copy can outlive the warning, so the expiry is checked here again. */
export const stillActive = (a: Alert) => Date.parse(a.expiresAt) > Date.now();

export function WarningCard({ alert: a, open = false }: { alert: Alert; open?: boolean }) {
  const { t, f } = useApp();
  return (
    <details open={open} data-testid="warning" className="group overflow-hidden rounded-3xl bg-surface">
      <summary className="flex cursor-pointer list-none items-center gap-4 p-4 sm:p-5">
        <span className="grid size-12 shrink-0 place-items-center rounded-2xl text-[#14191d]" style={{ background: severityColour[a.severity] }}><TriangleAlert className="size-6" aria-hidden /></span>
        <span className="min-w-0 flex-1">
          <span className="block text-xs font-medium text-muted">{t(a.provenance.isDemo ? "demoWarning" : "officialWarning")} · {t(`severity_${a.severity}`)}</span>
          <span className="block break-words text-base font-semibold group-[:not([open])]:line-clamp-2">{a.title}</span>
          <span className="block text-xs text-muted">{a.authority ?? a.source} · {t("until")} {f.moment(a.expiresAt)}</span>
        </span>
      </summary>
      <div className="space-y-3 border-t border-line p-4 text-sm">
        {a.description && a.description !== a.title && <p className="whitespace-pre-line break-words">{a.description}</p>}
        {a.instructions?.map((x) => <p key={x} className="break-words"><strong className="font-medium">{t("instructions")}:</strong> {x}</p>)}
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs">
          <dt className="text-muted">{t("issuedBy")}</dt><dd>{a.authority ?? a.source}</dd>
          <dt className="text-muted">{t("area")}</dt><dd className="break-words">{a.affectedAreas.join(", ")}</dd>
          <dt className="text-muted">{t("issued")}</dt><dd>{f.moment(a.issuedAt)}</dd>
          <dt className="text-muted">{t("until")}</dt><dd>{f.moment(a.expiresAt)}</dd>
          <dt className="text-muted">{t("certainty")}</dt><dd>{a.certainty ?? t("notStated")}</dd>
          <dt className="text-muted">{t("verification")}</dt><dd>{a.provenance.isDemo ? t("demoWarning") : t("fromOfficialFeed", { source: a.source })}</dd>
        </dl>
        {a.originalUrl && /^https?:/.test(a.originalUrl) && <a className="inline-flex min-h-10 items-center gap-2 font-medium text-accent" href={a.originalUrl} target="_blank" rel="noreferrer">{t("openOriginal")}<ExternalLink className="size-4" aria-hidden /></a>}
      </div>
    </details>
  );
}

/** "None active" is only said when every source was checked. */
export function WarningsState({ info, count }: { info: WarningsInfo; count: number }) {
  const { t, f } = useApp();
  const covered = info.coversLocation !== false;
  if (info.status === "checked" && covered) return count > 0 ? null : <Notice kind="good" plain>{t("noWarnings")} {info.checkedAt && <span className="text-muted">({t("checked")} {f.ago(info.checkedAt)})</span>}</Notice>;
  return <Notice plain>{t(!covered || info.status === "not_configured" ? "warningsNotCovered" : "warningsUnknown")} <strong className="font-medium">{t("notAllClear")}</strong></Notice>;
}
