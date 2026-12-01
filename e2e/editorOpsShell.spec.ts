/**
 * Open shell (F-24): the proposal reports the wall that was MEASURED, and an
 * opening that does not reach the cavity is refused.
 */

import { expect, test } from "@playwright/test";
import { addFirstPrimitive, openEditor, readDimensions, setNumberField, startBlank, watchForErrors } from "./helpers";

const SHOTS = process.env.E2E_SHOTS;

function journey(shot: string) {
  test("choose the open face from the list, see the measured wall, apply", async ({ page }) => {
    const assertSilent = watchForErrors(page);
    await openEditor(page);
    await startBlank(page);
    await addFirstPrimitive(page, "תיבה");
    await setNumberField(page, "רוחב (X)", 40);
    await expect.poll(() => readDimensions(page)).toContain("40.0 × 20.0 × 20.0");

    await page.getByTestId("editor-tool-shell").click();
    await page.getByTestId("editor-shell-thickness").fill("2");
    await page.getByTestId("editor-shell-face").selectOption("top");
    await page.getByTestId("editor-shell-preview").click();
    const table = page.getByTestId("editor-shell-before-after");
    await expect(table).toBeVisible({ timeout: 90_000 });
    await expect(table).toContainText("16.0");
    // The measured wall is reported, and it starts at the requested 2.0 mm.
    await expect(table).toContainText("2.0–");
    await page.getByTestId("editor-shell-apply").click();
    const done = page.getByTestId("editor-shell-done");
    await expect(done).toContainText("דופן נמדדת: 2.0–");
    await expect(done).toContainText("אין חלל סגור.");
    await expect(page.getByTestId("editor-mech-feature-0")).toContainText("קליפה");
    await expect(page.getByTestId("editor-mech-feature-0")).toContainText("תקינה", { timeout: 90_000 });
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/${shot}.png`, fullPage: shot.includes("phone") });

    // A wall of half the body leaves no cavity: refused, nothing applied.
    await page.getByTestId("editor-shell-thickness").fill("12");
    await page.getByTestId("editor-shell-preview").click();
    await expect(page.getByTestId("editor-shell-refused")).toBeVisible({ timeout: 90_000 });
    await expect(page.getByTestId("editor-shell-refused")).toContainText("החלק נשאר כפי שהיה.");
    assertSilent();
  });
}

test.describe("open shell, desktop", () => {
  test.use({ viewport: { width: 1500, height: 950 } });
  journey("shell-desktop");
});

test.describe("open shell, phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
  journey("shell-phone");
});
