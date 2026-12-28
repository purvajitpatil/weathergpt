/** The scene behind a place's weather. It is drawn from the weather code, the time of day and the wind, never from a guess: without data it shows an empty sky.
 *  Only transforms and opacity move, each on its own layer, so phones do not redraw the picture. */
import type { ReactNode } from "react";
import { conditionOf } from "../../shared/i18n/conditions";

type Weather = "clear" | "partly" | "cloudy" | "fog" | "rain" | "storm" | "snow" | "unknown";
export type Phase = "day" | "dusk" | "night";
export interface Scene { weather: Weather; phase: Phase }

export function sceneOf(code: number | null | undefined, phase: Phase): Scene {
  const c = conditionOf(code);
  const weather: Weather = !c ? "unknown" : c === "clear" || c === "mostly_clear" ? "clear" : c === "partly_cloudy" ? "partly" : c === "overcast" ? "cloudy" : c === "fog" ? "fog"
    : c === "thunderstorm" || c === "hail" ? "storm" : c.startsWith("snow") ? "snow" : "rain";
  return { weather, phase };
}

/** Within 40 minutes of sunrise or sunset the light is low. All times are wall time at the place. */
export function phaseOf(now: string, sunrise?: string, sunset?: string, isDay?: boolean): Phase {
  const ms = (iso: string) => Date.parse(`${iso.slice(0, 16)}Z`);
  if (sunrise && sunset) {
    const t = ms(now);
    if (Math.min(Math.abs(t - ms(sunrise)), Math.abs(t - ms(sunset))) <= 40 * 60_000) return "dusk";
    return t > ms(sunrise) && t < ms(sunset) ? "day" : "night";
  }
  const hour = Number(now.slice(11, 13));
  return (isDay ?? (hour >= 6 && hour < 19)) ? "day" : "night";
}

/** Sky from top to bottom, then the hills from far to near. White text stays readable on the upper part and on the nearest hill. */
const DAY: Record<Weather, string[]> = {
  clear: ["#0b57b7", "#2f86dc", "#a5dcf5", "#3f86a3", "#2c7566", "#10473f"], partly: ["#1c5ba6", "#4388c9", "#b5dbec", "#4a87a0", "#30715f", "#12453d"],
  unknown: ["#1c5ba6", "#4384c0", "#b5d6e6", "#4a87a0", "#30715f", "#12453d"], cloudy: ["#43566a", "#667b8e", "#b3c0c9", "#617884", "#40665f", "#1b3f3b"],
  fog: ["#4f5d66", "#75838b", "#b9c2c5", "#76868c", "#5a7070", "#2e4a48"], rain: ["#25405a", "#43637d", "#8ca6b4", "#5b7985", "#2d5653", "#103632"],
  storm: ["#1f2438", "#3b4560", "#7b86a0", "#4d5a72", "#28424a", "#0e2a2c"], snow: ["#31506f", "#4d6f91", "#c3d6e4", "#7f9bb1", "#a9c0cf", "#33546b"],
};
const DUSK = ["#22417a", "#8a6d92", "#f4a67c", "#8f6a80", "#4a4a5e", "#1d2c3e"];
const NIGHT = ["#081127", "#13244a", "#31507e", "#1f3a5c", "#122a40", "#091a29"];
const NIGHT_GREY = ["#0c141e", "#1c2938", "#3d4f60", "#293a49", "#172733", "#0b1822"];
export function colours({ weather, phase }: Scene): string[] {
  const open = weather === "clear" || weather === "partly" || weather === "unknown";
  if (phase === "night") return open ? NIGHT : NIGHT_GREY;
  return phase === "dusk" && open ? DUSK : DAY[weather];
}

const CLOUD = "M28 76a22 22 0 0 1 2-44 34 34 0 0 1 64-9 26 26 0 0 1 40 13 20.5 20.5 0 0 1 4 40z";
const Cloud = ({ className, fill, shade, seconds }: { className: string; fill: string; shade: string; seconds: number }) => (
  <svg viewBox="0 0 166 80" className={`sky-drift absolute ${className}`} style={{ animationDuration: `${seconds}s` }}>
    <path d={CLOUD} fill={fill} /><path d="M28 76a22 22 0 0 1-20-14c30 6 100 8 148-8a20.5 20.5 0 0 1-18 22z" fill={shade} />
  </svg>
);
const STARS = [[6, 18], [14, 42], [21, 12], [29, 30], [37, 9], [45, 24], [52, 47], [58, 14], [66, 34], [74, 8], [81, 44], [88, 20], [95, 36], [11, 62], [33, 55], [70, 58], [92, 60]];

/** The turbine turns with the real wind and stands still when there is none. */
function Turbine({ wind }: { wind?: number }) {
  const turn = wind !== undefined && wind >= 2 ? Math.max(1.4, 14 - wind / 4) : 0;
  return (
    <div className="absolute bottom-[9%] right-[12%] h-[34%] w-[13%] max-w-24 lg:right-[38%] lg:h-[46%]">
      <svg viewBox="0 0 60 110" preserveAspectRatio="xMidYMax meet" className="absolute inset-0 size-full"><path d="M28.8 30h2.4l1.6 80h-5.6z" fill="#e8eef2" /><path d="M30.4 30h.8l1.6 80h-2z" fill="#b4c2cc" /></svg>
      <svg viewBox="0 0 60 110" preserveAspectRatio="xMidYMax meet" className="absolute inset-0 size-full overflow-visible">
        <g className={turn ? "sky-turn" : ""} style={{ transformOrigin: "30px 30px", animationDuration: `${turn}s` }}>{[12, 132, 252].map((a) => <path key={a} d="M29 30C27 22 28.5 8 30 1c1.8 7 3 21 1 29z" fill="#f7fafb" transform={`rotate(${a} 30 30)`} />)}</g>
        <circle cx="30" cy="30" r="2.6" fill="#cfd9e0" />
      </svg>
    </div>
  );
}

