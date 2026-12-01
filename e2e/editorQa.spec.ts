/**
 * Regressions found by using the editor end to end (QA pass after the
 * parametric core and the mechanical-design operations were merged).
 *
 * Each test is the shortest journey that shows the defect it guards.
 */

import { expect, test, type Page } from "@playwright/test";
import {
  addFirstPrimitive,
  clickViewportCenter,
  openEditor,
  setNumberField,
  startBlank,
  watchForErrors,
} from "./helpers";
import { buildPlate, setField } from "./editorSketchHelpers";

/** A 40 × 40 × 20 box on an empty plate, selected. */
async function box40(page: Page): Promise<void> {
  await openEditor(page);
  await startBlank(page);
  await addFirstPrimitive(page, "תיבה");
  await setNumberField(page, "רוחב (X)", 40);
  await setNumberField(page, "עומק (Y)", 40);
  await expect(page.getByTestId("viewport-dimensions")).toContainText("40.0 × 40.0 × 20.0");
}

/** One through hole from the wizard at the picked point plus (u, v). */
async function addHole(page: Page, u: number, v: number, again: boolean): Promise<void> {
  if (again) await page.getByTestId("editor-hole-again").click();
  else await page.getByTestId("editor-tool-hole").click();
  await page.getByTestId("editor-hole-pick").click();
  await clickViewportCenter(page);
  await expect(page.getByTestId("editor-hole-pick-status")).toContainText("(");
  await setField(page, "editor-hole-u", String(u));
  await setField(page, "editor-hole-v", String(v));
  await page.getByTestId("editor-hole-preview").click();
  await page.getByTestId("editor-hole-apply").click();
  await expect(page.getByTestId("editor-hole-done")).toBeVisible();
}

