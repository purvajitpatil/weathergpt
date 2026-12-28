/** Settings and places. They stay in this browser and are never sent anywhere as a list. */
import { useSyncExternalStore } from "react";
import { isLang, type Lang } from "../../shared/i18n/conditions";
import type { ResolvedLocation } from "./types";

export type Place = Pick<ResolvedLocation, "name" | "latitude" | "longitude" | "fullLabel" | "timezone" | "country" | "countryCode" | "state" | "district"> & {
  elevationM?: number;
  postalCode?: string;
  /** set when the browser's position was used */
  device?: { accuracyM: number; at: string };
};
export interface Settings {
  lang: Lang;
  theme: "auto" | "light" | "dark";
  temperature: "C" | "F";
  wind: "kmh" | "mph" | "ms";
  distance: "km" | "mi";
  clock: "local" | "utc";
  /** ask the browser for the position when the app opens */
  autoLocation: boolean;
  /** follow the position while the app is open */
  followLocation: boolean;
  rememberPlaces: boolean;
  place: Place | null;
  defaultPlace: Place | null;
  saved: Place[];
  recent: Place[];
}

const KEY = "weathergpt:v3";
const browserLang = (navigator.languages ?? [navigator.language]).map((l) => l.slice(0, 2)).find(isLang) ?? "en";
const us = /^en-(US|LR)$|-(US|LR|MM)$/.test(navigator.language);
export const DEFAULTS: Settings = {
  lang: browserLang, theme: "auto", temperature: us ? "F" : "C", wind: us ? "mph" : "kmh", distance: us ? "mi" : "km", clock: "local",
  autoLocation: false, followLocation: false, rememberPlaces: true, place: null, defaultPlace: null, saved: [], recent: [],
};

function load(): Settings {
  try {
    const s = { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) ?? "{}") } as Settings;
    return { ...s, place: s.place ?? s.defaultPlace };
  } catch {
    return DEFAULTS;
  }
}
let state = load();
const listeners = new Set<() => void>();

export function update(change: Partial<Settings>): void {
  if (change.rememberPlaces === false && "caches" in window) void caches.delete("weathergpt-3-data");
  state = { ...state, ...change };
  const kept = state.rememberPlaces ? state : { ...state, place: null, recent: [], saved: [], defaultPlace: null };
  try {
    localStorage.setItem(KEY, JSON.stringify(kept));
  } catch { /* storage is full or blocked: the settings last until the page closes */ }
  listeners.forEach((l) => l());
}
export const settings = () => state;
export const useSettings = () => useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, settings);

export const samePlace = (a?: Place | null, b?: Place | null) => !!a && !!b && Math.abs(a.latitude - b.latitude) < 0.01 && Math.abs(a.longitude - b.longitude) < 0.01;
export const toPlace = ({ name, latitude, longitude, fullLabel, timezone, country, countryCode, state: region, district, elevationM, postalCode }: ResolvedLocation): Place =>
  ({ name, latitude, longitude, fullLabel, timezone, country, countryCode, state: region, district, elevationM, postalCode });

export function choosePlace(place: Place): void {
  // The device position is not added to the list of recent searches.
  const recent = place.device ? state.recent : [place, ...state.recent.filter((p) => !samePlace(p, place))].slice(0, 6);
  update({ place, recent });
}
export function toggleSaved(place: Place): void {
  const { device: _d, ...plain } = place;
  update({ saved: state.saved.some((p) => samePlace(p, place)) ? state.saved.filter((p) => !samePlace(p, place)) : [...state.saved, plain].slice(-20) });
}
/** Also removes the saved answers, because they say which places were looked at. */
export function forgetPlaces(): void {
  update({ place: null, defaultPlace: null, saved: [], recent: [], autoLocation: false, followLocation: false });
  if ("caches" in window) void caches.delete("weathergpt-3-data");
}
