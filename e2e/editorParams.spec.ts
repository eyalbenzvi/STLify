/**
 * Parameters on nested fields (F-27) and configurations (F-28): one sketch,
 * one extrusion, driven by a variable and sent to nesting in two sizes.
 */

import { expect, test } from "@playwright/test";
import { readDimensions, setNumberField, waitForModelChange, watchForErrors } from "./helpers";
import { buildPlate, setField } from "./editorSketchHelpers";

test.describe("parameters and configurations", () => {
  test("expressions drive a sketch dimension and a feature; configurations go to nesting", async ({ page }) => {
    const assertSilent = watchForErrors(page);
    let dims = await buildPlate(page);
    await page.getByRole("button", { name: "+ פרמטר" }).click();

    // A feature field takes an expression and shows its result underneath.
    await setField(page, "editor-timeline-value-1", "param1 * 2");
    dims = await waitForModelChange(page, dims);
    expect(dims).toContain("40.0 × 20.0 × 20.0");
    await expect(page.getByTestId("editor-timeline-item-1").getByTestId("editor-field-result")).toHaveText("= 20 מ״מ");
    await expect(page.getByTestId("editor-timeline-value-1")).toHaveValue("param1 * 2");

    // So does a dimension INSIDE the sketch (a nested path).
    await setField(page, "editor-timeline-dim-0-0", "param1 * 5");
    dims = await waitForModelChange(page, dims);
    expect(dims).toContain("50.0 × 20.0 × 20.0");

    // An unknown variable and a broken expression are explained in place.
    await page.getByTestId("editor-timeline-value-1").fill("nothing + 1");
    await expect(page.getByTestId("editor-timeline-item-1")).toContainText("המשתנה 'nothing' אינו קיים");
    await page.getByTestId("editor-timeline-value-1").fill("(param1");
    await expect(page.getByTestId("editor-timeline-item-1")).toContainText("הביטוי לא מובן");
    await page.getByTestId("editor-timeline-value-1").press("Escape");

    // Changing the variable updates everything bound to it; the sketch is re-solved.
    await setNumberField(page, "ערך", 12);
    dims = await waitForModelChange(page, dims);
    expect(dims).toContain("60.0 × 20.0 × 24.0");

    // Two configurations of the same part.
    const configs = page.getByTestId("editor-configs");
    await configs.locator("summary").click();
    await expect(page.getByTestId("editor-configs-empty")).toContainText("אין תצורות");
    await page.getByTestId("editor-config-new-name").fill("S");
    await page.getByTestId("editor-config-add").click();
    await page.getByTestId("editor-config-new-name").fill("L");
    await page.getByTestId("editor-config-add").click();
    await expect(page.getByTestId("editor-config-1")).toHaveAttribute("data-active", "true");
    await page.getByTestId("editor-config-cell-0-1").fill("16");
    dims = await waitForModelChange(page, dims);
    expect(dims).toContain("80.0 × 20.0 × 32.0");
    await page.getByTestId("editor-config-activate-0").click();
    dims = await waitForModelChange(page, dims);
    expect(dims).toContain("60.0 × 20.0 × 24.0");
    await page.screenshot({ path: "test-results/configs.png", fullPage: true });

    // N configurations → N rows in the nesting list.
    await page.getByTestId("editor-configs-to-nest").click();
    const sent = page.getByTestId("editor-configs-sent");
    await expect(sent).toContainText("2 תצורות נוספו לרשימת הקינון כ־2 שורות", { timeout: 60_000 });
    await expect(sent).toContainText("-S.stl");
    await expect(sent).toContainText("-L.stl");
    assertSilent();
    await page.getByTestId("editor-configs-open-nest").click();
    await expect(page).toHaveURL(/mjf-nest/);
    await expect(page.locator("body")).toContainText("-S.stl", { timeout: 30_000 });
    await expect(page.locator("body")).toContainText("-L.stl");
  });

  test("mobile: variables and configurations are fully available", async ({ page }) => {
    let dims = await buildPlate(page);
    await page.getByRole("button", { name: "+ פרמטר" }).click();
    // param1 is 10, the depth already is: the binding changes nothing yet.
    await setField(page, "editor-timeline-value-1", "param1");
    await expect(page.getByTestId("editor-timeline-item-1").getByTestId("editor-field-result")).toHaveText("= 10 מ״מ");
    await page.getByTestId("editor-configs").locator("summary").click();
    await page.getByTestId("editor-config-add").click();
    await page.getByTestId("editor-config-add").click();

    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByTestId("editor-configs")).toBeVisible();
    await page.getByTestId("editor-config-cell-0-1").fill("30");
    dims = await waitForModelChange(page, dims);
    expect(dims).toContain("40.0 × 20.0 × 30.0");
    await page.getByTestId("editor-config-activate-0").click();
    expect(await waitForModelChange(page, dims)).toContain("40.0 × 20.0 × 10.0");
    await expect(page.getByTestId("editor-configs-to-nest")).toBeVisible();
    expect(await readDimensions(page)).toContain("10.0 mm");
  });
});