test.describe("editor QA regressions, desktop", () => {
  test.use({ viewport: { width: 1500, height: 950 } });

  test("the header is one row and the undo list is named apart from the timeline", async ({ page }) => {
    await page.goto("/", { waitUntil: "networkidle" });
    const header = page.locator("header").first();
    const height = await header.evaluate((el) => el.getBoundingClientRect().height);
    expect(height, "header wraps to a second row").toBeLessThan(70);
    // The import buttons keep their full names for assistive tech.
    await expect(page.getByRole("button", { name: "ייבוא מודל" })).toBeVisible();
    await expect(page.getByRole("button", { name: "שיתוף בקישור" })).toBeVisible();
    await expect(page.getByTestId("editor-drawing-open")).toBeVisible();
    await expect(page.getByRole("heading", { name: "היסטוריית ביטולים" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "ציר זמן" })).toBeVisible();
    await expect(page.getByRole("heading", { name: "היסטוריה", exact: true })).toHaveCount(0);
  });

  test("of two holes, only the one that lost its face is reported failed, in the tools and in the timeline", async ({ page }) => {
    const assertSilent = watchForErrors(page);
    await box40(page);
    await addHole(page, -8, 0, false);
    await addHole(page, 15, 0, true);
    const ops = page.getByTestId("editor-timeline-ops-1");
    await expect(ops.locator("li")).toHaveCount(2);
    await expect(page.getByTestId("editor-timeline-op-1-0")).toHaveAttribute("data-state", "ok");
    await expect(page.getByTestId("editor-timeline-op-1-1")).toHaveAttribute("data-state", "ok");

    // Narrow the box: the second hole (15 mm from the middle) is now off the edge.
    await setNumberField(page, "רוחב (X)", 24);
    await expect(page.getByTestId("editor-timeline-op-1-1")).toHaveAttribute("data-state", "failed", { timeout: 60_000 });
    await expect(page.getByTestId("editor-timeline-op-1-0")).toHaveAttribute("data-state", "ok");
    await expect(page.getByTestId("editor-timeline-op-1-1")).toContainText("✕ נכשלה");
    await expect(page.getByTestId("editor-timeline-op-refused")).toContainText("שום פעולה לא הוצמדה למקום אחר");
    // The tools list agrees, hole by hole.
    await expect(page.getByTestId("editor-mech-feature-0")).toContainText("תקינה");
    await expect(page.getByTestId("editor-mech-feature-failed-0")).toHaveCount(0);
    await expect(page.getByTestId("editor-mech-feature-1")).toContainText("נכשלה");
    await expect(page.getByTestId("editor-mech-feature-failed-1")).toContainText("הפעולה לא הוחלה");

    // One click takes the change back.
    await page.getByTestId("editor-timeline-op-revert").click();
    await expect(page.getByTestId("editor-timeline-op-1-1")).toHaveAttribute("data-state", "ok", { timeout: 60_000 });
    await expect(page.getByTestId("editor-timeline-op-refused")).toHaveCount(0);
    assertSilent();
  });

  test("the operation dialog names every field, and a hole offset follows a parameter", async ({ page }) => {
    const assertSilent = watchForErrors(page);
    await box40(page);
    await addHole(page, 0, 0, false);
    await page.getByRole("button", { name: "+ פרמטר" }).click();

    await page.getByTestId("editor-mech-feature-edit-0").click();
    const dialog = page.getByTestId("editor-modifier-edit");
    await expect(dialog).toBeVisible();
    for (const label of ["סוג החור", "גודל", "הזזה X על הפאה", "הזזה Y על הפאה", "נקודה על הפאה · X"]) {
      await expect(dialog).toContainText(label);
    }
    // No raw field keys.
    const text = await dialog.innerText();
    for (const key of ["px", "py", "nx", "holeType", "customDiameterMm", "depthMm", "allowanceMm"]) {
      expect(text, `raw key ${key} is shown`).not.toMatch(new RegExp(`(^|\\s)${key}(\\s|$)`));
    }
    // The type is a Hebrew list, not hidden.
    await expect(page.getByTestId("editor-modifier-field-holeType")).toHaveValue("through");

    // Offset = param1 - 4 = 6 mm; then the parameter moves the hole off the box.
    await setField(page, "editor-modifier-field-u", "param1 - 4");
    await expect(dialog.getByTestId("editor-field-result")).toHaveText("= 6 מ״מ");
    await page.getByRole("button", { name: "סגור" }).click();
    await expect(page.getByTestId("editor-timeline-op-1-0")).toHaveAttribute("data-state", "ok");
    await setNumberField(page, "ערך", 30);
    await expect(page.getByTestId("editor-timeline-op-1-0")).toHaveAttribute("data-state", "failed", { timeout: 60_000 });
    await setNumberField(page, "ערך", 12);
    await expect(page.getByTestId("editor-timeline-op-1-0")).toHaveAttribute("data-state", "ok", { timeout: 60_000 });
    assertSilent();
  });

  test("renaming a parameter follows into the fields that use it; deleting it leaves plain numbers", async ({ page }) => {
    const assertSilent = watchForErrors(page);
    await buildPlate(page);
    await page.getByRole("button", { name: "+ פרמטר" }).click();
    await setField(page, "editor-timeline-dim-0-0", "param1 * 5");
    await expect(page.getByTestId("viewport-dimensions")).toContainText("50.0 × 20.0 × 10.0");
    await expect(page.getByTestId("editor-param-usage-0")).toHaveText("בשימוש ב־שדה אחד");

    // A name the expressions cannot use is refused in place.
    const name = page.getByLabel("שם הפרמטר").first();
    await name.fill("my width");
    await name.press("Enter");
    await expect(page.getByTestId("editor-param-name-error")).toContainText("בלי רווחים");
    await name.fill("אורך");
    await name.press("Enter");
    await expect(page.getByTestId("editor-timeline-dim-0-0")).toHaveValue("אורך * 5");
    await setNumberField(page, "ערך", 12);
    await expect(page.getByTestId("viewport-dimensions")).toContainText("60.0 × 20.0 × 10.0", { timeout: 60_000 });

    // Deleting a used parameter asks first, then leaves the number behind.
    await page.getByRole("button", { name: "מחיקת הפרמטר אורך" }).click();
    await expect(page.getByTestId("editor-param-delete-confirm")).toContainText("אחרי המחיקה הם יקבלו את הערך הנוכחי כמספר קבוע");
    await page.getByTestId("editor-param-delete-yes").click();
    await expect(page.getByTestId("editor-timeline-dim-0-0")).toHaveValue("60");
    await expect(page.getByTestId("editor-timeline-item-0").getByTestId("editor-field-result")).toHaveCount(0);
    await expect(page.getByTestId("viewport-dimensions")).toContainText("60.0 × 20.0 × 10.0");
    assertSilent();
  });

  test("a hole placed on a boss that was added to a plate is drilled, not refused", async ({ page }) => {
    const assertSilent = watchForErrors(page);
    await buildPlate(page); // 40 × 20 × 10, layers: sketch, extrude
    // A round boss in the middle, added to the plate and twice as high.
    await page.getByTestId("editor-create-sketch").click();
    await page.getByTestId("editor-sketch-plane-confirm").click();
    await page.getByTestId("editor-sketch-tool-circle").click();
    for (const text of ["22,10", "@6,0"]) {
      await page.getByTestId("editor-sketch-coords").fill(text);
      await page.getByTestId("editor-sketch-coords").press("Enter");
    }
    await page.getByTestId("editor-sketch-finish").click();
    await page.getByTestId("editor-tool-extrude").click();
    await page.getByTestId("editor-extrude-target").selectOption({ label: "הוצאה 1" });
    await setField(page, "editor-extrude-depth", "20");
    await page.getByTestId("editor-extrude-apply").click();
    await expect(page.getByTestId("viewport-dimensions")).toHaveText(/40\.0 × 20\.0 × 20\.0 mm$/, { timeout: 60_000 });

    // The body is the plate layer; the middle of the view is the boss's top.
    await page.getByTestId("editor-timeline-select-1").click();
    await page.keyboard.press("7");
    await page.getByTestId("editor-tool-hole").click();
    await page.getByTestId("editor-hole-pick").click();
    await clickViewportCenter(page);
    await expect(page.getByTestId("editor-hole-pick-status")).toContainText(", 20.0)");
    await page.getByTestId("editor-hole-preview").click();
    const table = page.getByTestId("editor-hole-before-after");
    await expect(table).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId("editor-hole-refused")).toHaveCount(0);
    await expect(table).toContainText("מידות חיצוניות");
    await page.getByTestId("editor-hole-apply").click();
    await expect(page.getByTestId("editor-timeline-op-1-0")).toHaveAttribute("data-state", "ok", { timeout: 60_000 });
    assertSilent();
  });

  test("a selected dimensioned sketch does not break the viewport, and phone fields are 16 px", async ({ page }) => {
    const assertSilent = watchForErrors(page);
    await buildPlate(page);
    await page.getByTestId("editor-timeline-select-0").click();
    await expect(page.locator("canvas").first()).toBeVisible();
    // Sketch mode has redo: draw, undo, redo.
    await page.getByTestId("editor-timeline-edit-0").click();
    const status = page.getByTestId("editor-sketch-status");
    const defined = await status.getAttribute("data-dof");
    await page.getByTestId("editor-sketch-tool-point").click();
    await page.getByTestId("editor-sketch-coords").fill("70,30");
    await page.getByTestId("editor-sketch-coords").press("Enter");
    await expect(status).toHaveAttribute("data-dof", "2");
    await page.getByTestId("editor-sketch-undo").click();
    await expect(status).toHaveAttribute("data-dof", defined ?? "0");
    await page.getByTestId("editor-sketch-redo").click();
    await expect(status).toHaveAttribute("data-dof", "2");
    await page.getByTestId("editor-sketch-undo").click();
    await page.getByTestId("editor-sketch-finish").click();
    await page.setViewportSize({ width: 390, height: 844 });
    const small = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>("input:not([type=checkbox]):not([type=range]):not([type=file]):not([type=color]), select, textarea")]
        .filter((el) => el.offsetParent !== null && parseFloat(getComputedStyle(el).fontSize) < 16)
        .map((el) => el.getAttribute("aria-label") ?? el.tagName)
    );
    expect(small, "fields under 16 px make a phone zoom on focus").toEqual([]);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(0);
    // A new sketch cannot be drawn on a phone: the line stands where the button is.
    await expect(page.getByTestId("editor-create-sketch")).toHaveCount(0);
    await expect(page.getByTestId("editor-create-sketch-desktop-only")).toContainText("זמין במחשב: סקיצה במידות");
    assertSilent();
  });
});
