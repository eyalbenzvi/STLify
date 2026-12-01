/**
 * Hole wizard (F-22): type and size from the tables, one click on a face,
 * proposal, apply; refused where it would damage the part; and a hole whose
 * face is gone fails visibly instead of moving somewhere else.
 */

import { expect, test } from "@playwright/test";
import {
  addFirstPrimitive,
  clickViewportCenter,
  openEditor,
  setNumberField,
  startBlank,
  watchForErrors,
} from "./helpers";

const SHOTS = process.env.E2E_SHOTS;

test.describe("hole wizard, desktop", () => {
  test.use({ viewport: { width: 1500, height: 950 } });

  test("pick a face, see the proposal, apply, and refuse a hole off the face", async ({ page }) => {
    const assertSilent = watchForErrors(page);
    await openEditor(page);
    await startBlank(page);
    await addFirstPrimitive(page, "תיבה");
    await setNumberField(page, "רוחב (X)", 40);
    await setNumberField(page, "עומק (Y)", 40);
    await expect(page.getByTestId("viewport-dimensions")).toContainText("40.0 × 40.0 × 20.0");

    await page.getByTestId("editor-tool-hole").click();
    await page.getByTestId("editor-hole-type").selectOption("counterbore");
    await page.getByTestId("editor-hole-size").selectOption("M4");
    await expect(page.getByTestId("editor-hole-summary")).toHaveText(
      "M4 עם שקע: חור Ø4.5 דרך הכול, שקע Ø8.0 בעומק 4.4 מ״מ"
    );
    // Nothing to propose before a point is picked, and the button says why.
    await expect(page.getByTestId("editor-hole-preview")).toBeDisabled();
    await expect(page.getByTestId("editor-hole-blocked")).toHaveText("בחרו נקודה על פאה ישרה");

    await page.getByTestId("editor-hole-pick").click();
    await expect(page.getByTestId("editor-op-pick-hint")).toBeVisible();
    await clickViewportCenter(page);
    await expect(page.getByTestId("editor-hole-pick-status")).toContainText("(");
    await expect(page.getByTestId("editor-op-pick-hint")).toBeHidden();

    await page.getByTestId("editor-hole-preview").click();
    const table = page.getByTestId("editor-hole-before-after");
    await expect(table).toBeVisible({ timeout: 60_000 });
    // 40 x 40 x 20 = 32.0 cm3 before; the hole removes material.
    await expect(table).toContainText("32.0");
    const cells = await table.locator("tbody tr").first().locator("td").allInnerTexts();
    expect(Number.parseFloat(cells[2])).toBeLessThan(Number.parseFloat(cells[1]));

    // Changing a field withdraws the proposal.
    await page.getByTestId("editor-hole-size").selectOption("M5");
    await expect(page.getByTestId("editor-hole-changed")).toBeVisible();
    await expect(page.getByTestId("editor-hole-apply")).toHaveCount(0);

    await page.getByTestId("editor-hole-preview").click();
    await page.getByTestId("editor-hole-apply").click();
    await expect(page.getByTestId("editor-hole-done")).toContainText("החור נוסף");
    await expect(page.getByTestId("editor-mech-feature-0")).toContainText("תקינה");
    await expect(page.getByTestId("editor-mech-feature-0")).toContainText("M5 עם שקע");
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/hole-desktop.png` });

    // A second hole pushed past the edge of the face is refused, with the reason.
    await page.getByTestId("editor-hole-again").click();
    await page.getByTestId("editor-hole-pick").click();
    // Beside the first hole, not into it.
    const canvasBox = await page.locator("canvas").first().boundingBox();
    if (!canvasBox) throw new Error("canvas has no bounding box");
    await page.mouse.click(canvasBox.x + canvasBox.width / 2 - 70, canvasBox.y + canvasBox.height / 2 + 20);
    await expect(page.getByTestId("editor-hole-u")).toBeVisible();
    await page.getByTestId("editor-hole-u").fill("300");
    await page.getByTestId("editor-hole-preview").click();
    const refused = page.getByTestId("editor-hole-refused");
    await expect(refused).toBeVisible({ timeout: 60_000 });
    await expect(refused).toContainText("החור לא נוצר.");
    await expect(refused).toContainText("החלק נשאר כפי שהיה.");
    await expect(page.getByTestId("editor-hole-apply")).toHaveCount(0);

    // Undo removes the applied hole.
    await page.keyboard.press("Control+z");
    await expect(page.getByTestId("editor-mech-features")).toHaveCount(0);
    assertSilent();
  });

  test("a hole whose face has moved away fails visibly and stays in the list", async ({ page }) => {
    const assertSilent = watchForErrors(page);
    await openEditor(page);
    await startBlank(page);
    await addFirstPrimitive(page, "תיבה");
    await setNumberField(page, "רוחב (X)", 40);
    await setNumberField(page, "עומק (Y)", 40);
    await expect(page.getByTestId("viewport-dimensions")).toContainText("40.0 × 40.0 × 20.0");
    await page.getByTestId("editor-tool-hole").click();
    await page.getByTestId("editor-hole-pick").click();
    await clickViewportCenter(page);
    await expect(page.getByTestId("editor-hole-pick-status")).toContainText("(");
    await page.getByTestId("editor-hole-preview").click();
    await page.getByTestId("editor-hole-apply").click();
    await expect(page.getByTestId("editor-mech-feature-0")).toContainText("תקינה");

    // Make the box much smaller: the stored point is now in mid-air.
    await setNumberField(page, "רוחב (X)", 8);
    await setNumberField(page, "עומק (Y)", 8);
    await setNumberField(page, "גובה (Z)", 8);
    await expect(page.getByTestId("editor-mech-feature-0")).toContainText("נכשלה", { timeout: 60_000 });
    await expect(page.getByTestId("editor-mech-feature-failed-0")).toContainText("הפעולה לא הוחלה");
    assertSilent();
  });

  test("the insert table is editable and feeds the hole", async ({ page }) => {
    await openEditor(page);
    await startBlank(page);
    await addFirstPrimitive(page, "תיבה");
    await page.getByTestId("editor-tool-hole").click();
    await page.getByTestId("editor-hole-type").selectOption("insert");
    await page.getByTestId("editor-hole-size").selectOption("M3");
    await expect(page.getByTestId("editor-hole-summary")).toHaveText("M3 לתותב חום: חור Ø4.1 בעומק 6.7 מ״מ");
    await expect(page.getByTestId("editor-hole-tpu-note")).toContainText("TPU");
    await page.getByTestId("editor-hole-insert-table").locator("summary").click();
    await page.getByTestId("editor-hole-insert-d-M3").fill("4.4");
    await page.getByTestId("editor-hole-insert-l-M3").fill("6");
    await expect(page.getByTestId("editor-hole-summary")).toHaveText("M3 לתותב חום: חור Ø4.5 בעומק 7.0 מ״מ");
    await page.getByTestId("editor-hole-insert-reset").click();
    await expect(page.getByTestId("editor-hole-summary")).toHaveText("M3 לתותב חום: חור Ø4.1 בעומק 6.7 מ״מ");
  });
});

test.describe("hole wizard, phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("size and type are chosen from lists and the summary follows", async ({ page }) => {
    const assertSilent = watchForErrors(page);
    await openEditor(page);
    await startBlank(page);
    await addFirstPrimitive(page, "תיבה");
    await expect(page.getByTestId("editor-mech")).toBeVisible();
    await page.getByTestId("editor-tool-hole").click();
    await page.getByTestId("editor-hole-type").selectOption("countersink");
    await page.getByTestId("editor-hole-size").selectOption("M6");
    await expect(page.getByTestId("editor-hole-summary")).toContainText("M6 עם קונוס 90°: חור Ø6.6");
    // One tap on the model is allowed on a phone, so the pick button is there.
    await expect(page.getByTestId("editor-hole-pick")).toBeVisible();
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/hole-phone.png`, fullPage: true });
    assertSilent();
  });
});
