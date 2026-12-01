/**
 * Design rules, mesh quality and bodies (F-31, F-32, F-33) in a real browser,
 * on real sample parts.
 */

import { expect, test } from "@playwright/test";
import { watchForErrors } from "./helpers";
import { boxesStl, countPixels, kpiNumber, loadSample, openPrep, shot } from "./mjfPrepHelpers";

test("design rules: grouped findings, marks on the part, editable thresholds and the hole fix", async ({ page }) => {
  const assertQuiet = watchForErrors(page);
  await openPrep(page);
  await loadSample(page, "nasa_fablab_artifact.stl");

  // Findings come in groups with a counter; a long group is folded after five.
  const rulesGroup = page.getByTestId("prep-findings-group-rules");
  await expect(rulesGroup).toContainText("כללי תכן");
  await expect(page.getByTestId("prep-findings-group-mesh")).toContainText("רשת");
  await expect(rulesGroup.locator("li")).toHaveCount(5);
  await page.getByTestId("prep-findings-more-rules").click();
  expect(await rulesGroup.locator("li").count()).toBeGreaterThan(5);

  // The test artifact has a 0.25 mm hole, pins down to 0.25 mm, and blind
  // holes 8 mm deep of which three (Ø0.25, Ø1, Ø2) are deeper than 3 diameters.
  await expect(page.getByTestId("prep-finding-small-hole")).toContainText("0.25");
  await expect(page.getByTestId("prep-finding-thin-pin")).toContainText("Ø0.25");
  await expect(page.getByTestId("prep-finding-deep-blind-hole")).toContainText("3 חורים עיוורים עמוקים");
  await expect(page.getByTestId("prep-finding-deep-blind-hole")).toContainText("פי 32.0");
  await expect(page.getByTestId("prep-hint-deep-blind-hole")).toContainText("0.75");

  // Marked on the part, and the camera steps through the occurrences.
  await page.getByTestId("prep-show-thin-pin").click();
  await expect(page.getByTestId("prep-legend")).toContainText("מתחת לסף");
  await page.getByTestId("prep-finding-next-thin-pin").click();
  await expect(page.getByTestId("prep-finding-thin-pin")).toContainText("1 מתוך 3");
  await expect.poll(() => countPixels(page, "red"), { timeout: 15_000 }).toBeGreaterThan(150);
  await page.screenshot({ path: shot("rules-thin-pin") });

  // A threshold is a setting: with a 0.2 mm pin limit the pins pass.
  await page.getByTestId("prep-rules").locator("summary").click();
  await page.getByTestId("prep-rule-minPinDiameterMm").fill("0.2");
  await page.getByTestId("prep-rule-minPinDiameterMm").blur();
  await expect(page.getByTestId("prep-finding-thin-pin")).toHaveCount(0, { timeout: 120_000 });
  await expect(page.getByTestId("prep-rules")).toContainText("שונה מברירת המחדל (1)");
  await page.getByTestId("prep-rules-reset").click();
  await page.getByTestId("prep-findings-more-rules").click();
  await expect(page.getByTestId("prep-finding-thin-pin")).toBeVisible({ timeout: 120_000 });

  // The small hole is drilled out to the minimum and the finding goes away.
  await page.getByTestId("prep-fix-small-hole").click();
  await expect(page.getByTestId("prep-message-ok")).toContainText("הוגדל ל-1 מ״מ", { timeout: 120_000 });
  await expect(page.getByTestId("prep-finding-small-hole")).toHaveCount(0);
  await page.screenshot({ path: shot("rules-after-hole-fix") });
  assertQuiet();
});

test("bodies: overlap volume, union, and the 0.7 mm clearance", async ({ page }) => {
  const assertQuiet = watchForErrors(page);
  await openPrep(page);
  // Two 20 mm cubes sharing a 10 mm corner: 1.00 cm³ of overlap, 15 cm³ united.
  await page.getByTestId("prep-file-input").setInputFiles({
    name: "overlap.stl",
    mimeType: "model/stl",
    buffer: boxesStl([[0, 0, 0, 20, 20, 20], [10, 10, 10, 20, 20, 20]]),
  });
  await expect(page.getByTestId("prep-readiness")).toBeVisible({ timeout: 120_000 });
  await expect(page.getByTestId("prep-findings-group-bodies")).toBeVisible();
  await expect(page.getByTestId("prep-finding-bodies-overlap")).toContainText("1.00 סמ״ק");
  await page.getByTestId("prep-show-bodies-overlap").click();
  await expect.poll(() => countPixels(page, "red"), { timeout: 15_000 }).toBeGreaterThan(500);
  await page.screenshot({ path: shot("bodies-overlap") });
  await page.getByTestId("prep-fix-bodies-overlap").click();
  await expect(page.getByTestId("prep-message-ok")).toContainText("אוחדו", { timeout: 120_000 });
  await expect(page.getByTestId("prep-finding-bodies-overlap")).toHaveCount(0);
  expect(await kpiNumber(page, "kpi-volume")).toBeCloseTo(15, 1);

  // 0.6 mm apart passed the old 0.5 mm rule; it is flagged against 0.7 mm.
  await page.getByTestId("step-load").click();
  await page.getByTestId("prep-file-input").setInputFiles({
    name: "close.stl",
    mimeType: "model/stl",
    buffer: boxesStl([[0, 0, 0, 20, 20, 20], [20.6, 5, 5, 10, 10, 10]]),
  });
  await expect(page.getByTestId("prep-finding-bodyClearance")).toContainText("0.60", { timeout: 120_000 });
  await expect(page.getByTestId("prep-finding-bodyClearance")).toContainText("מינימום 0.7");
  // TPU asks for 1 mm.
  await page.getByTestId("material-select").selectOption("tpu01");
  await expect(page.getByTestId("prep-finding-bodyClearance")).toContainText("מינימום 1", { timeout: 120_000 });
  assertQuiet();
});

test("mesh quality: short edges on a real part are counted and cleaned without changing its volume", async ({ page }) => {
  const assertQuiet = watchForErrors(page);
  await openPrep(page);
  await loadSample(page, "nasa_mars2020_wheel.stl");
  const before = await kpiNumber(page, "kpi-volume");
  await expect(page.getByTestId("prep-finding-short-edges")).toContainText("393");
  await page.getByTestId("prep-show-short-edges").click();
  await expect(page.getByTestId("prep-legend")).toContainText("משולשים בעייתיים");
  await page.screenshot({ path: shot("mesh-short-edges") });
  await page.getByTestId("prep-fix-short-edges").click();
  await expect(page.getByTestId("prep-message-ok").or(page.getByTestId("prep-message-warn"))).toContainText("הנפח לא השתנה", { timeout: 180_000 });
  expect(await kpiNumber(page, "kpi-volume")).toBeCloseTo(before, 1);
  // What the clean-up could not remove is still listed, with the smaller count.
  await expect(page.getByTestId("prep-finding-short-edges")).not.toContainText("393");
  assertQuiet();
});
