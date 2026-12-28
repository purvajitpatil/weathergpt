/** One line or bar chart over time, with a readout that follows the pointer or the arrow keys, and a table view. */
import { useEffect, useId, useRef, useState } from "react";
import { MISSING } from "../lib/format";
import { useApp } from "./ui";

export interface Series { name: string; values: (number | null | undefined)[]; color: string }
interface Props {
  title: string;
  kind?: "line" | "bar";
  labels: string[];
  /** which labels are written under the axis */
  tick?: (i: number) => string | null;
  series: Series[];
  format: (v: number | null | undefined) => string;
  zero?: boolean;
  /** said instead of an empty chart when every value is 0 */
  allZero?: string;
  /** the top of the axis is never lower than this, so a trace does not look like a flood */
  least?: number;
  height?: number;
}

const niceStep = (range: number) => {
  const raw = range / 3 || 1;
  const p = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 5, 10].map((m) => m * p).find((s) => s >= raw)!;
};

export function TimeChart({ title, kind = "line", labels, tick, series, format, zero = kind === "bar", height = 180, allZero, least = 0 }: Props) {
  const { t } = useApp();
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [at, setAt] = useState<number | null>(null);
  const [table, setTable] = useState(false);
  useEffect(() => {
    if (!box.current) return;
    const o = new ResizeObserver(([e]) => setWidth(e.contentRect.width));
    o.observe(box.current);
    return () => o.disconnect();
  }, [table]);

  const known = series.flatMap((s) => s.values).filter((v): v is number => typeof v === "number");
  if (known.length === 0) return <figure><figcaption className="text-sm font-medium">{title}</figcaption><p className="py-4 text-sm text-muted">{t("noData")}</p></figure>;
  if (allZero && known.every((v) => v === 0)) return <figure><figcaption className="text-sm font-medium">{title}</figcaption><p className="py-4 text-sm text-muted">{allZero}</p></figure>;
  const step = niceStep(Math.max(...known, least || -Infinity, zero ? 0 : -Infinity) - Math.min(...known, zero ? 0 : Infinity));
  const lo = zero ? Math.min(0, Math.floor(Math.min(...known) / step) * step) : Math.floor(Math.min(...known) / step) * step;
  const hi = Math.max(lo + step, Math.ceil(Math.max(...known, least || -Infinity) / step) * step);
  const pad = { l: 48, r: 10, t: 10, b: 24 };
  const w = Math.max(0, width - pad.l - pad.r);
  const h = height - pad.t - pad.b;
  const n = labels.length;
  const x = (i: number) => pad.l + (kind === "bar" ? ((i + 0.5) * w) / n : (i * w) / Math.max(1, n - 1));
  const y = (v: number) => pad.t + h - ((v - lo) / (hi - lo)) * h;
  const lines = Array.from({ length: Math.round((hi - lo) / step) + 1 }, (_, i) => lo + i * step);
  const path = (v: Series["values"]) => v.map((p, i) => (typeof p === "number" ? `${i > 0 && typeof v[i - 1] === "number" ? "L" : "M"}${x(i).toFixed(1)},${y(p).toFixed(1)}` : "")).join("");
  const move = (clientX: number) => {
    const r = box.current!.getBoundingClientRect();
    const p = (clientX - r.left - pad.l) / w;
    setAt(Math.max(0, Math.min(n - 1, kind === "bar" ? Math.floor(p * n) : Math.round(p * (n - 1)))));
  };
  const barWidth = Math.max(1, Math.min(24, w / n - 2) / series.length);

  return (
    <figure className="min-w-0">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pb-2">
        <figcaption id={id} className="text-sm font-medium">{title}</figcaption>
        {series.length > 1 && series.map((s) => (
          <span key={s.name} className="inline-flex items-center gap-1.5 text-xs text-muted"><span className={kind === "bar" ? "size-2.5 rounded-sm" : "h-0.5 w-4 rounded"} style={{ background: s.color }} aria-hidden />{s.name}</span>
        ))}
        <button type="button" onClick={() => setTable(!table)} aria-pressed={table} className="ml-auto min-h-8 rounded-full px-2 text-xs text-accent hover:bg-raised">{t(table ? "showChart" : "showTable")}</button>
      </div>
      {table ? (
        <div className="max-h-72 overflow-auto">
          <table className="w-full text-left text-sm tabular-nums">
            <thead className="sticky top-0 bg-surface text-xs text-muted"><tr><th className="py-1 pr-3 font-medium">{t("time")}</th>{series.map((s) => <th key={s.name} className="py-1 pr-3 font-medium">{s.name}</th>)}</tr></thead>
            <tbody>{labels.map((l, i) => <tr key={i} className="border-t border-line"><td className="py-1 pr-3">{l}</td>{series.map((s) => <td key={s.name} className="py-1 pr-3">{typeof s.values[i] === "number" ? format(s.values[i]) : MISSING}</td>)}</tr>)}</tbody>
          </table>
        </div>
      ) : (
        <div ref={box} className="relative" style={{ height }} tabIndex={0} role="group" aria-labelledby={id} aria-describedby={`${id}v`}
          onPointerMove={(e) => move(e.clientX)} onPointerDown={(e) => move(e.clientX)} onPointerLeave={() => setAt(null)} onBlur={() => setAt(null)} onFocus={() => setAt((a) => a ?? 0)}
          onKeyDown={(e) => {
            const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
            if (d) { e.preventDefault(); setAt((a) => Math.max(0, Math.min(n - 1, (a ?? 0) + d))); }
          }}>
          {width > 0 && (
            <svg width={width} height={height} aria-hidden className="block">
              {lines.map((v) => (
                <g key={v}><line x1={pad.l} x2={width - pad.r} y1={y(v)} y2={y(v)} stroke={v === lo ? "var(--axis)" : "var(--grid)"} /><text x={pad.l - 6} y={y(v) + 4} textAnchor="end" fontSize="11" fill="var(--muted)">{format(v)}</text></g>
              ))}
              {labels.map((_, i) => { const l = tick?.(i); return l ? <text key={i} x={x(i)} y={height - 6} textAnchor={i === 0 && kind === "line" ? "start" : i === n - 1 && kind === "line" ? "end" : "middle"} fontSize="11" fill="var(--muted)">{l}</text> : null; })}
              {kind === "line" && at !== null && <line x1={x(at)} x2={x(at)} y1={pad.t} y2={pad.t + h} stroke="var(--axis)" />}
              {series.map((s, k) => kind === "line" ? (
                <g key={s.name}>
                  <path d={path(s.values)} fill="none" stroke={s.color} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
                  {s.values.map((v, i) => (typeof v === "number" && (i === at || (typeof s.values[i - 1] !== "number" && typeof s.values[i + 1] !== "number"))) ? <circle key={i} cx={x(i)} cy={y(v)} r="4" fill={s.color} stroke="var(--surface)" strokeWidth="2" /> : null)}
                </g>
              ) : s.values.map((v, i) => (typeof v === "number" && v !== 0) ? (
                <path key={`${k}-${i}`} opacity={at === null || at === i ? 1 : 0.55} fill={s.color} d={bar(x(i) - (barWidth * series.length) / 2 + k * barWidth, y(Math.max(v, 0)), barWidth - (series.length > 1 ? 1 : 0), Math.max(1, Math.abs(y(v) - y(0))))} />
              ) : null))}
            </svg>
          )}
          {at !== null && width > 0 && (
            <div className="pointer-events-none absolute top-1 z-10 w-max max-w-48 rounded-lg border border-line bg-surface px-3 py-2 text-xs shadow-lg" style={x(at) > width / 2 ? { right: width - x(at) + 12 } : { left: x(at) + 12 }}>
              <div className="text-muted">{labels[at]}</div>
              {series.map((s) => <div key={s.name} className="flex items-center gap-2 pt-0.5"><span className="h-0.5 w-3 rounded" style={{ background: s.color }} /><strong className="font-semibold">{format(s.values[at])}</strong><span className="text-muted">{series.length > 1 ? s.name : ""}</span></div>)}
            </div>
          )}
          <span id={`${id}v`} className="sr-only" aria-live="polite">{at !== null ? `${labels[at]}: ${series.map((s) => `${s.name} ${format(s.values[at])}`).join(", ")}` : t("chartHint")}</span>
        </div>
      )}
    </figure>
  );
}

const bar = (x: number, y: number, w: number, h: number) => {
  const r = Math.min(4, w / 2, h);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
};
