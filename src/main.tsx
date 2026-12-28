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
      const urls = performance.getEntriesByType("resource").map((e) => e.name);
      navigator.serviceWorker.controller?.postMessage({ type: "keep", urls: settings().rememberPlaces ? urls : urls.filter((u) => u.includes("/assets/")) });
    }, { once: true });
  });
}
