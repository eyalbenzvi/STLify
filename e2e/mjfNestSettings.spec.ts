/**
 * Nesting settings added by the roadmap: templates (F-17a), chamber zones
 * (F-06), fused-area thresholds (F-07), and tolerant loading of the records
 * written before them.
 */

import { expect, test, type Page } from "@playwright/test";
import { watchForErrors } from "./helpers";
import { downloadedZip, openWithParts, shot, zipText } from "./mjfNestHelpers";

async function openWithPart(page: Page, quantity = 4): Promise<void> {
  await openWithParts(page, ["trimesh_idler_riser.stl"], [quantity]);
}

test("a settings template is saved by name, survives a reload, shows when it was changed, and is deleted", async ({ page }) => {
  const assertQuiet = watchForErrors(page);
  await openWithPart(page);
  await page.getByTestId("nest-to-settings").click();
  await expect(page.getByTestId("nest-template-select")).toHaveValue("");

  await page.getByTestId("nest-spacing").fill("8");
  await page.getByTestId("nest-spacing").blur();
  await page.getByTestId("nest-template-save").click();
  await page.getByTestId("nest-template-name").fill("קוסמטי 8");
  await page.getByTestId("nest-template-save-confirm").click();
  await expect(page.getByTestId("nest-template-note")).toContainText("נשמרה במכשיר הזה");
  await expect(page.getByTestId("nest-template-select")).toHaveValue("קוסמטי 8");

  // The same name again is refused.
  await page.getByTestId("nest-template-save").click();
  await page.getByTestId("nest-template-name").fill("קוסמטי 8");
  await page.getByTestId("nest-template-save-confirm").click();
  await expect(page.getByTestId("nest-template-note")).toContainText("כבר יש תבנית בשם הזה");

  // The stored copy is what counts: wait for the debounce, then reload.
  await page.waitForTimeout(900);
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.getByTestId("step-settings").click();
  await expect(page.getByTestId("nest-template-select")).toHaveValue("קוסמטי 8");
  await expect(page.getByTestId("nest-spacing")).toHaveValue("8");

  // Back to the defaults, then the template again: all its settings return.
  await page.getByTestId("nest-template-select").selectOption("");
  await expect(page.getByTestId("nest-spacing")).toHaveValue("5");
  await page.getByTestId("nest-template-select").selectOption("קוסמטי 8");
  await expect(page.getByTestId("nest-spacing")).toHaveValue("8");

  // A change marks it, and offers to write it back.
  await page.getByTestId("nest-spacing").fill("9");
  await page.getByTestId("nest-spacing").blur();
  await expect(page.getByTestId("nest-template-select").locator("option:checked")).toContainText("(שונה)");
  await page.getByTestId("nest-template-update").click();
  await expect(page.getByTestId("nest-template-update")).toHaveCount(0);

  await page.getByTestId("nest-template-delete").click();
  await page.getByTestId("nest-template-delete-confirm").click();
  await expect(page.getByTestId("nest-template-select").locator("option")).toHaveCount(1);
  assertQuiet();
});

