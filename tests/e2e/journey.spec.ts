import { expect, test } from "@playwright/test";
import { localMap } from "./helpers";

test.use({ permissions: ["geolocation"], geolocation: { latitude: 18.5204, longitude: 73.8567, accuracy: 40 }, serviceWorkers: "block" });

test("the whole journey, from first visit to a remembered favourite", async ({ page, context }) => {
  const problems: string[] = [];
  page.on("pageerror", (e) => problems.push(String(e)));
  await localMap(page);

  await test.step("1. open the app: no place is assumed", async () => {
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Enable location to see weather around you." })).toBeVisible();
    await expect(page.getByTestId("place")).toHaveCount(0);
  });
  await test.step("2-3. enable location, and the place is named", async () => {
    await page.locator("main").getByRole("button", { name: "Use my current location" }).click();
    await expect(page.getByTestId("place")).toHaveText("Pune");
  });
  await test.step("4. the weather is shown with its state", async () => {
    await expect(page.getByTestId("temperature")).toHaveText("24°");
    await expect(page.getByTestId("data-status").first()).toHaveAttribute("data-state", "LIVE");
    await expect(page.getByText("Model estimate").first()).toBeVisible();
  });
  await test.step("5. hourly forecast", async () => {
    await page.getByRole("link", { name: "Forecast", exact: true }).first().click();
    await expect(page.getByRole("heading", { name: /Forecast · Pune/ })).toBeVisible();
    await expect(page.getByRole("img").or(page.locator("main svg")).first()).toBeVisible();
  });
  await test.step("6. world map", async () => {
    await page.getByRole("link", { name: "Weather map" }).first().click();
    await expect(page.locator("canvas.maplibregl-canvas")).toBeVisible();
    await expect(page.getByTestId("layer-info")).toContainText("Open-Meteo");
  });
  await test.step("7. select a city on the map", async () => {
    await page.locator("canvas.maplibregl-canvas").click({ position: { x: 480, y: 250 } });
    await expect(page.getByTestId("place-panel").getByRole("heading")).toHaveText("Pune");
  });
  await test.step("8. compare it with another city", async () => {
    await page.getByTestId("place-panel").getByRole("button", { name: "Compare" }).click();
    const box = page.locator("main").getByRole("combobox");
    await box.fill("London");
    // Two places have this name, so the app asks instead of choosing.
    await expect(page.getByRole("option")).toHaveCount(2);
    await box.press("Enter");
    await expect(page.getByText(/choose/i).first()).toBeVisible();
    await page.getByRole("option", { name: /England/ }).click();
    await page.locator("main").getByRole("button", { name: "Compare", exact: true }).click();
    await expect(page.getByTestId("comparison")).toContainText("London");
    await expect(page.getByTestId("comparison")).toContainText("Pune");
    // No connected source covers London, so the app does not claim that there are no warnings.
    await expect(page.getByTestId("comparison").getByRole("row", { name: /Official warnings/ })).toContainText("Unavailable");
  });
  await test.step("9. ask the assistant about rain", async () => {
    await page.getByRole("link", { name: "AI assistant" }).first().click();
    const box = page.locator("textarea");
    await box.fill("Will it rain in Pune in the next 24 hours?");
    await box.press("Enter");
    const answer = page.getByTestId("answer");
    await expect(answer).toContainText(/Pune/);
    await expect(answer).toContainText(/90 ?%/);
    await answer.getByText(/^Based on/).click();
    await expect(answer).toContainText("Open-Meteo");
  });
  await test.step("10. open the official alert", async () => {
    await page.getByRole("link", { name: "Alerts", exact: true }).first().click();
    const warning = page.getByTestId("warning");
    await expect(warning).toHaveCount(1);
    await expect(warning).toContainText("Test Weather Office");
    await expect(warning).toContainText("Avoid flooded roads.");
    const link = warning.getByRole("link");
    await expect(link).toHaveAttribute("href", /^https:\/\/sachet\.ndma\.gov\.in\//);
    const [opened] = await Promise.all([context.waitForEvent("page"), link.click()]);
    await opened.close();
  });
  await test.step("11. save the place", async () => {
    await page.getByRole("link", { name: "Overview" }).first().click();
    await page.getByRole("button", { name: "Save place" }).click();
    await expect(page.getByRole("button", { name: "Remove from saved places" })).toBeVisible();
  });
  await test.step("12. refresh: the place and the favourite are still there", async () => {
    await page.reload();
    await expect(page.getByTestId("place")).toHaveText("Pune");
    await expect(page.getByRole("button", { name: "Remove from saved places" })).toBeVisible();
  });
  expect(problems).toEqual([]);
});
