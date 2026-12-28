import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { loadLanguage } from "./lib/i18n";
import { settings } from "./lib/store";
import "./index.css";

// The first paint is already in the chosen language.
void loadLanguage(settings().lang).then(() => {
  createRoot(document.getElementById("root")!).render(<StrictMode><App /></StrictMode>);
});

if ("serviceWorker" in navigator && import.meta.env.PROD) {
  window.addEventListener("load", () => {
    const first = !navigator.serviceWorker.controller;
    navigator.serviceWorker.register("/sw.js").catch(() => undefined);
    if (first) navigator.serviceWorker.addEventListener("controllerchange", () => {
      // Also files that were still on their way when the worker took over: those bypass it too.
      new PerformanceObserver((seen) => {
        const urls = (seen.getEntries() as PerformanceResourceTiming[]).filter((e) => e.workerStart === 0).map((e) => e.name);
        const keep = settings().rememberPlaces ? urls : urls.filter((u) => u.includes("/assets/"));
        if (keep.length > 0) navigator.serviceWorker.controller?.postMessage({ type: "keep", urls: keep });
      }).observe({ type: "resource", buffered: true });
    }, { once: true });
  });
}
