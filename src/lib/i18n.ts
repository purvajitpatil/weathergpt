/** Interface texts. English is built in; another language is loaded when it is chosen. */
import { useSyncExternalStore } from "react";
import type { Lang } from "../../shared/i18n/conditions";
import { en } from "../locales/en";

export type Key = keyof typeof en;
export type Messages = Record<Key, string>;
export const LANG_NAMES: Record<Lang, string> = { en: "English", hi: "हिन्दी", mr: "मराठी", ta: "தமிழ்", te: "తెలుగు", bn: "বাংলা", gu: "ગુજરાતી", kn: "ಕನ್ನಡ" };

const loaded: Partial<Record<Lang, Messages>> = { en };
const loaders: Record<Exclude<Lang, "en">, () => Promise<{ default: Messages }>> = {
  hi: () => import("../locales/hi"), mr: () => import("../locales/mr"), ta: () => import("../locales/ta"), te: () => import("../locales/te"),
  bn: () => import("../locales/bn"), gu: () => import("../locales/gu"), kn: () => import("../locales/kn"),
};
const listeners = new Set<() => void>();
let version = 0;

/** Resolves once the language can be shown. If it cannot be loaded, the texts stay English. */
export async function loadLanguage(lang: Lang): Promise<void> {
  if (loaded[lang]) return;
  try {
    loaded[lang] = (await loaders[lang as Exclude<Lang, "en">]()).default;
    version += 1;
    listeners.forEach((l) => l());
  } catch { /* offline before the first load */ }
}
export const useLanguageVersion = () => useSyncExternalStore((l) => { listeners.add(l); return () => listeners.delete(l); }, () => version);

export type Translate = (key: Key, values?: Record<string, string>) => string;
export const translator = (lang: Lang): Translate => (key, values) => {
  const text = (loaded[lang] ?? en)[key] ?? en[key] ?? key;
  return values ? text.replace(/\{(\w+)\}/g, (whole, name: string) => values[name] ?? whole) : text;
};
