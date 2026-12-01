/**
 * Constraint sketch (F-19): draw, dimension, constrain, and the solver's
 * verdicts as the person sees them.
 */

import { expect, test } from "@playwright/test";
import { watchForErrors } from "./helpers";
import { clickSketch, dimension, drawPlateWithHole, openNewSketch } from "./editorSketchHelpers";

test.describe("constraint sketch", () => {
  test("draw a rectangle and a circle, dimension them, and reach 'fully defined'", async ({ page }) => {
    const assertSilent = watchForErrors(page);
    await openNewSketch(page);
    await expect(page.getByTestId("editor-sketch-status")).toContainText("הסקיצה ריקה");

    await drawPlateWithHole(page);

    const status = page.getByTestId("editor-sketch-status");
    await expect(status).toHaveAttribute("data-dof", "0");
    await expect(status).toContainText("מוגדרת במלואה ✓");
    await expect(status).toContainText("פרופיל סגור ✓");
    await expect(page.getByTestId("editor-sketch-legend")).toContainText("כחול = עדיין חופשי");
    // Nothing is left blue.
    await expect(page.locator('[data-testid="editor-sketch-canvas"] [data-state="free"]')).toHaveCount(0);
    await expect(page.getByTestId("editor-sketch-profile-fill")).toBeAttached();
    await page.screenshot({ path: "test-results/sketch-defined.png" });

    // A redundant constraint is refused, in words, and nothing changes.
    await page.getByTestId("editor-sketch-tool-select").click();
    await clickSketch(page, 20, 20);
    await page.getByTestId("editor-sketch-con-horizontal").click();
    const refused = page.getByTestId("editor-sketch-refused");
    await expect(refused).toContainText("האילוץ לא נוסף");
    await expect(refused).toContainText("הסקיצה נשארה כפי שהייתה");
    await page.getByTestId("editor-sketch-show-conflict").click();
    await expect(page.locator('[data-testid="editor-sketch-canvas"] [data-state="conflict"]').first()).toBeAttached();
    await expect(status).toHaveAttribute("data-dof", "0");

    // Removing a dimension from the list frees exactly one degree of freedom.
    await page.getByTestId("editor-sketch-dim-remove-0").click();
    await expect(status).toHaveAttribute("data-dof", "1");
    await expect(status).toContainText("חסרה מידה או אילוץ אחד");
    await expect(page.locator('[data-testid="editor-sketch-canvas"] [data-state="free"]').first()).toBeAttached();
    await page.screenshot({ path: "test-results/sketch-underdefined.png" });

    // Finishing writes a layer; its properties report the same state.
    await page.getByTestId("editor-sketch-finish").click();
    await expect(page.getByTestId("editor-sketch-mode")).toBeHidden();
    await expect(page.getByTestId("editor-sketch-props-status")).toContainText("חסרות 1");
    assertSilent();
  });

  test("a contradictory dimension is rejected with the constraints it fights", async ({ page }) => {
    await openNewSketch(page);
    await page.getByTestId("editor-sketch-tool-rect").click();
    await clickSketch(page, 0, 0);
    await clickSketch(page, 12, 8);
    await dimension(page, [[6, 0]], "12");
    // The opposite side of a 12 mm rectangle cannot be 15 mm.
    await page.getByTestId("editor-sketch-tool-select").click();
    await clickSketch(page, 6, 8);
    await page.getByTestId("editor-sketch-dim").click();
    await page.getByTestId("editor-sketch-dim-input").fill("15");
    await page.getByTestId("editor-sketch-dim-input").press("Enter");
    const refused = page.getByTestId("editor-sketch-refused");
    await expect(refused).toContainText("המידה לא נוספה: הערך 15 סותר את");
    await expect(refused).toContainText("מרחק 12 מ״מ (קו 1)");
    await expect(page.getByTestId("editor-sketch-dims-list").locator("li")).toHaveCount(1);
  });

  test("mobile: the sketch is a viewer with editable dimension values", async ({ page }) => {
    // Draw on a desktop-sized window first, then look at it on a phone.
    await openNewSketch(page);
    await page.getByTestId("editor-sketch-tool-rect").click();
    await clickSketch(page, 0, 0);
    await clickSketch(page, 12, 8);
    await dimension(page, [[6, 0]], "30");

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByTestId("editor-sketch-desktop-only")).toHaveText("🖥זמין במחשב: ציור סקיצה והוספת אילוצים.");
    await expect(page.getByTestId("editor-sketch-tool-line")).toHaveCount(0);
    await expect(page.getByTestId("editor-sketch-dim")).toHaveCount(0);
    await expect(page.getByTestId("editor-sketch-con-horizontal")).toHaveCount(0);

    const field = page.getByTestId("editor-sketch-dim-0");
    await expect(field).toHaveValue("30");
    await field.fill("45");
    await field.press("Enter");
    await expect(field).toHaveValue("45");
    await expect(page.getByTestId("editor-sketch-status")).toHaveAttribute("data-dof", "1");
    await page.screenshot({ path: "test-results/sketch-mobile.png" });
    // Removing a constraint from the list is allowed on a phone.
    await page.getByTestId("editor-sketch-con-remove-0").click();
    await expect(page.getByTestId("editor-sketch-status")).toHaveAttribute("data-dof", "2");
  });
});