test("zones are typed as numbers, drawn in the chamber, block a run while invalid and keep parts out", async ({ page }) => {
  const assertQuiet = watchForErrors(page);
  await openWithPart(page, 6);
  await page.getByTestId("nest-to-settings").click();
  await page.getByTestId("nest-budget").fill("0");
  await page.getByTestId("nest-advanced").locator("summary").first().click();
  await expect(page.getByTestId("nest-margin-side")).toBeVisible();
  await page.getByTestId("nest-zones").locator("summary").click();
  // The table gives way to the chamber, with the legend.
  await expect(page.locator("canvas")).toBeVisible();
  await expect(page.getByText("אין אזורים. כל התא שבתוך השוליים זמין.")).toBeVisible();

  await page.getByTestId("nest-zone-add").click();
  await expect(page.getByTestId("nest-zones-legend")).toContainText("אדום מקווקו: אסור");
  await page.getByTestId("nest-zone-sx-0").fill("500");
  await page.getByTestId("nest-zone-sx-0").blur();
  // Clamped to the chamber: a zone cannot be typed larger than it.
  await expect(page.getByTestId("nest-zone-sx-0")).toHaveValue("380");
  await page.getByTestId("nest-zone-x-0").fill("100");
  await page.getByTestId("nest-zone-x-0").blur();
  await expect(page.getByTestId("nest-zone-error-0")).toContainText("האזור יוצא מהתא ב-100 מ״מ בציר X");
  await expect(page.getByTestId("nest-start")).toBeDisabled();
  await expect(page.getByTestId("nest-start-blocked")).toBeVisible();

  // The left half of the chamber, full height.
  await page.getByTestId("nest-zone-x-0").fill("0");
  await page.getByTestId("nest-zone-sx-0").fill("190");
  await page.getByTestId("nest-zone-sy-0").fill("284");
  await page.getByTestId("nest-zone-sy-0").blur();
  await page.getByTestId("nest-zone-full-height-0").click();
  await expect(page.getByTestId("nest-zone-sz-0")).toHaveValue("380");
  await expect(page.getByTestId("nest-zones-summary")).toContainText("נפח זמין לקינון");
  await expect(page.getByTestId("nest-zones-small")).toContainText("ייתכן שתידרש עוגה נוספת");
  await page.getByTestId("nest-zone-add-samples").click();
  await expect(page.getByTestId("nest-zone-add-samples")).toBeDisabled();
  await shot(page, "zones-desktop");
  // The reserved box goes again, with a confirmation in the row.
  await page.getByTestId("nest-zone-remove-1").click();
  await page.getByTestId("nest-zone-remove-confirm-1").click();
  await expect(page.getByTestId("nest-zone-1")).toHaveCount(0);

  await expect(page.getByTestId("nest-start")).toBeEnabled();
  await page.getByTestId("nest-start").click();
  await expect(page.getByTestId("nest-summary")).toContainText("שובצו 6 מתוך 6", { timeout: 90_000 });
  // Zones stay drawn on the result, and the CSV shows nothing left of X = 190.
  await expect(page.getByTestId("nest-zones-legend")).toBeVisible();
  await shot(page, "zones-result-desktop");
  await page.getByTestId("nest-to-export").click();
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("nest-export-all").click()]);
  const files = await downloadedZip(download);
  const lines = zipText(files, "placements.csv").trim().split(/\r?\n/).slice(1);
  expect(lines).toHaveLength(6);
  for (const line of lines) expect(Number(line.split(",")[5])).toBeGreaterThanOrEqual(190);
  // The build sheet lists the zone.
  expect(zipText(files, "report.html")).toContain("אזורי התא");
  assertQuiet();
});

test("fused-area warnings are shown on the chart and the list, never block, and a hard cap is opt-in", async ({ page }) => {
  const assertQuiet = watchForErrors(page);
  await openWithPart(page, 30);
  await page.getByTestId("nest-to-settings").click();
  await page.getByTestId("nest-budget").fill("0");
  await page.getByTestId("nest-advanced").locator("summary").first().click();
  await page.getByTestId("nest-heat").locator("summary").click();
  await expect(page.getByTestId("nest-heat-enforce")).not.toBeChecked();
  await page.getByTestId("nest-heat-area-pct").fill("5");
  await page.getByTestId("nest-heat-area-pct").blur();
  await page.getByTestId("nest-start").click();
  await expect(page.getByTestId("nest-summary")).toContainText("שובצו 30 מתוך 30", { timeout: 120_000 });

  await expect(page.getByTestId("nest-area-limit")).toBeVisible();
  await expect(page.getByTestId("nest-area-limit")).toContainText("5%");
  await expect(page.getByTestId("nest-heat-warnings")).toContainText("הסף 5%");
  await expect(page.getByTestId("nest-area-over")).toBeAttached();
  await expect(page.getByTestId("kpi-peak-layer")).toContainText("%");
  // "Show" cuts the view at that height.
  await page.getByTestId("nest-heat-show-0").click();
  await expect(page.getByText(/הצג עד גובה: \d+ מ״מ/)).toBeVisible();
  await shot(page, "heat-desktop");
  // The warning does not stop the export.
  await page.getByTestId("nest-to-export").click();
  await expect(page.getByTestId("nest-export-all")).toBeEnabled();

  // Enforced: no layer above the cap, at the price of height.
  await page.getByTestId("step-settings").click();
  await page.getByTestId("nest-advanced").locator("summary").first().click();
  await page.getByTestId("nest-heat").locator("summary").click();
  await page.getByTestId("nest-heat-enforce").check();
  await page.getByTestId("nest-start").click();
  await expect(page.getByTestId("nest-summary")).toBeVisible({ timeout: 120_000 });
  await expect(page.getByTestId("nest-heat-ok")).toContainText("אין שכבה מעל 5%");
  assertQuiet();
});

