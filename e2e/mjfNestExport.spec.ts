/**
 * Kits (F-08), the cosmetic lock (F-10), calibration (F-11a), order
 * completeness and per-copy identifiers (F-34) — from the row to the files.
 */

import { expect, test, type Page } from "@playwright/test";
import { watchForErrors } from "./helpers";
import { downloadedZip, resetStore, sample, shot, zipText } from "./mjfNestHelpers";

/** Two parts under order 1042, grouped into kit A. */
async function loadKit(page: Page): Promise<void> {
  await resetStore(page);
  await page.goto("/mjf-nest", { waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("nest-file-input")).toBeAttached();
  await page.getByTestId("nest-order-next").fill("1042");
  await page.getByTestId("nest-file-input").setInputFiles([sample("trimesh_idler_riser.stl"), sample("trimesh_plate_holes.stl")]);
  const rows = page.getByTestId("nest-row");
  await expect(rows).toHaveCount(2);
  await rows.nth(0).getByTestId("nest-row-qty").fill("3");
  await rows.nth(1).getByTestId("nest-row-qty").fill("2");
  for (let i = 0; i < 2; i++) await expect(rows.nth(i).getByTestId("nest-row-check")).not.toContainText("בבדיקה", { timeout: 90_000 });
  await rows.nth(0).getByTestId("nest-row-more").click();
  await page.getByTestId("nest-row-kit").selectOption("__new");
  await page.getByTestId("nest-kit-name").fill("A");
  await page.getByTestId("nest-kit-name-confirm").click();
  await expect(rows.nth(0).getByTestId("nest-row-kit-chip")).toHaveText("ערכה: A");
  await rows.nth(0).getByTestId("nest-row-more").click();
  await rows.nth(1).getByTestId("nest-row-more").click();
  await page.getByTestId("nest-row-kit").selectOption("A");
  await expect(page.getByTestId("nest-row-kit-chip")).toHaveCount(2);
}

test("a kit is nested as one block and exported as its parts, scaled, identified and counted per order", async ({ page }) => {
  const assertQuiet = watchForErrors(page);
  await loadKit(page);
  // The cosmetic lock shows on the row.
  await page.getByTestId("nest-row-lock-orientation").check();
  await expect(page.getByTestId("nest-row-orientation-locked")).toHaveCount(1);

  await page.getByTestId("nest-to-settings").click();
  await expect(page.getByTestId("nest-preflight-kits")).toContainText("A (2 חלקים, 5 עותקים)");
  await page.getByTestId("nest-budget").fill("0");
  await page.getByTestId("nest-advanced").locator("summary").first().click();
  await expect(page.getByTestId("nest-diagonal")).toHaveValue("blocked");
  // The matrices are checked below as axis-aligned turns times the scale,
  // so the parts are packed level here; the quality lean is tested elsewhere.
  await page.getByTestId("nest-auto-orientation").selectOption("density");

  // Calibration: typed factors are clamped to the material's range.
  await page.getByTestId("nest-scale").locator("summary").first().click();
  await page.getByTestId("nest-scale-x").fill("1.2");
  await page.getByTestId("nest-scale-x").blur();
  await expect(page.getByTestId("nest-scale-x")).toHaveValue("1.005");
  await expect(page.getByTestId("nest-scale-warning")).toContainText("פיצוי כפול");
  // The helper refuses a measurement that is not residual shrinkage…
  await page.getByTestId("nest-scale-helper").locator("summary").click();
  await page.getByTestId("nest-scale-nominal-z").fill("50");
  await page.getByTestId("nest-scale-measured-z").fill("48.97");
  await page.getByTestId("nest-scale-measured-z").blur();
  await page.getByTestId("nest-scale-suggest").click();
  await expect(page.getByTestId("nest-scale-refused")).toContainText("המדידה בציר Z נותנת מקדם 1.021");
  await expect(page.getByTestId("nest-scale-apply")).toHaveCount(0);
  // …and suggests factors for one that is.
  await page.getByTestId("nest-scale-measured-z").fill("50.15");
  await page.getByTestId("nest-scale-nominal-x").fill("100");
  await page.getByTestId("nest-scale-measured-x").fill("99.6");
  await page.getByTestId("nest-scale-measured-x").blur();
  await page.getByTestId("nest-scale-suggest").click();
  await expect(page.getByTestId("nest-scale-suggestion")).toContainText("X 1.004 · Y 1.000 · Z 0.997");
  await shot(page, "scale-desktop");
  await page.getByTestId("nest-scale-apply").click();
  await expect(page.getByTestId("nest-scale-x")).toHaveValue("1.004");
  await expect(page.getByTestId("nest-scale-z")).toHaveValue("0.997");

  await page.getByTestId("nest-start").click();
  await expect(page.getByTestId("nest-summary")).toContainText("שובצו 5 מתוך 5", { timeout: 120_000 });
  // One row for the kit, opened by its tag.
  await expect(page.getByTestId("nest-contents-kit")).toContainText("ערכה · 5 חלקים");
  await expect(page.getByTestId("kpi-parts")).toHaveText("1");
  await shot(page, "kit-result-desktop");

  await page.getByTestId("nest-to-export").click();
  await expect(page.getByTestId("nest-orders-complete")).toContainText("ההזמנה מלאה");
  await page.getByTestId("nest-order-row-0").click();
  await expect(page.getByTestId("nest-orders")).toContainText("3 מתוך 3");
  await expect(page.getByTestId("nest-export-scale")).toContainText("X 1.004 · Y 1.000 · Z 0.997");
  await page.getByTestId("nest-labels").locator("summary").click();
  await page.getByTestId("nest-labels-enable").check();
  await expect(page.getByTestId("nest-labels-sample")).toContainText("1042-001, 1042-002, … (5 מזהים)");
  await shot(page, "export-desktop");

  const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("nest-export-all").click()]);
  const files = await downloadedZip(download);
  // The kit is written as its five parts, each larger by the factor.
  const csv = zipText(files, "placements.csv").trim().split(/\r?\n/).slice(1);
  expect(csv).toHaveLength(5);
  expect(csv.every((line) => !line.includes("ערכה"))).toBe(true);
  expect(csv.filter((line) => line.includes("trimesh_idler_riser")).length).toBe(3);
  // r00..r22 carry the scale: every row's matrix has entries of size 1.004 and 0.997.
  for (const line of csv) {
    const m = line.split(",").slice(-9).map(Number).map(Math.abs);
    expect(m.slice(0, 3).some((v) => Math.abs(v - 1.004) < 1e-9)).toBe(true);
    expect(m.slice(6, 9).some((v) => Math.abs(v - 0.997) < 1e-9)).toBe(true);
  }
  const report = zipText(files, "report.html");
  expect(report).toContain("כיול פעיל");
  expect(report).toContain("X 1.004 · Y 1.000 · Z 0.997");
  expect(report).toContain("<h2>ערכות</h2>");
  expect(report).toContain("<h2>שלמות הזמנות</h2>");
  expect(report).toContain("<b>1042-005</b>");
  expect([...files.keys()].filter((n) => n.endsWith(".stl"))).toHaveLength(5);
  assertQuiet();
});