export function Sky({ scene, wind, still, className = "", children }: { scene: Scene; wind?: number; still?: boolean; className?: string; children?: ReactNode }) {
  const { weather, phase } = scene;
  const [top, mid, low, far, middle, near] = colours(scene);
  const cloud = weather === "storm" ? ["#5a657f", "#434d66"] : phase === "night" ? ["#3a4d66", "#2b3b51"] : weather === "rain" ? ["#8fa5b4", "#738b9c"] : weather === "cloudy" || weather === "snow" ? ["#d5dde2", "#b2bfc8"] : phase === "dusk" ? ["#f7cdb6", "#d99d94"] : ["#ffffff", "#cfe3f1"];
  const many = ["cloudy", "rain", "storm", "snow"].includes(weather);
  const lit = weather === "clear" || weather === "partly";
  return (
    <div className={`on-sky relative isolate overflow-hidden ${still ? "sky-still" : ""} ${className}`} style={{ background: `linear-gradient(${top}, ${mid} 52%, ${low} 96%)` }}>
      <div aria-hidden className="pointer-events-none absolute inset-0 -z-10">
        {phase === "night" && lit && STARS.map(([x, y], i) => <span key={x} className="absolute rounded-full bg-white" style={{ left: `${x}%`, top: `${y}%`, width: i % 3 ? 2 : 3, height: i % 3 ? 2 : 3, opacity: 0.35 + (i % 4) * 0.18 }} />)}
        {lit && (phase === "night"
          ? <svg viewBox="0 0 100 100" className="absolute right-[8%] top-[13%] w-[24%] max-w-36"><circle cx="50" cy="50" r="48" fill="#fff" opacity=".06" /><circle cx="50" cy="50" r="30" fill="#f3efdd" /><path d="M58 21a30 30 0 1 1-28 51 33 33 0 0 0 28-51z" fill="#d5d3c6" /><circle cx="41" cy="43" r="4.5" fill="#dcd9c9" /><circle cx="49" cy="62" r="3" fill="#c4c2b6" /></svg>
          : <svg viewBox="0 0 100 100" className={`absolute w-[46%] max-w-72 ${phase === "dusk" ? "bottom-[14%] right-[4%]" : "right-[-3%] top-[7%]"}`}><circle cx="50" cy="50" r="49" fill="#ffd65c" opacity=".14" /><circle cx="50" cy="50" r="36" fill="#ffd65c" opacity=".22" /><circle cx="50" cy="50" r="23" fill={phase === "dusk" ? "#ffb458" : "#ffd23f"} /></svg>)}
        {(weather === "partly" || many) && <><Cloud className={`right-[-6%] w-[52%] max-w-sm ${weather === "partly" ? "top-[24%]" : "top-[13%]"}`} fill={cloud[0]} shade={cloud[1]} seconds={34} />
          <Cloud className="right-[34%] top-[33%] w-[26%] max-w-52 opacity-80" fill={cloud[0]} shade={cloud[1]} seconds={26} /></>}
        {many && <Cloud className="left-[-14%] top-[40%] w-[44%] max-w-xs opacity-60" fill={cloud[1]} shade={cloud[1]} seconds={42} />}
        {weather === "storm" && <svg viewBox="0 0 40 90" className="sky-flash absolute right-[24%] top-[31%] h-[34%]"><path d="M24 0 6 46h13l-7 44 24-56H22L34 0z" fill="#ffe27a" /></svg>}
        <svg viewBox="0 0 1200 400" preserveAspectRatio="none" className="absolute inset-x-0 bottom-0 h-[50%] w-full">
          <path d="M0 210 150 128l70 34 118-84 92 10 126 88 104-46 150 72 122-90 96 8 172 98v182H0z" fill={far} />
          <path d="M0 270c120-52 220-66 350-22s240 40 370-14 300-46 480 26v140H0z" fill={middle} />
        </svg>
        {weather === "fog" && <><span className="sky-drift absolute inset-x-[-10%] bottom-[34%] h-[9%] rounded-full bg-white/35" style={{ animationDuration: "28s" }} /><span className="sky-drift absolute bottom-[46%] left-[10%] h-[6%] w-full rounded-full bg-white/25" style={{ animationDuration: "40s" }} /></>}
        <Turbine wind={still ? undefined : wind} />
        <svg viewBox="0 0 1200 400" preserveAspectRatio="none" className="absolute inset-x-0 bottom-0 h-[50%] w-full"><path d="M0 306c190-40 330 14 540 8s380-58 660-20v106H0z" fill={near} /></svg>
        {(weather === "rain" || weather === "storm") && <span className="sky-rain absolute inset-x-0 top-[-160px] bottom-0" />}
        {weather === "snow" && <span className="sky-snow absolute inset-x-0 top-[-160px] bottom-0" />}
      </div>
      {children}
    </div>
  );
}
