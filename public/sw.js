/**
 * WeatherGPT service worker.
 *
 * The app opens without a connection and shows the last answers that were loaded. Such an
 * answer carries the time it was fetched in X-Saved-At, and the app never calls it live.
 * Private data (assistant, notifications, sessions) is never stored.
 */
const SHELL = "weathergpt-3-shell";
const DATA = "weathergpt-3-data";
const SAVED_API = /^\/api\/v1\/(weather|alerts|hazards|air-quality)(\/|$)/;
const NEVER = /\/(stream|compare-locations)$/;
const MAX_ANSWERS = 60;
const MAX_AGE_MS = 7 * 86400000;

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(SHELL).then((c) => c.addAll(["/", "/manifest.json", "/icon.svg"])).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key !== SHELL && key !== DATA) await caches.delete(key);
    await self.clients.claim();
  })());
});

async function save(request, response) {
  const headers = new Headers(response.headers);
  headers.set("X-Saved-At", new Date().toISOString());
  const cache = await caches.open(DATA);
  await cache.put(request, new Response(await response.blob(), { status: response.status, headers }));
  const keys = await cache.keys();
  for (const old of keys.slice(0, Math.max(0, keys.length - MAX_ANSWERS))) await cache.delete(old);
}

async function saved(request) {
  const cache = await caches.open(DATA);
  const hit = await cache.match(request);
  if (!hit) return undefined;
  if (Date.now() - Date.parse(hit.headers.get("X-Saved-At")) <= MAX_AGE_MS) return hit;
  await cache.delete(request);
  return undefined;
}

async function answer(event) {
  try {
    const response = await fetch(event.request);
    // "no-store" is how the app says that places must not be remembered on this device.
    if (response.ok && event.request.cache !== "no-store") event.waitUntil(save(event.request, response.clone()));
    return response.status >= 500 ? (await saved(event.request)) ?? response : response;
  } catch (error) {
    const copy = await saved(event.request);
    if (copy) return copy;
    throw error;
  }
}

async function asset(request) {
  const hit = await caches.match(request);
  if (hit) return hit;
  // The browser may remember a file as missing from the seconds after a release, so a failure is asked for again.
  let response = await fetch(request);
  if (!response.ok) response = await fetch(request.url, { cache: "reload" });
  if (response.ok) await (await caches.open(SHELL)).put(request, response.clone());
  return response;
}

async function page(request) {
  try {
    const response = await fetch(request);
    if (response.ok) await (await caches.open(SHELL)).put("/", response.clone());
    return response;
  } catch (error) {
    const copy = await caches.match("/");
    if (copy) return copy;
    throw error;
  }
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== location.origin) return;
  if (request.mode === "navigate") event.respondWith(page(request));
  else if (url.pathname.startsWith("/assets/") || /^\/(icon|manifest)/.test(url.pathname)) event.respondWith(asset(request));
  else if (SAVED_API.test(url.pathname) && !NEVER.test(url.pathname) && !request.headers.has("Authorization")) event.respondWith(answer(event));
});

// The first visit loads its files before this worker is in charge, so the page hands them over.
self.addEventListener("message", (event) => {
  if (event.data?.type !== "keep") return;
  event.waitUntil((async () => {
    for (const url of event.data.urls) {
      const { pathname, origin } = new URL(url);
      if (origin !== location.origin) continue;
      try {
        if (pathname.startsWith("/assets/")) await asset(new Request(url));
        else if (SAVED_API.test(pathname) && !NEVER.test(pathname)) { const r = await fetch(url); if (r.ok) await save(new Request(url), r); }
      } catch { /* the next visit tries again */ }
    }
  })());
});

self.addEventListener("push", (event) => {
  let notice;
  try { notice = event.data.json(); } catch { return; }
  event.waitUntil(self.registration.showNotification(notice.title, { body: notice.body, icon: "/icon-192.png", badge: "/icon-192.png", data: { url: notice.url } }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = new URL(event.notification.data?.url ?? "/", location.origin);
  if (target.origin !== location.origin) return;
  event.waitUntil((async () => {
    const [open] = await self.clients.matchAll({ type: "window" });
    if (open) { await open.focus(); await open.navigate(target.href); } else await self.clients.openWindow(target.href);
  })());
});
