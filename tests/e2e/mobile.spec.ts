import { expect, test } from "@playwright/test";
import { localMap, withPlace } from "./helpers";

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, serviceWorkers: "block" });

test("the More panel on a phone opens, stays open and leads to its pages", async ({ page }) => {
  await localMap(page);
  await withPlace(page);
  await page.goto("/");
  await expect(page.getByTestId("place")).toHaveText("Pune");
  const more = page.getByRole("button", { name: "More" });
  const panel = page.getByRole("navigation", { name: "More" });

  await more.tap();
  await expect(panel).toBeVisible();
  // It used to close itself right after it opened.
  await page.waitForTimeout(500);
  await expect(panel).toBeVisible();
  await expect(more).toHaveAttribute("aria-expanded", "true");

  await page.getByTestId("more-backdrop").tap({ position: { x: 100, y: 100 } });
  await expect(panel).toBeHidden();

  for (const [link, address] of [["Intelligence", "intelligence"], ["My agents", "agents"], ["Alerts", "alerts"], ["Saved places", "places"], ["Settings", "settings"]]) {
    await more.tap();
    await panel.getByRole("link", { name: link }).tap();
    await expect(page).toHaveURL(new RegExp(`#/${address}$`));
    await expect(panel).toBeHidden();
  }
});