test("an order that is not complete is named at export, without blocking it", async ({ page }) => {
  const assertQuiet = watchForErrors(page);
  await resetStore(page);
  await page.goto("/mjf-nest", { waitUntil: "domcontentloaded" });
  await page.getByTestId("nest-order-next").fill("PO-7");
  await page.getByTestId("nest-file-input").setInputFiles([sample("trimesh_idler_riser.stl")]);
  const row = page.getByTestId("nest-row").first();
  await row.getByTestId("nest-row-qty").fill("40");
  await expect(row.getByTestId("nest-row-check")).not.toContainText("בבדיקה", { timeout: 90_000 });
  await page.getByTestId("nest-to-settings").click();
  await page.getByTestId("nest-budget").fill("0");
  // A low build keeps most copies out; only that build is planned.
  await page.getByTestId("nest-scope-next").check();
  await page.getByTestId("nest-advanced").locator("summary").first().click();
  await page.getByText("גובה בנייה מרבי").locator("..").locator("input").fill("40");
  await page.getByTestId("nest-start").click();
  await expect(page.getByTestId("nest-summary")).toBeVisible({ timeout: 120_000 });
  await page.getByTestId("nest-to-export").click();
  await expect(page.getByTestId("nest-orders-incomplete")).toContainText("הזמנה PO-7 אינה מלאה: חסרים");
  await expect(page.getByTestId("nest-order-row-0")).toContainText("▲ חסרים");
  await expect(page.getByTestId("nest-export-all")).toBeEnabled();
  await page.getByTestId("nest-orders-to-result").click();
  await expect(page.getByTestId("nest-unplaced")).toBeVisible();
  assertQuiet();
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("kits, calibration, orders and identifiers are all usable with lists and number fields", async ({ page }) => {
    const assertQuiet = watchForErrors(page);
    await loadKit(page);
    await page.getByTestId("nest-to-settings").click();
    await expect(page.getByTestId("nest-preflight-kits")).toBeVisible();
    await page.getByTestId("nest-budget").fill("0");
    await page.getByTestId("nest-advanced").locator("summary").first().click();
    await page.getByTestId("nest-scale").locator("summary").first().click();
    await page.getByTestId("nest-scale-y").fill("1.002");
    await page.getByTestId("nest-scale-y").blur();
    await expect(page.getByTestId("nest-scale-warning")).toBeVisible();
    await page.getByTestId("nest-scale-helper").locator("summary").click();
    await expect(page.getByTestId("nest-scale-nominal-x")).toBeVisible();
    await shot(page, "scale-phone");
    await page.getByTestId("nest-start").click();
    await expect(page.getByTestId("nest-summary")).toContainText("שובצו 5 מתוך 5", { timeout: 120_000 });
    await expect(page.getByTestId("nest-contents-kit")).toBeVisible();
    await page.getByTestId("nest-to-export").click();
    await expect(page.getByTestId("nest-orders")).toContainText("5 מתוך 5");
    await expect(page.getByTestId("nest-export-scale")).toContainText("Y 1.002");
    await page.getByTestId("nest-labels").locator("summary").click();
    await page.getByTestId("nest-labels-enable").check();
    await expect(page.getByTestId("nest-labels-sample")).toContainText("5 מזהים");
    const width = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, w: window.innerWidth }));
    expect(width.doc).toBeLessThanOrEqual(width.w);
    await shot(page, "export-phone");
    assertQuiet();
  });
});
