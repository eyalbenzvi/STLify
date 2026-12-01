/**
 * Customer approval drawing (F-29): the form, the preview, and a PDF that is
 * really downloaded, opens, and carries the part's overall dimensions.
 */

import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { addFirstPrimitive, openEditor, readDimensions, setNumberField, startBlank, watchForErrors } from "./helpers";

const SHOTS = process.env.E2E_SHOTS;

function journey(suffix: string) {
  test("fill the form, see the sheet, download a PDF with the bounding box on it", async ({ page }) => {
    const assertSilent = watchForErrors(page);
    await openEditor(page);
    await startBlank(page);
    await addFirstPrimitive(page, "תיבה");
    await setNumberField(page, "רוחב (X)", 64);
    await setNumberField(page, "עומק (Y)", 32);
    await expect.poll(() => readDimensions(page)).toContain("64.0 × 32.0 × 20.0");

    // In the header on a desktop; in the tools drawer on a phone.
    await page.locator('[data-testid="editor-drawing-open"]:visible').click();
    await expect(page.getByTestId("editor-drawing")).toBeVisible();
    await expect(page.getByTestId("editor-drawing-preview")).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId("editor-drawing-summary")).toContainText("64.0 × 32.0 × 20.0");
    await expect(page.getByTestId("editor-drawing-summary")).toContainText("1:1");

    await page.getByTestId("editor-drawing-qty").fill("25");
    await page.getByTestId("editor-drawing-price").fill("12.5");
    await page.getByTestId("editor-drawing-customer").fill("דנה לוי");
    await page.getByTestId("editor-drawing-notes").fill("לאשר לפני ייצור");
    await page.getByTestId("editor-drawing-projection").selectOption("third");
    await page.getByTestId("editor-drawing-scale").selectOption("1:2");
    await expect(page.getByTestId("editor-drawing-summary")).toContainText("1:2", { timeout: 60_000 });
    // The preview is the sheet itself: it holds the dimension text.
    const src = decodeURIComponent((await page.getByTestId("editor-drawing-preview").getAttribute("src")) ?? "");
    expect(src).toContain(">64.0</text>");
    expect(src).toContain(">12.50 ILS</text>");
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/drawing-${suffix}.png` });

    const downloading = page.waitForEvent("download");
    await page.getByTestId("editor-drawing-download").click();
    const download = await downloading;
    expect(download.suggestedFilename()).toMatch(/-approval\.pdf$/);
    await expect(page.getByTestId("editor-drawing-done")).toContainText("השרטוט ירד:");

    // The file is a PDF whose cross-reference table is sound, and whose text
    // holds the three overall dimensions.
    const bytes = readFileSync(await download.path());
    const text = bytes.toString("latin1");
    expect(text.startsWith("%PDF-1.4")).toBe(true);
    const startxref = Number(/startxref\n(\d+)\n%%EOF/.exec(text)?.[1]);
    expect(text.slice(startxref, startxref + 4)).toBe("xref");
    const firstObject = Number(/\n(\d{10}) 00000 n /.exec(text.slice(startxref))?.[1]);
    expect(text.slice(firstObject, firstObject + 8)).toBe("1 0 obj\n");
    for (const label of ["(64.0) Tj", "(32.0) Tj", "(20.0) Tj", "(1:2) Tj", "(25) Tj", "(12.50 ILS) Tj"]) {
      expect(text).toContain(label);
    }
    assertSilent();
  });
}

test.describe("customer drawing, desktop", () => {
  test.use({ viewport: { width: 1500, height: 950 } });
  journey("desktop");
});

test.describe("customer drawing, phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
  journey("phone");
});
