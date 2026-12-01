/** Measurement, live section and mass properties (F-16, F-30) on a part of known size. */

import { expect, test } from "@playwright/test";
import { watchForErrors } from "./helpers";
import { boxesStl, countPixels, loadSample, openPrep, shot } from "./mjfPrepHelpers";

test("measures a known box, sections it, and shows its mass properties", async ({ page }) => {
  const assertQuiet = watchForErrors(page);
  await openPrep(page);
  await page.getByTestId("prep-file-input").setInputFiles({ name: "box.stl", mimeType: "model/stl", buffer: boxesStl([[0, 0, 0, 40, 25, 10]]) });
  await expect(page.getByTestId("prep-readiness")).toBeVisible({ timeout: 120_000 });

  // Mass properties: centre of gravity in the middle of a 40 × 25 × 10 box.
  await page.getByTestId("prep-mass").locator("summary").click();
  await expect(page.getByTestId("prep-mass-row-0")).toHaveText("20.00 · 12.50 · 5.00 mm");
  await expect(page.getByTestId("prep-mass-row-2")).toHaveText("3300 mm²");
  await expect(page.getByTestId("prep-mass-row-4")).toContainText("10.1 g");
  // The axis triad already has a few orange-ish pixels; count what is added.
  const plain = await countPixels(page, "orange");
  await page.getByTestId("prep-mass-show-cog").check();
  await expect.poll(() => countPixels(page, "orange"), { timeout: 15_000 }).toBeGreaterThan(plain + 30);
  await page.getByTestId("prep-mass-show-cog").uncheck();

  // Wall thickness under the middle of the view: one of the box's three sizes, to 0.01 mm.
  const viewer = await page.getByTestId("mjf-viewer").boundingBox();
  if (!viewer) throw new Error("viewer not laid out");
  const cx = viewer.x + viewer.width / 2, cy = viewer.y + viewer.height / 2;
  await page.getByTestId("prep-measure-toggle").click();
  await expect(page.getByTestId("prep-measure-hint")).toContainText("הקישו על נקודה");
  await page.mouse.click(cx, cy);
  await expect(page.getByTestId("prep-measure-result-0")).toContainText(/עובי: (10|25|40)\.00 מ״מ/);

  // Free distance takes two clicks and reports the components.
  await page.getByTestId("prep-measure-free").click();
  await page.mouse.click(cx - 40, cy);
  await expect(page.getByTestId("prep-measure-hint")).toContainText("נקודה שנייה");
  await page.mouse.click(cx + 40, cy);
  await expect(page.getByTestId("prep-measure-result-1")).toContainText(/מרחק: \d+\.\d\d מ״מ · ΔX/);
  // A hole tool on a part without holes explains itself.
  await page.getByTestId("prep-measure-hole").click();
  await page.mouse.click(cx, cy);
  await expect(page.getByTestId("prep-measure-hint")).toContainText("לא נמצאה שפה עגולה");
  await page.screenshot({ path: shot("measure-box") });
  await page.getByTestId("prep-measure-clear").click();
  await expect(page.getByTestId("prep-measure-list")).toHaveCount(0);

  // Section: the filled face has the analytic area.
  await page.getByTestId("prep-section-toggle").click();
  await page.getByTestId("prep-section-pos-input").fill("5");
  await expect(page.getByTestId("prep-section-area")).toContainText("1000.0 mm²");
  await expect.poll(() => countPixels(page, "orange"), { timeout: 15_000 }).toBeGreaterThan(2000);
  await page.getByTestId("prep-section-axis").selectOption("x");
  await expect(page.getByTestId("prep-section-area")).toContainText("250.0 mm²");
  await page.getByTestId("prep-section-flip").click();
  await page.screenshot({ path: shot("section-box") });
  await page.getByTestId("prep-section-toggle").click();
  await expect.poll(() => countPixels(page, "orange"), { timeout: 15_000 }).toBeLessThan(plain + 30);
  assertQuiet();
});

test("section through a real hollow part shows the bore as a hole", async ({ page }) => {
  const assertQuiet = watchForErrors(page);
  await openPrep(page);
  await loadSample(page, "nasa_mars2020_sample_tube.stl");
  await page.getByTestId("prep-section-toggle").click();
  await page.getByTestId("prep-section-axis").selectOption("y");
  const area = async (): Promise<number> => Number(((await page.getByTestId("prep-section-area").innerText()).match(/([\d.]+) mm²/) ?? [])[1]);
  await expect.poll(area, { timeout: 15_000 }).toBeGreaterThan(100);
  // Far less than the 23 × 142 mm silhouette: the bore is not filled in.
  expect(await area()).toBeLessThan(23 * 142 * 0.7);
  await page.screenshot({ path: shot("section-tube") });
  assertQuiet();
});
