import { expect, test } from "@playwright/test";
import { localMap, withPlace } from "./helpers";

test.describe("location problems", () => {
  test.use({ serviceWorkers: "block" });

  test("a refused permission is explained and search still works", async ({ page }) => {
    await page.goto("/");
    await page.locator("main").getByRole("button", { name: "Use my current location" }).click();
    await expect(page.getByRole("main")).toContainText("Location access is blocked");
    await page.locator("main").getByRole("button", { name: "Search manually" }).click();
    const box = page.locator("main").getByRole("combobox");
    await box.fill("Pune");
    await expect(page.getByRole("option")).toHaveCount(1);
    await box.press("ArrowDown");
    await box.press("Enter");
    await expect(page.getByTestId("place")).toHaveText("Pune");
  });

  for (const [code, text] of [[2, "could not find its position"], [3, "took too long"]] as const) {
    test(`geolocation error ${code} is explained`, async ({ page }) => {
      await page.addInitScript((c) => { navigator.geolocation.getCurrentPosition = (_ok, bad) => bad?.({ code: c } as GeolocationPositionError); }, code);
      await page.goto("/");
      await page.locator("main").getByRole("button", { name: "Use my current location" }).click();
      await expect(page.getByRole("main")).toContainText(text);
    });
  }

  test("a rough position is not used without asking", async ({ page }) => {
    await page.addInitScript(() => {
      navigator.geolocation.getCurrentPosition = (ok) => ok({ coords: { latitude: 18.52, longitude: 73.85, accuracy: 25_000 }, timestamp: Date.now() } as GeolocationPosition);
    });
    await page.goto("/");
    await page.locator("main").getByRole("button", { name: "Use my current location" }).click();
    const use = page.getByRole("button", { name: "Yes, use it" });
    await expect(use).toBeVisible();
    await expect(page.getByTestId("place")).toHaveCount(0);
    await use.click();
    await expect(page.getByTestId("place")).toHaveText("Pune");
  });
});

test.describe("every provider is down", () => {
  test.use({ baseURL: "http://localhost:4174", serviceWorkers: "block" });

  test("the app says so and invents nothing", async ({ page }) => {
    await withPlace(page);
    await page.goto("/");
    const main = page.getByRole("main");
    await expect(main).toContainText(/unavailable|could not/i);
    await expect(page.locator('[data-state="LIVE"], [data-state="DEMO"]')).toHaveCount(0);
    await expect(main).not.toContainText(/\b0°/);
    await expect(main).not.toContainText("No active official warnings");
    await page.goto("/#/alerts");
    await expect(main).toContainText("could not be checked");
    await page.goto("/#/assistant");
    await page.locator("textarea").fill("Will it rain in Pune tomorrow?");
    await page.locator("textarea").press("Enter");
    const answer = page.getByTestId("answer").or(page.getByRole("button", { name: "Try again" }));
    await expect(answer.first()).toBeVisible();
    await expect(main).not.toContainText(/\d+ ?%/);
  });
});

test("without a connection, saved copies are shown and never called live", async ({ page, context }) => {
  await localMap(page);
  // A slow first answer arrives after the service worker has taken over. It must be saved as well.
  let first = true;
  await page.route("**/api/v1/weather?*", async (route) => { if (first) { first = false; await new Promise((r) => setTimeout(r, 1500)); } await route.continue(); });
  await withPlace(page);
  await page.goto("/");
  await expect(page.getByTestId("temperature")).toHaveText("24°");
  await page.waitForFunction(async () => (await (await caches.open("weathergpt-3-data")).keys()).some((r) => new URL(r.url).pathname === "/api/v1/weather") && (await (await caches.open("weathergpt-3-shell")).keys()).some((r) => r.url.includes("/assets/v2-index-") && r.url.endsWith(".js")));
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByTestId("offline")).toBeVisible();
  await expect(page.getByTestId("temperature")).toHaveText("24°");
  await expect(page.locator('[data-state="LIVE"]')).toHaveCount(0);
  await expect(page.getByText(/Saved copy/).first()).toBeVisible();
  // Nothing private is kept, and forgetting the places removes the saved answers.
  const kept = await page.evaluate(async () => (await (await caches.open("weathergpt-3-data")).keys()).map((r) => new URL(r.url).pathname));
  expect(kept.filter((p) => /assistant|notifications|auth/.test(p))).toEqual([]);
  await context.setOffline(false);
  await page.goto("/#/settings");
  await page.getByRole("button", { name: "Forget all places" }).click();
  await expect.poll(() => page.evaluate(() => caches.has("weathergpt-3-data"))).toBe(false);
});

