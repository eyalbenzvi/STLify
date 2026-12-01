/**
 * Edge chamfer (F-25): edges picked on the model are chamfered when they
 * qualify and skipped with the reason when they do not; a distance over 40%
 * of the adjacent face is refused with the maximum on offer.
 */

import { expect, test } from "@playwright/test";
import { addFirstPrimitive, openEditor, readDimensions, setNumberField, startBlank, watchForErrors } from "./helpers";

const SHOTS = process.env.E2E_SHOTS;

test.describe("edge chamfer, desktop", () => {
  test.use({ viewport: { width: 1500, height: 950 } });

  test("picked edges: chamfer the ones that qualify, skip the rest, clamp the distance", async ({ page }) => {
    const assertSilent = watchForErrors(page);
    await openEditor(page);
    await startBlank(page);
    await addFirstPrimitive(page, "תיבה");
    await setNumberField(page, "רוחב (X)", 40);
    await expect.poll(() => readDimensions(page)).toContain("40.0 × 20.0 × 20.0");

    await page.getByTestId("editor-tool-chamfer").click();
    await page.getByTestId("editor-chamfer-scope").selectOption("picked");
    await expect(page.getByTestId("editor-chamfer-blocked")).toHaveText("בחרו לפחות קצה אחד");
    await page.getByTestId("editor-chamfer-pick").click();

    // Click up a vertical line from the middle of the body. Most clicks land
    // in the middle of a face (no edge there); the ones beside the top-front
    // edge select it.
    const canvas = page.locator("canvas").first();
    const box = await canvas.boundingBox();
    if (!box) throw new Error("canvas has no bounding box");
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    for (let dy = 20; dy <= 130; dy += 5) await page.mouse.click(cx, cy - dy);
    const counted = await page.getByTestId("editor-chamfer-count").innerText();
    const total = Number(counted.replace(/\D/g, ""));
    expect(total).toBeGreaterThan(5);

    await page.getByTestId("editor-chamfer-distance").fill("4");
    await page.getByTestId("editor-chamfer-preview").click();
    const table = page.getByTestId("editor-chamfer-before-after");
    await expect(table).toBeVisible({ timeout: 90_000 });
    // Some edge was chamfered, and the clicks in mid-face were skipped.
    const row = await table.locator("tbody tr").nth(1).locator("td").nth(2).innerText();
    const [done, of] = row.split("/").map((part) => Number(part.trim()));
    expect(done).toBeGreaterThanOrEqual(1);
    expect(done).toBeLessThan(of);
    expect(of).toBe(total);
    const volumes = await table.locator("tbody tr").first().locator("td").allInnerTexts();
    expect(Number.parseFloat(volumes[2])).toBeLessThan(Number.parseFloat(volumes[1]));
    await expect(page.locator('[data-testid^="editor-chamfer-skipped-"]').first()).toContainText("השיפוע לא בוצע בקצה");
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/chamfer-desktop.png` });

    // Keep one edge that qualified; drop the rest.
    let keep = -1;
    for (let i = 0; i < total; i++) {
      if ((await page.getByTestId(`editor-chamfer-skipped-${i}`).count()) === 0) {
        keep = i;
        break;
      }
    }
    expect(keep).toBeGreaterThanOrEqual(0);
    for (let i = total - 1; i >= 0; i--) {
      if (i !== keep) await page.getByTestId(`editor-chamfer-remove-${i}`).click();
    }
    await expect(page.getByTestId("editor-chamfer-count")).toHaveText("נבחרו 1 קצוות");

    // 9 mm is more than 40% of the 20 mm face: refused, with the maximum.
    await page.getByTestId("editor-chamfer-distance").fill("9");
    await page.getByTestId("editor-chamfer-preview").click();
    const refused = page.getByTestId("editor-chamfer-refused");
    await expect(refused).toContainText("השיפוע לא בוצע בקצה 1.", { timeout: 90_000 });
    await expect(refused).toContainText("יותר מ-40% מרוחב הפאה הצמודה (20.0 מ״מ). המרב כאן 8.0 מ״מ.");
    await page.getByTestId("editor-chamfer-clamp").click();
    await expect(page.getByTestId("editor-chamfer-distance")).toHaveValue("8");

    await page.getByTestId("editor-chamfer-preview").click();
    await page.getByTestId("editor-chamfer-apply").click();
    await expect(page.getByTestId("editor-chamfer-done")).toHaveText("קצה אחד שופע.");
    await expect(page.getByTestId("editor-mech-feature-0")).toContainText("שיפוע קצה");
    if (SHOTS) {
      await page.waitForTimeout(2500);
      await page.screenshot({ path: `${SHOTS}/chamfer-applied.png` });
    }
    assertSilent();
  });
});

test.describe("edge chamfer, phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("all sharp edges works; picking single edges is a desktop tool", async ({ page }) => {
    const assertSilent = watchForErrors(page);
    await openEditor(page);
    await startBlank(page);
    await addFirstPrimitive(page, "תיבה");
    await page.getByTestId("editor-tool-chamfer").click();
    await expect(page.getByTestId("editor-chamfer")).toBeVisible();
    await expect(page.getByTestId("editor-chamfer-desktop-only")).toHaveText("זמין במחשב: בחירת קצוות בודדים.");
    await expect(page.getByTestId("editor-chamfer-pick")).toHaveCount(0);
    await page.getByTestId("editor-chamfer-distance").fill("2");
    await page.getByTestId("editor-chamfer-preview").click();
    const table = page.getByTestId("editor-chamfer-before-after");
    await expect(table).toBeVisible({ timeout: 90_000 });
    const volumes = await table.locator("tbody tr").first().locator("td").allInnerTexts();
    expect(Number.parseFloat(volumes[2])).toBeLessThan(Number.parseFloat(volumes[1]));
    await page.getByTestId("editor-chamfer-apply").click();
    await expect(page.getByTestId("editor-chamfer-done")).toContainText("שופעו במרחק 2 מ״מ");
    assertSilent();
  });
});
