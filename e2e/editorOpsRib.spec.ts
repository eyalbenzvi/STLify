/**
 * Rib (F-23): two clicks on one flat face, thickness and height; the rib is
 * united with the body, and a thickness under the minimum wall is refused.
 */

import { expect, test } from "@playwright/test";
import { addFirstPrimitive, openEditor, readDimensions, setNumberField, startBlank, waitForModelChange, watchForErrors } from "./helpers";

const SHOTS = process.env.E2E_SHOTS;

test.describe("rib, desktop", () => {
  test.use({ viewport: { width: 1500, height: 950 } });

  test("two points on a face, proposal, apply: the body grows by the rib", async ({ page }) => {
    const assertSilent = watchForErrors(page);
    await openEditor(page);
    await startBlank(page);
    await addFirstPrimitive(page, "תיבה");
    await setNumberField(page, "רוחב (X)", 40);
    await expect.poll(() => readDimensions(page)).toContain("40.0 × 20.0 × 20.0");
    const before = await readDimensions(page);

    await page.getByTestId("editor-tool-rib").click();
    await expect(page.getByTestId("editor-rib-blocked")).toHaveText("בחרו שתי נקודות על פאה ישרה");
    await page.getByTestId("editor-rib-pick").click();
    // Two points on the face that looks at the camera, left and right of centre.
    const box = await page.locator("canvas").first().boundingBox();
    if (!box) throw new Error("canvas has no bounding box");
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    await page.mouse.click(cx - 70, cy);
    await page.mouse.click(cx + 70, cy);
    await expect(page.getByTestId("editor-rib-points")).toContainText("→");
    await expect(page.getByTestId("editor-op-pick-hint")).toBeHidden();

    // Too thin: refused, with the minimum on offer.
    await page.getByTestId("editor-rib-thickness").fill("0.6");
    await page.getByTestId("editor-rib-preview").click();
    const refused = page.getByTestId("editor-rib-refused");
    await expect(refused).toContainText("הצלע לא נוספה.", { timeout: 60_000 });
    await expect(refused).toContainText("עובי 0.6 מ״מ מתחת לדופן המינימלית (0.8).");
    await page.getByTestId("editor-rib-refused-fix-0").click();
    await expect(page.getByTestId("editor-rib-thickness")).toHaveValue("0.8");

    await page.getByTestId("editor-rib-thickness").fill("2");
    await page.getByTestId("editor-rib-height").fill("10");
    await page.getByTestId("editor-rib-preview").click();
    const table = page.getByTestId("editor-rib-before-after");
    await expect(table).toBeVisible({ timeout: 60_000 });
    const volumes = await table.locator("tbody tr").first().locator("td").allInnerTexts();
    expect(Number.parseFloat(volumes[2])).toBeGreaterThan(Number.parseFloat(volumes[1]));
    await page.getByTestId("editor-rib-apply").click();
    await expect(page.getByTestId("editor-rib-done")).toHaveText("הצלע אוחדה לגוף.");
    // The rib stands 10 mm out of the face: the body is 10 mm deeper now.
    const after = await waitForModelChange(page, before);
    expect(after).toContain("40.0 × 30.0 × 20.0");
    await expect(page.getByTestId("editor-mech-feature-0")).toContainText("צלע חיזוק");
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/rib-desktop.png` });
    assertSilent();
  });
});

test.describe("rib, phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("the rib tool says it is a desktop tool, and shows no controls", async ({ page }) => {
    const assertSilent = watchForErrors(page);
    await openEditor(page);
    await startBlank(page);
    await addFirstPrimitive(page, "תיבה");
    await page.getByTestId("editor-tool-rib").click();
    await expect(page.getByTestId("editor-rib-card")).toBeVisible();
    await expect(page.getByTestId("editor-rib-desktop-only")).toHaveText("זמין במחשב: הוספת צלע חיזוק.");
    await expect(page.getByTestId("editor-rib-pick")).toHaveCount(0);
    await expect(page.getByTestId("editor-rib-thickness")).toHaveCount(0);
    await expect(page.getByTestId("editor-rib-apply")).toHaveCount(0);
    assertSilent();
  });
});
