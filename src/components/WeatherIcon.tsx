/** Filled weather icons in the colours of the thing they show. */
import type { ReactNode } from "react";
import { conditionOf, type Condition } from "../../shared/i18n/conditions";

const CLOUD = "M7.2 18a4.2 4.2 0 0 1-.4-8.38A5.8 5.8 0 0 1 17.9 8.8 4.65 4.65 0 0 1 17.4 18z";
const sun = (cx: number, cy: number, r: number) => (
  <g key="sun"><circle cx={cx} cy={cy} r={r} fill="var(--sun)" />{Array.from({ length: 8 }, (_, i) => <path key={i} d={`M${cx} ${cy - r - 1.6}v-${(r * 0.42).toFixed(1)}`} stroke="var(--sun)" strokeWidth="1.7" strokeLinecap="round" transform={`rotate(${i * 45} ${cx} ${cy})`} />)}</g>
);
const moon = (x: number, y: number, k: number) => <path key="moon" transform={`translate(${x} ${y}) scale(${k})`} d="M14.5 2.5a9.5 9.5 0 1 0 7 13.2A8 8 0 0 1 14.5 2.5z" fill="var(--moon)" />;
const cloud = (dy = 0, k = 1) => <path key="cloud" transform={`translate(${12 - 12 * k} ${dy}) scale(${k})`} d={CLOUD} fill="var(--cloud)" />;
const drops = (xs: number[], long = 3) => <g key="drops" stroke="var(--drop)" strokeWidth="1.9" strokeLinecap="round">{xs.map((x) => <path key={x} d={`M${x} 17.8l-${long * 0.35} ${long}`} />)}</g>;
const flakes = (xs: number[]) => <g key="flakes" fill="var(--flake)">{xs.map((x, i) => <circle key={x} cx={x} cy={i % 2 ? 21.6 : 18.9} r="1.35" />)}</g>;
const bolt = <path key="bolt" d="m13.4 13.5-4 5h2.6l-1 4 4.4-5.5h-2.7l1.6-3.5z" fill="var(--sun)" />;

const wet = (xs: number[], long?: number) => () => [cloud(-3.2), drops(xs, long)];
const white = (xs: number[]) => () => [cloud(-3.2), flakes(xs)];
const DRAW: Record<Condition, (night: boolean) => ReactNode> = {
  clear: (n) => (n ? moon(0, 0, 1) : sun(12, 12, 5.2)),
  mostly_clear: (n) => [n ? moon(1, 0, 0.85) : sun(10.5, 9.8, 4.6), cloud(9.5, 0.62)],
  partly_cloudy: (n) => [n ? moon(8, 0, 0.62) : sun(15.8, 7.8, 3.7), cloud(3.2, 0.92)],
  overcast: () => [<path key="back" transform="translate(5.5 -2.5) scale(.8)" d={CLOUD} fill="var(--cloud-2)" />, cloud(2.5, 0.95)],
  fog: () => [cloud(-4), <g key="fog" stroke="var(--cloud-2)" strokeWidth="1.9" strokeLinecap="round"><path d="M5 17.3h14" /><path d="M7.5 21h9" /></g>],
  drizzle: wet([9.5, 14.5], 1.6), freezing_rain: () => [cloud(-3.2), drops([8.5, 16]), flakes([12])], rain_light: wet([9.5, 14.8], 2.6), rain: wet([8.2, 12.4, 16.6]), rain_heavy: wet([6.9, 10.4, 13.9, 17.4], 4.2),
  snow_light: white([9.5, 14.5]), snow: white([8, 12, 16]), snow_heavy: white([6.8, 10.2, 13.6, 17]), showers: (n) => [n ? moon(9, -1, 0.55) : sun(16.5, 6, 3), cloud(-1.8, 0.9), drops([8.7, 12.7, 16.7])], snow_showers: (n) => [n ? moon(9, -1, 0.55) : sun(16.5, 6, 3), cloud(-1.8, 0.9), flakes([8.5, 12.3, 16])],
  thunderstorm: () => [cloud(-3.2), drops([7.6, 17.6], 2.6), bolt], hail: () => [cloud(-3.2), flakes([7.5, 17.5]), bolt],
};

export function WeatherIcon({ code, night = false, className = "size-6" }: { code?: number | null; night?: boolean; className?: string }) {
  const c = conditionOf(code);
  return <svg viewBox="0 0 24 24" className={className} aria-hidden fill="none">{c ? DRAW[c](night) : <path d={CLOUD} stroke="var(--muted)" strokeWidth="1.5" strokeDasharray="2 2.5" />}</svg>;
}
