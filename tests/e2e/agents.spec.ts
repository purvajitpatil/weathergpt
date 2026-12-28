import { expect, test } from "@playwright/test";
import { localMap, withPlace } from "./helpers";

test.use({ baseURL: "http://localhost:4175", serviceWorkers: "block" });

test("an AI answer is streamed, shows its data, and loses what the data does not support", async ({ page }) => {
  await withPlace(page);
  await page.goto("/#/assistant");
  await expect(page.getByTestId("ai-state")).toContainText("stand-in");
  await page.locator("textarea").fill("Will it rain in Pune in the next 24 hours?");
  await page.locator("textarea").press("Enter");
  const answer = page.getByTestId("answer");
  await expect(answer).toHaveAttribute("data-written-by", "model");
  await expect(answer).toContainText("Take an umbrella");
  await expect(page.getByTestId("tools").first()).toContainText("Hour by hour");
  await expect(page.getByRole("main")).not.toContainText("177");
  await expect(answer).toContainText("Removed because the data did not support it: 1");
  await answer.getByText(/^Based on/).click();
  await expect(answer).toContainText("Open-Meteo");
});

test("monitoring starts only after approval, runs, and can be paused, changed and deleted", async ({ page }) => {
  await withPlace(page);
  await page.goto("/#/assistant");
  await page.getByRole("button", { name: /^Tell me when the chance of rain/ }).click();
  const card = page.getByTestId("approval");
  await expect(card).toContainText("Pune");
  await expect(card).toContainText("Chance of rain at least 60%");
  await card.getByRole("button", { name: "Approve" }).click();
  await card.getByRole("link", { name: "My agents" }).click();

  const watches = page.getByTestId("watches");
  await expect(watches).toContainText("Active");
  await watches.getByRole("button", { name: "Check now" }).click();
  // The fixed test weather has a 90% chance of rain, so the first check has something to say.
  await expect(page.getByRole("main")).toContainText(/90 ?%/);
  await watches.getByRole("button", { name: "Pause" }).click();
  await expect(watches).toContainText("Paused");
  await page.reload();
  await expect(watches).toContainText("Paused");
  await watches.getByRole("button", { name: "Edit: Pune" }).click();
  const form = page.getByTestId("watch-form");
  await form.locator('input[type="number"]').fill("75");
  await form.getByRole("button", { name: "Save changes" }).click();
  await expect(watches).toContainText("75%");
  await watches.getByRole("button", { name: "Remove: Pune" }).click();
  await expect(page.getByRole("main")).toContainText("Nothing is monitored yet");
});

test("a watch can be made with the form, and what agents know can be deleted", async ({ page }) => {
  await localMap(page);
  await withPlace(page);
  await page.goto("/#/agents");
  await page.getByRole("button", { name: "Set up" }).click();
  await page.getByRole("button", { name: "New", exact: true }).click();
  const form = page.getByTestId("watch-form");
  await form.getByLabel("Tell me about").selectOption("wind_gust");
  await form.locator('input[type="number"]').fill("30");
  await form.getByRole("button", { name: "Start monitoring" }).click();
  await expect(page.getByTestId("watches")).toContainText("Gusts at least 30 km/h");
  await page.getByRole("button", { name: "Cycling" }).click();
  await expect(page.getByRole("button", { name: "Cycling" })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Delete what agents know" }).click();
  await expect(page.getByRole("button", { name: "Cycling" })).toHaveAttribute("aria-pressed", "false");
});

test("without the model service, the rules answer and say so", async ({ page }) => {
  await withPlace(page);
  await page.route("**/api/v1/assistant/stream", (r) => r.fulfill({ status: 503, json: { success: false, error: { code: "ai_service_unavailable", message: "The AI service did not answer." } } }));
  await page.goto("/#/assistant");
  await page.locator("textarea").fill("Will it rain in Pune tomorrow?");
  await page.locator("textarea").press("Enter");
  await expect(page.getByTestId("answer")).toHaveAttribute("data-written-by", "rules");
  await expect(page.getByTestId("answer")).toContainText("fixed rules");
});
