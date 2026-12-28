import { type Page } from "@playwright/test";

export const PUNE = { name: "Pune", latitude: 18.52, longitude: 73.856, fullLabel: "Pune, Maharashtra, India", timezone: "Asia/Kolkata", country: "India", countryCode: "IN", state: "Maharashtra" };
const PIXEL = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

/** The base map and picture tiles are drawn from fixed files, so no outside service is called. */
export async function localMap(page: Page): Promise<void> {
  await page.context().route((url) => url.hostname !== "localhost", (route) => {
    const url = route.request().url();
    if (url.includes("/styles/")) return route.fulfill({ json: { version: 8, sources: {}, layers: [{ id: "background", type: "background", paint: { "background-color": "#dde3ea" } }] } });
    if (/tilecache|gibs/.test(url)) return route.fulfill({ body: PIXEL, contentType: "image/png" });
    return route.abort();
  });
}

export async function withPlace(page: Page, settings: Record<string, unknown> = {}): Promise<void> {
  await page.addInitScript((s) => { if (!localStorage.getItem("weathergpt:v3")) localStorage.setItem("weathergpt:v3", s); }, JSON.stringify({ place: PUNE, ...settings }));
}
