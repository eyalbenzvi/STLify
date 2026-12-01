/**
 * Sketch → extrude → timeline (F-20, F-21): the journey from a drawn profile
 * to a body whose size follows its dimensions.
 */

import { expect, test, type Page } from "@playwright/test";
import { readDimensions, waitForModelChange, watchForErrors } from "./helpers";
import { clickSketch, dimension, drawPlateWithHole, openNewSketch } from "./editorSketch.spec";

/** Sketch a 40 × 20 plate with a hole and extrude it 10 mm. */
async function buildPlate(page: Page): Promise<string> {
  await openNewSketch(page);
  await drawPlateWithHole(page);
  await page.getByTestId("editor-sketch-finish").click();
  await expect(page.getByTestId("editor-sketch-mode")).toBeHidden();
  await page.getByTestId("editor-tool-extrude").click();
  await expect(page.getByTestId("editor-extrude-form")).toBeVisible();
  await page.getByTestId("editor-extrude-apply").click();
  await expect(page.getByTestId("viewport-dimensions")).toBeVisible({ timeout: 60_000 });
  return readDimensions(page);
}

async function setField(page: Page, testId: string, value: string): Promise<void> {
  const field = page.getByTestId(testId);
  await field.fill(value);
  await field.press("Enter");
}

test.describe("extrude and the timeline", () => {
  test("extrude a dimensioned sketch, then drive the body from the timeline", async ({ page }) => {
    const assertSilent = watchForErrors(page);
    const created = await buildPlate(page);
    expect(created).toContain("40.0 × 20.0 × 10.0");

    const timeline = page.getByTestId("editor-timeline");
    await expect(timeline.getByTestId("editor-timeline-item-0")).toContainText("סקיצה 1");
    await expect(timeline.getByTestId("editor-timeline-item-1")).toContainText("הוצאה 1");
    await expect(timeline.getByTestId("editor-timeline-status-1")).toHaveText("תקין");

    // An early dimension (the sketch's width) changes the final body.
    await setField(page, "editor-timeline-dim-0-0", "60");
    const widened = await waitForModelChange(page, created);
    expect(widened).toContain("60.0 × 20.0 × 10.0");

    // The feature's own value, edited in place.
    await setField(page, "editor-timeline-value-1", "25");
    const deeper = await waitForModelChange(page, widened);
    expect(deeper).toContain("60.0 × 20.0 × 25.0");
    await page.screenshot({ path: "test-results/timeline-ok.png" });

    // A value the sketch cannot take is refused in place; the body stays.
    await setField(page, "editor-timeline-dim-0-0", "-5");
    await expect(timeline).toContainText("מידה אינה יכולה להיות שלילית");
    expect(await readDimensions(page)).toBe(deeper);

    // "Build up to here": step back before the extrusion and forward again.
    await page.getByTestId("editor-timeline-back").click();
    await expect(page.getByTestId("editor-timeline-rollback")).toBeVisible();
    await expect(timeline.getByTestId("editor-timeline-status-1")).toHaveText("לא נבנה");
    await expect(page.getByTestId("viewport-dimensions")).toBeHidden({ timeout: 30_000 });
    await page.getByTestId("editor-timeline-forward").click();
    await expect(page.getByTestId("viewport-dimensions")).toBeVisible({ timeout: 30_000 });
    await expect(timeline.getByTestId("editor-timeline-status-1")).toHaveText("תקין");

    // Suppress and restore the feature.
    await page.getByTestId("editor-timeline-suppress-1").click();
    await expect(timeline.getByTestId("editor-timeline-status-1")).toHaveText("מושבת");
    await page.getByTestId("editor-timeline-suppress-1").click();
    await expect(timeline.getByTestId("editor-timeline-status-1")).toHaveText("תקין");
    assertSilent();
  });

  test("a feature whose profile is opened fails visibly, and one click takes it back", async ({ page }) => {
    await buildPlate(page);
    // Open the sketch and delete one side of the rectangle.
    await page.getByTestId("editor-timeline-edit-0").click();
    await expect(page.getByTestId("editor-sketch-panel")).toBeVisible();
    await page.getByTestId("editor-sketch-tool-select").click();
    await clickSketch(page, 20, 20);
    await page.getByTestId("editor-sketch-delete").click();
    await expect(page.getByTestId("editor-sketch-status")).toContainText("הפרופיל פתוח: לא ניתן להוציא ממנו גוף");
    await page.getByTestId("editor-sketch-finish").click();

    const refused = page.getByTestId("editor-timeline-refused");
    await expect(refused).toContainText("'הוצאה 1' נכשל", { timeout: 30_000 });
    await expect(refused).toContainText("הפרופיל פתוח בנקודה");
    await expect(page.getByTestId("editor-timeline-status-1")).toHaveText("✕ נכשל");
    await expect(page.getByTestId("editor-timeline-item-1")).toHaveAttribute("role", "alert");
    await page.screenshot({ path: "test-results/timeline-failed.png" });

    // The extrude tool explains the same thing instead of offering a form.
    await page.getByTestId("editor-timeline-select-0").click();
    await page.getByTestId("editor-tool-extrude").click();
    await expect(page.getByTestId("editor-extrude-refused")).toContainText("ההוצאה לא נוצרה");
    await expect(page.getByTestId("editor-extrude-open-sketch")).toBeVisible();

    await page.getByTestId("editor-timeline-revert").click();
    await expect(page.getByTestId("editor-timeline-status-1")).toHaveText("תקין", { timeout: 30_000 });
    await expect(page.getByTestId("viewport-dimensions")).toContainText("40.0 × 20.0 × 10.0");
  });

  test("cut a second sketch through the body, and revolve a profile", async ({ page }) => {
    await buildPlate(page);
    // A second sketch: one circle, cut through the plate.
    await page.getByTestId("editor-create-sketch").click();
    await page.getByTestId("editor-sketch-plane-confirm").click();
    await page.getByTestId("editor-sketch-tool-circle").click();
    await page.getByTestId("editor-sketch-coords").fill("30,10");
    await page.getByTestId("editor-sketch-coords").press("Enter");
    await page.getByTestId("editor-sketch-coords").fill("@3,0");
    await page.getByTestId("editor-sketch-coords").press("Enter");
    await page.getByTestId("editor-sketch-finish").click();
    await page.getByTestId("editor-tool-extrude").click();
    await page.getByTestId("editor-extrude-mode").selectOption("cut");
    await expect(page.getByTestId("editor-extrude-target")).toHaveValue(/.+/);
    await page.getByTestId("editor-extrude-through").check();
    await page.getByTestId("editor-extrude-apply").click();
    await expect(page.getByTestId("editor-timeline-item-3")).toContainText("חיסור 1");
    await expect(page.getByTestId("editor-timeline-status-3")).toHaveText("תקין");
    // Still one part of the same size: the cut went INTO the plate.
    await expect(page.getByTestId("viewport-dimensions")).toHaveText(/40\.0 × 20\.0 × 10\.0 mm$/);

    // Revolve the same circle about the sketch's vertical axis: a torus-like ring.
    await page.getByTestId("editor-timeline-select-2").click();
    await page.getByTestId("editor-tool-revolve").click();
    await page.getByTestId("editor-revolve-axis").selectOption("v");
    await page.getByTestId("editor-revolve-apply").click();
    await expect(page.getByTestId("editor-timeline-item-4")).toContainText("סיבוב 1");
    await expect(page.getByTestId("viewport-dimensions")).toContainText("2 parts", { timeout: 60_000 });
    await expect(page.getByTestId("editor-timeline-status-4")).toHaveText("תקין");
  });

  test("mobile: timeline values are editable, drawing and reordering are desktop-only", async ({ page }) => {
    const created = await buildPlate(page);
    await page.setViewportSize({ width: 390, height: 844 });

    await expect(page.getByTestId("editor-timeline")).toBeVisible();
    await expect(page.getByTestId("editor-timeline-desktop-only")).toHaveText("🖥זמין במחשב: עריכה מלאה של פעולות ושינוי הסדר שלהן.");
    await expect(page.getByTestId("editor-timeline-up-1")).toHaveCount(0);
    await expect(page.getByTestId("editor-timeline-edit-1")).toHaveCount(0);

    await setField(page, "editor-timeline-value-1", "15");
    const changed = await waitForModelChange(page, created);
    expect(changed).toContain("40.0 × 20.0 × 15.0");
    await setField(page, "editor-timeline-dim-0-1", "30");
    expect(await waitForModelChange(page, changed)).toContain("40.0 × 30.0 × 15.0");
    await page.screenshot({ path: "test-results/timeline-mobile.png" });

    // The sketch itself: a viewer, with the drawing tools replaced by the line.
    await page.getByTestId("editor-timeline-select-0").click();
    await page.getByTestId("editor-sketch-edit").click();
    await expect(page.getByTestId("editor-sketch-desktop-only")).toContainText("זמין במחשב: ציור סקיצה והוספת אילוצים.");
    await expect(page.getByTestId("editor-sketch-tool-rect")).toHaveCount(0);
  });
});
