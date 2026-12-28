import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import type { Settings } from "./store";

const onHash = (l: () => void) => { window.addEventListener("hashchange", l); return () => window.removeEventListener("hashchange", l); };
export function useRoute(ids: string[]): [string, (id: string) => void] {
  const hash = useSyncExternalStore(onHash, () => location.hash);
  const id = hash.replace(/^#\/?/, "");
  const go = useCallback((to: string) => { location.hash = `/${to}`; window.scrollTo(0, 0); }, []);
  return [ids.includes(id) ? id : ids[0], go];
}

export const useOnline = () => useSyncExternalStore((l) => {
  window.addEventListener("online", l);
  window.addEventListener("offline", l);
  return () => { window.removeEventListener("online", l); window.removeEventListener("offline", l); };
}, () => navigator.onLine);

const night = window.matchMedia("(prefers-color-scheme: dark)");
export function useDark(theme: Settings["theme"]): boolean {
  const system = useSyncExternalStore((l) => { night.addEventListener("change", l); return () => night.removeEventListener("change", l); }, () => night.matches);
  const dark = theme === "auto" ? system : theme === "dark";
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? "dark" : "light";
    document.querySelectorAll('meta[name="theme-color"]').forEach((m) => m.setAttribute("content", dark ? "#0c1013" : "#f2f2ef"));
  }, [dark]);
  return dark;
}

/** Set at build time when the website is on a host that does not pass WebSockets on. */
const REALTIME_URL: string | undefined = import.meta.env.VITE_REALTIME_URL;

/** Counts how often the server said that the official warnings changed. */
export function useAlertChanges(): number {
  const [n, setN] = useState(0);
  useEffect(() => {
    let socket: WebSocket | undefined;
    let timer: ReturnType<typeof setTimeout>;
    let wait = 5_000;
    let stopped = false;
    const open = () => {
      socket = new WebSocket(REALTIME_URL || `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/api/v1/realtime`);
      socket.onopen = () => { wait = 5_000; };
      socket.onmessage = (e) => { try { if (JSON.parse(e.data).type === "alerts_update") setN((x) => x + 1); } catch { /* not for us */ } };
      socket.onclose = () => { if (!stopped) { timer = setTimeout(open, wait); wait = Math.min(wait * 2, 300_000); } };
    };
    timer = setTimeout(open, 2_000);
    return () => { stopped = true; clearTimeout(timer); socket?.close(); };
  }, []);
  return n;
}

/** On a phone the bar above the overview continues the sky, and so does the browser's own bar. */
export function useSkyBar(colour: string): void {
  useEffect(() => {
    const root = document.documentElement;
    const metas = [...document.querySelectorAll('meta[name="theme-color"]')];
    const before = metas.map((m) => m.getAttribute("content") ?? "");
    root.style.setProperty("--bar", colour);
    root.dataset.sky = "";
    metas.forEach((m) => m.setAttribute("content", colour));
    return () => {
      root.style.removeProperty("--bar");
      delete root.dataset.sky;
      metas.forEach((m, i) => m.setAttribute("content", before[i]));
    };
  }, [colour]);
}
