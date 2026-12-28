import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, get } from "./api";

export interface Loaded<T> {
  data?: T;
  error?: ApiError;
  loading: boolean;
  /** when the shown copy was saved, if it is not fresh from the server */
  savedAt?: string;
  reload: () => void;
}

/** Loads a path, keeps the last value while refreshing it, and drops it when the path changes. */
export function useApi<T>(path: string | null, refreshMinutes = 10): Loaded<T> {
  const [state, setState] = useState<{ path: string | null; data?: T; error?: ApiError; savedAt?: string; loading: boolean }>({ path, loading: !!path });
  const [tick, setTick] = useState(0);
  const last = useRef(0);
  const reload = useCallback(() => setTick((n) => n + 1), []);

  useEffect(() => {
    if (!path) return setState({ path, loading: false });
    const stop = new AbortController();
    setState((s) => (s.path === path ? { ...s, loading: true } : { path, loading: true }));
    get<T>(path, stop.signal).then(
      ({ data, savedAt }) => { last.current = Date.now(); setState({ path, data, savedAt, loading: false }); },
      (err) => {
        if (stop.signal.aborted) return;
        const error = err instanceof ApiError ? err : new ApiError(0, "error", String(err));
        // Old values stay on screen, marked as old.
        setState((s) => ({ ...s, error, loading: false, savedAt: s.data !== undefined ? s.savedAt ?? new Date(last.current).toISOString() : undefined }));
      },
    );
    return () => stop.abort();
  }, [path, tick]);

  useEffect(() => {
    if (!path || !refreshMinutes) return;
    const due = () => { if (!document.hidden && Date.now() - last.current > refreshMinutes * 60_000) reload(); };
    const timer = setInterval(due, 60_000);
    document.addEventListener("visibilitychange", due);
    window.addEventListener("online", reload);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", due); window.removeEventListener("online", reload); };
  }, [path, refreshMinutes, reload]);

  const current = state.path === path;
  return { data: current ? state.data : undefined, error: current ? state.error : undefined, savedAt: current ? state.savedAt : undefined, loading: current ? state.loading : !!path, reload };
}