test("settings and a result written by the previous version still load", async ({ page }) => {
  const assertQuiet = watchForErrors(page);
  await openWithPart(page, 2);
  await page.getByTestId("nest-to-settings").click();
  await page.getByTestId("nest-budget").fill("0");
  await page.getByTestId("nest-start").click();
  await expect(page.getByTestId("nest-summary")).toBeVisible({ timeout: 90_000 });
  await page.waitForTimeout(1200);
  // Turn the stored records into what the old version wrote: v1 keys, no
  // zones, no heat thresholds, no heat measures on the builds.
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open("printcraft-mjf", 1);
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction("kv", "readwrite");
          const store = tx.objectStore("kv");
          const config = store.get("nest-config-v2");
          const run = store.get("nest-result-v2");
          tx.oncomplete = () => resolve();
          run.onsuccess = () => {
            const settings = { ...config.result.settings, spacingMm: 7 };
            for (const key of ["zones", "heatAreaWarnPct", "heatEnforce", "marginsPerWall", "diagonalMode", "cageGapMm"]) delete settings[key];
            store.put({ settings, target: "all", scope: "all" }, "nest-config-v1");
            const saved = run.result;
            for (const b of saved.result.builds) delete b.heat;
            saved.run.settings = settings;
            store.put(saved, "nest-result-v1");
            store.delete("nest-config-v2");
            store.delete("nest-result-v2");
          };
        };
      })
  );
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("nest-summary")).toContainText("שובצו 2 מתוך 2");
  await expect(page.getByTestId("kpi-parts")).toHaveText("2");
  // No heat measures on an old result: the chart is there, the list is not.
  await expect(page.getByTestId("nest-area-chart")).toBeVisible();
  await expect(page.getByTestId("kpi-peak-layer")).toHaveCount(0);
  await page.getByTestId("step-settings").click();
  await expect(page.getByTestId("nest-spacing")).toHaveValue("7");
  assertQuiet();
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("templates, zones and heat thresholds are fully usable with number fields", async ({ page }) => {
    const assertQuiet = watchForErrors(page);
    await openWithPart(page, 3);
    await page.getByTestId("nest-to-settings").click();
    await page.getByTestId("nest-template-save").click();
    await page.getByTestId("nest-template-name").fill("TPU");
    await page.getByTestId("nest-template-save-confirm").click();
    await expect(page.getByTestId("nest-template-select")).toHaveValue("TPU");
    await page.getByTestId("nest-advanced").locator("summary").first().click();
    await page.getByTestId("nest-zones").locator("summary").click();
    await page.getByTestId("nest-zone-add").click();
    await page.getByTestId("nest-zone-sx-0").fill("120");
    await page.getByTestId("nest-zone-sx-0").blur();
    await expect(page.getByTestId("nest-zones-summary")).toBeVisible();
    await page.getByTestId("nest-heat").locator("summary").click();
    await expect(page.getByTestId("nest-heat-area-pct")).toBeVisible();
    const width = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, w: window.innerWidth }));
    expect(width.doc).toBeLessThanOrEqual(width.w);
    await shot(page, "settings-phone");
    assertQuiet();
  });
});
