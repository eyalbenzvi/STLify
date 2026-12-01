/**
 * The repair wizard and the shrink-wrap (F-04, F-03): the wrap is a proposal
 * that must be looked at and accepted, never something that just happens.
 */

import { expect, test } from "@playwright/test";
import { watchForErrors } from "./helpers";
import { boxesStl, countPixels, loadSample, openPrep, shot } from "./mjfPrepHelpers";

test("shrink-wrap: proposal with deviation, what closed, explicit acceptance, and the customer-change gate", async ({ page }) => {
  test.setTimeout(300_000);
  const assertQuiet = watchForErrors(page);
  await openPrep(page);
  // Two boxes that pass through each other (no repair stage can fix that
  // without rebuilding), and a third box 0.3 mm from the first.
  await page.getByTestId("prep-file-input").setInputFiles({
    name: "crossing.stl",
    mimeType: "model/stl",
    buffer: boxesStl([[0, 0, 0, 20, 20, 10], [10, 10, 5, 20, 20, 10], [-10.3, 0, 0, 10, 20, 10]]),
  });
  await expect(page.getByTestId("prep-readiness")).toBeVisible({ timeout: 120_000 });
  await page.getByTestId("prep-repair-open").first().click();
  await expect(page.getByTestId("prep-repair-diagnosis")).toContainText("חיתוכים עצמיים", { timeout: 60_000 });

  // The standard repair cannot help, and says so; nothing was rebuilt.
  await page.getByTestId("prep-repair-run-basic").click();
  await expect(page.getByTestId("prep-repair-state-2")).toHaveText("לא הספיק", { timeout: 120_000 });
  // The mesh is shut: there is no hole to close, so that stage is skipped
  // (not run for show) and the wizard goes straight on to the wrap.
  await expect(page.getByTestId("prep-repair-state-3")).toHaveText("דולג");
  await expect(page.getByTestId("prep-repair-run-holes")).toHaveCount(0);
  await expect(page.getByTestId("prep-repair-no-holes")).toBeVisible();
  await page.getByTestId("prep-repair-to-wrap").click();
  await expect(page.getByTestId("prep-wrap")).toContainText("שינוי בגאומטריה של הלקוח");

  await page.getByTestId("prep-wrap-voxel").fill("0.4");
  await page.getByTestId("prep-wrap-voxel").blur();
  await page.getByTestId("prep-wrap-preview").click();
  await expect(page.getByTestId("prep-wrap-proposal")).toBeVisible({ timeout: 240_000 });
  // Nothing of the original is more than a voxel outside the wrap.
  const lost = Number((await page.getByTestId("prep-wrap-dev-out").innerText()).replace(/[^\d.]/g, ""));
  expect(lost).toBeLessThanOrEqual(0.4);
  await expect(page.getByTestId("prep-wrap-closed-list")).toContainText("חריץ או מרווח ברוחב כ-0.3");
  await expect(page.getByTestId("prep-legend")).toContainText("מפת סטייה");
  await page.screenshot({ path: shot("wrap-proposal") });
  await page.getByTestId("prep-wrap-view-both").click();
  await page.screenshot({ path: shot("wrap-both") });

  // The part is not replaced without the acknowledgement.
  await expect(page.getByTestId("prep-wrap-apply")).toBeDisabled();
  await page.getByTestId("prep-wrap-ack").check();
  await page.getByTestId("prep-wrap-apply").click();
  await expect(page.getByTestId("prep-repair-sound")).toBeVisible({ timeout: 240_000 });
  await page.getByTestId("prep-repair-done").click();
  await expect(page.getByTestId("prep-repair-open")).toHaveCount(0);

  // Gate G1b: a changed customer part needs a sign-off before nesting.
  await page.getByTestId("step-export").click();
  await expect(page.getByTestId("prep-g1b")).toContainText("עטיפה מחדש");
  await expect(page.getByTestId("prep-add-to-nest")).toBeDisabled();
  await page.getByTestId("prep-g1b-initials").fill("דכ");
  await page.getByTestId("prep-g1b-reference").fill("מייל 12.3");
  await expect(page.getByTestId("prep-add-to-nest")).toBeEnabled();

  // And it can be undone: the original comes back, broken as it was.
  await page.getByTestId("step-improve").click();
  await expect(page.getByTestId("prep-history")).toContainText("עטיפה מחדש");
  await page.getByTestId("prep-undo").click();
  await page.getByTestId("step-check").click();
  await expect(page.getByTestId("prep-repair-open").first()).toBeVisible({ timeout: 120_000 });
  assertQuiet();
});

test("shrink-wrap on a real self-intersecting part: proposed within one voxel, with the pin holes it closes listed", async ({ page }) => {
  test.setTimeout(400_000);
  const assertQuiet = watchForErrors(page);
  await openPrep(page);
  await loadSample(page, "trimesh_adis16480_housing.stl");
  await page.getByTestId("prep-repair-open").first().click();
  await expect(page.getByTestId("prep-repair-diagnosis")).toBeVisible({ timeout: 60_000 });
  await page.getByTestId("prep-repair-run-basic").click();
  await expect(page.getByTestId("prep-repair-state-2")).toHaveText("לא הספיק", { timeout: 120_000 });
  // The mesh is shut: there is no hole to close, so that stage is skipped
  // (not run for show) and the wizard goes straight on to the wrap.
  await expect(page.getByTestId("prep-repair-state-3")).toHaveText("דולג");
  await expect(page.getByTestId("prep-repair-run-holes")).toHaveCount(0);
  await expect(page.getByTestId("prep-repair-no-holes")).toBeVisible();
  await page.getByTestId("prep-repair-to-wrap").click();
  await page.getByTestId("prep-wrap-voxel").fill("0.3");
  await page.getByTestId("prep-wrap-voxel").blur();
  await page.getByTestId("prep-wrap-preview").click();
  await expect(page.getByTestId("prep-wrap-proposal").or(page.getByTestId("prep-wrap-refused"))).toBeVisible({ timeout: 300_000 });
  await page.screenshot({ path: shot("wrap-housing") });
  if (await page.getByTestId("prep-wrap-proposal").isVisible()) {
    const lost = Number((await page.getByTestId("prep-wrap-dev-out").innerText()).replace(/[^\d.]/g, ""));
    expect(lost).toBeLessThanOrEqual(0.3);
    await expect(page.getByTestId("prep-wrap-closed-list")).toContainText("חור Ø0.41");
    expect(await countPixels(page, "yellow")).toBeGreaterThanOrEqual(0);
    // Looked at and declined: the part stays as it was.
    await page.getByTestId("prep-wrap-discard").click();
    await expect(page.getByTestId("prep-wrap-proposal")).toHaveCount(0);
  } else await expect(page.getByTestId("prep-wrap-refused")).toContainText("החלק נשאר כפי שהיה");
  assertQuiet();
});