test.describe("accessibility and small screens", () => {
  test.use({ viewport: { width: 360, height: 740 }, serviceWorkers: "block" });

  for (const route of ["overview", "forecast", "map", "radar", "intelligence", "agents", "places", "air", "alerts", "history", "assistant", "trip", "farm", "outdoor", "compare", "settings"]) {
    test(`${route}: controls have names and nothing overflows`, async ({ page }) => {
      await localMap(page);
      await withPlace(page, { lang: "ta" });
      await page.goto(`/#/${route}`);
      await expect(page.getByRole("main").getByRole("heading").or(page.locator("canvas")).first()).toBeVisible();
      await page.waitForLoadState("networkidle").catch(() => undefined);
      const found = await page.evaluate(() => {
        const visible = (e: Element) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
        const name = (e: Element) => (e.getAttribute("aria-label") || (e.getAttribute("aria-labelledby") && document.getElementById(e.getAttribute("aria-labelledby")!)?.textContent) || e.textContent || (e as HTMLInputElement).labels?.[0]?.textContent || e.getAttribute("title") || "").trim();
        return {
          unnamed: [...document.querySelectorAll("button,a[href],input,select,textarea")].filter((e) => visible(e) && !name(e)).map((e) => e.outerHTML.slice(0, 160)),
          images: [...document.querySelectorAll("img:not([alt])")].length,
          overflow: document.documentElement.scrollWidth - window.innerWidth,
          lang: document.documentElement.lang,
        };
      });
      expect(found).toEqual({ unnamed: [], images: 0, overflow: 0, lang: "ta" });
    });
  }
});

test.describe("updates", () => {
  test.use({ serviceWorkers: "block" });
  test("a page that was open during an update loads the new version", async ({ page }) => {
    let asked = 0;
    await page.route(/assets\/v2-Assistant-.*\.js/, (r) => (asked++ === 0 ? r.fulfill({ status: 404, body: "" }) : r.continue()));
    await withPlace(page);
    await page.goto("/");
    await page.getByRole("link", { name: "AI assistant" }).first().click();
    await expect(page.locator("textarea")).toBeVisible();
    expect(asked).toBeGreaterThan(1);
  });

  const missing = { status: 404, contentType: "text/plain", headers: { "Cache-Control": "public, max-age=31536000, immutable" }, body: "" };
  for (const kind of ["js", "css"]) {
    test(`a ${kind} file that is missing for a moment after a release does not leave a broken page`, async ({ page }) => {
      let asked = 0;
      await page.route(new RegExp(`assets/v2-index-.*\\.${kind}$`), (r) => (asked++ < 2 ? r.fulfill(missing) : r.continue()));
      await page.goto("/");
      await expect(page.getByRole("heading", { level: 1 })).toHaveCSS("font-weight", "600");
      expect(asked).toBeGreaterThan(2);
    });
  }

  test("a page that cannot start says so and names the reason", async ({ page }) => {
    await page.route(/assets\/v2-index-.*\.js$/, (r) => r.fulfill(missing));
    await page.goto("/");
    const alert = page.getByRole("alert");
    await expect(alert).toContainText("could not load", { timeout: 40_000 });
    await expect(alert).toContainText(/missing file \/assets\/v2-index-/);
    await expect(alert.getByRole("button", { name: "Try again" })).toBeVisible();
  });

  test("a crash while drawing shows a message instead of a blank page", async ({ page }) => {
    await withPlace(page);
    await page.addInitScript(() => { Object.defineProperty(Intl, "NumberFormat", { value: class { format() { throw new Error("made to fail"); } } }); });
    await page.goto("/");
    await expect(page.getByRole("alert")).toContainText("made to fail");
  });
});
