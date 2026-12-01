/**
 * Sweep and loft (F-26): sketches are chosen from lists; a profile too wide
 * for the path's arcs is refused; the result is a new body.
 */

import { expect, test, type Page } from "@playwright/test";
import { addFirstPrimitive, openEditor, readDimensions, setNumberField, startBlank, watchForErrors } from "./helpers";

const SHOTS = process.env.E2E_SHOTS;

async function twoSketches(page: Page): Promise<void> {
  await openEditor(page);
  await startBlank(page);
  // Each sketch starts as a 30 x 20 rectangle with 2 mm corners.
  await addFirstPrimitive(page, "סקיצה");
  await expect.poll(() => readDimensions(page)).toContain("30.0 × 20.0 × 3.0");
  // The second one is added on top of the first, and becomes the selection.
  await page.getByTitle("ציור דו־ממדי חופשי שניתן להוציא לגובה").click();
  await expect(page.getByTitle("בחירת השכבה סקיצה")).toHaveCount(2);
  await expect(page.locator("body")).toContainText("צורות בסקיצה");
}

function journeys(suffix: string) {
  test("sweep: refused while the profile is wider than the corner arcs, then built", async ({ page }) => {
    const assertSilent = watchForErrors(page);
    await twoSketches(page);

    await page.getByTestId("editor-tool-sweep").click();
    await expect(page.getByTestId("editor-sweep-profile")).toBeVisible();
    await page.getByTestId("editor-sweep-apply").click();
    const refused = page.getByTestId("editor-sweep-refused");
    await expect(refused).toContainText("הגוף לא נוצר.", { timeout: 60_000 });
    await expect(refused).toContainText(
      "במסלול יש קשת ברדיוס 2.0 מ״מ, והפרופיל ברוחב 30.0 מ״מ. הרדיוס חייב להיות 15.0 מ״מ לפחות, אחרת הגוף חותך את עצמו."
    );

    // Make the selected sketch (the second one) a 3 x 3 profile, and sweep it
    // along the first.
    await setNumberField(page, "רוחב", 3);
    await setNumberField(page, "גובה", 3);
    await setNumberField(page, "רדיוס פינה", 0);
    await page.getByTestId("editor-sweep-profile").selectOption({ index: 1 });
    await page.getByTestId("editor-sweep-path").selectOption({ index: 0 });
    await page.getByTestId("editor-sweep-apply").click();
    await expect(page.getByTestId("editor-sweep-done")).toContainText("הגוף נוצר: אורך מסלול 96.6 מ״מ", { timeout: 60_000 });
    // A 3 x 3 section centred on a 30 x 20 outline; the sketches are hidden.
    await expect.poll(() => readDimensions(page), { timeout: 60_000 }).toContain("33.0 × 23.0 × 3.0");
    if (SHOTS) {
      await page.waitForTimeout(1500);
      await page.screenshot({ path: `${SHOTS}/sweep-${suffix}.png`, fullPage: suffix === "phone" });
    }
    assertSilent();
  });

  test("loft: two sketches 20 mm apart become one body", async ({ page }) => {
    const assertSilent = watchForErrors(page);
    await twoSketches(page);
    await setNumberField(page, "רוחב", 12);
    await setNumberField(page, "גובה", 8);
    await setNumberField(page, "Z", 20);
    await page.getByTestId("editor-tool-loft").click();
    await page.getByTestId("editor-loft-a").selectOption({ index: 0 });
    await page.getByTestId("editor-loft-b").selectOption({ index: 1 });
    await page.getByTestId("editor-loft-apply").click();
    await expect(page.getByTestId("editor-loft-done")).toContainText("הגוף נוצר: גובה 20.0 מ״מ", { timeout: 60_000 });
    await expect.poll(() => readDimensions(page), { timeout: 60_000 }).toContain("30.0 × 20.0 × 20.0");
    if (SHOTS) {
      await page.waitForTimeout(1500);
      await page.screenshot({ path: `${SHOTS}/loft-${suffix}.png`, fullPage: suffix === "phone" });
    }
    assertSilent();
  });
}

test.describe("sweep and loft, desktop", () => {
  test.use({ viewport: { width: 1500, height: 950 } });
  journeys("desktop");
});

test.describe("sweep and loft, phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
  journeys("phone");
});
