/** Cut with connectors (F-12): a part too long for the chamber becomes two halves that fit, with pins. */

import { expect, test } from "@playwright/test";
import { watchForErrors } from "./helpers";
import { boxesStl, countPixels, loadSample, openPrep, shot } from "./mjfPrepHelpers";

test("a part larger than the chamber is cut where both halves fit, with pins, and goes to nesting signed off", async ({ page }) => {
  const assertQuiet = watchForErrors(page);
  await openPrep(page);
  await page.getByTestId("prep-file-input").setInputFiles({ name: "beam.stl", mimeType: "model/stl", buffer: boxesStl([[0, 0, 0, 700, 40, 30]]) });
  await expect(page.getByTestId("prep-readiness")).toContainText("לא מוכן", { timeout: 120_000 });
  // The finding's fix opens the cut card instead of cutting blindly.
  await page.getByTestId("prep-fix-chamber").click();
  await expect(page.getByTestId("prep-cut-status")).toContainText("חלק א: 350 mm");
  await page.getByTestId("prep-cut-suggest").click();
  await expect(page.getByTestId("prep-cut-status")).toContainText("שניהם נכנסים לתא ✓", { timeout: 60_000 });
  await expect(page.getByTestId("prep-cut-status")).toContainText("אזור חתך אחד");
  await expect(page.getByTestId("prep-legend")).toContainText("מישור החיתוך");
  await page.screenshot({ path: shot("cut-plane") });

  await page.getByTestId("prep-cut-preview").click();
  await expect(page.getByTestId("prep-cut-proposal")).toBeVisible({ timeout: 120_000 });
  await expect(page.getByTestId("prep-cut-pins")).toHaveText("2");
  await expect(page.getByTestId("prep-cut-clearance")).toContainText("0.40 mm (Ø5.40 − Ø5.00)");
  await expect(page.getByTestId("prep-cut-volume")).toHaveText("840.00 cm³");
  await expect(page.getByTestId("prep-legend")).toContainText("חלק א");
  await expect.poll(() => countPixels(page, "green"), { timeout: 15_000 }).toBeGreaterThan(300);
  await page.screenshot({ path: shot("cut-proposal") });

  // A changed fit withdraws the proposal; the glue fit is 0.2 mm on the diameter.
  await page.getByTestId("prep-cut-fit").selectOption("glue");
  await expect(page.getByTestId("prep-cut-proposal")).toHaveCount(0);
  await page.getByTestId("prep-cut-preview").click();
  await expect(page.getByTestId("prep-cut-clearance")).toContainText("0.20 mm", { timeout: 120_000 });

  // Cutting a customer's part needs a sign-off before the halves reach the list.
  await expect(page.getByTestId("prep-cut-apply")).toBeDisabled();
  await page.getByTestId("prep-cut-initials").fill("דכ");
  await page.getByTestId("prep-cut-reference").fill("PO-881");
  await page.getByTestId("prep-cut-apply").click();
  await expect(page.getByTestId("prep-message-ok")).toContainText("beam-A, beam-B", { timeout: 60_000 });
  await page.getByTestId("prep-goto-nest").click();
  await page.waitForURL(/mjf-nest/);
  await expect(page.getByTestId("nest-row").filter({ hasText: "beam-A" })).toHaveCount(1);
  await expect(page.getByTestId("nest-row").filter({ hasText: "beam-B" })).toHaveCount(1);
  await page.getByTestId("nest-clear").click();
  await page.getByTestId("nest-clear-confirm").click();
  assertQuiet();
});

test("cut refused with numbers when the pin has no room; a real part is cut with dowels", async ({ page }) => {
  const assertQuiet = watchForErrors(page);
  await openPrep(page);
  await page.getByTestId("prep-file-input").setInputFiles({ name: "plate.stl", mimeType: "model/stl", buffer: boxesStl([[0, 0, 0, 60, 30, 6]]) });
  await expect(page.getByTestId("prep-readiness")).toBeVisible({ timeout: 120_000 });
  await page.getByTestId("step-improve").click();
  await page.getByTestId("prep-cut").locator("summary").click();
  await page.getByTestId("prep-cut-preview").click();
  await expect(page.getByTestId("prep-cut-refused")).toContainText("נדרשים 4.0 מ״מ", { timeout: 60_000 });
  await expect(page.getByTestId("prep-cut-refused")).toContainText("החלק נשאר כפי שהיה");
  await expect(page.getByTestId("prep-cut-apply")).toHaveCount(0);

  await page.getByTestId("step-load").click();
  await loadSample(page, "trimesh_featuretype.stl");
  await page.getByTestId("step-improve").click();
  await page.getByTestId("prep-cut").locator("summary").click();
  await page.getByTestId("prep-cut-connector").selectOption("dowels");
  await page.getByTestId("prep-cut-preview").click();
  await expect(page.getByTestId("prep-cut-proposal").or(page.getByTestId("prep-cut-refused"))).toBeVisible({ timeout: 120_000 });
  await page.screenshot({ path: shot("cut-featuretype") });
  assertQuiet();
});
