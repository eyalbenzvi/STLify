/**
 * MJF build nesting, end to end in a real browser.
 *
 * The engine is unit-tested; what only a browser shows is whether the
 * module is WIRED: files become table rows with converted units, the worker
 * actually runs, the result reaches the KPIs, and the export downloads a
 * package whose STL files sit where the result says. Each journey ends on a
 * consequence of the real pipeline, not on a button state.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { watchForErrors } from "./helpers";

const SAMPLES = join(process.cwd(), "test-assets/mjf-samples");
const sample = (name: string): string => join(SAMPLES, name);

/** Clearing the list asks first; a slip must not cost a day's queue. */
async function clearList(page: Page): Promise<void> {
  await page.getByTestId("nest-clear").click();
  await page.getByTestId("nest-clear-confirm").click();
}

async function openNest(page: Page): Promise<void> {
  await page.goto("/mjf-nest", { waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("nest-file-input")).toBeAttached();
  // Give the saved pool a moment to be restored before deciding to clear it.
  await page.waitForTimeout(500);
  // Start every journey from an empty pool: the list persists on the device.
  if (await page.getByTestId("nest-clear").isVisible().catch(() => false)) await clearList(page);
  await expect(page.getByTestId("kpi-unique")).toHaveText("0");
}

test("loads parts, converts units, nests them and exports a package", async ({ page }) => {
  const assertQuiet = watchForErrors(page);
  await openNest(page);

  await page.getByTestId("nest-file-input").setInputFiles([
    sample("trimesh_featuretype.stl"),
    sample("trimesh_idler_riser.stl"),
    sample("trimesh_plate_holes.stl"),
  ]);
  await expect(page.getByTestId("nest-row")).toHaveCount(3);

  // The inch-modelled bracket must arrive as 127 mm, not 5 mm.
  const rows = page.getByTestId("nest-row");
  await expect(rows.nth(0).getByTestId("nest-row-dims")).toContainText("127");
  await expect(rows.nth(0).getByTestId("nest-row-unit")).toHaveValue("inch");
  await expect(rows.nth(2).getByTestId("nest-row-unit")).toHaveValue("mm");
  await expect(page.getByTestId("nest-message-warn")).toContainText("שורטטו באינצ");

  // Every row gets a verdict from the background check.
  await expect(rows.nth(0).getByTestId("nest-row-check")).not.toContainText("בבדיקה", { timeout: 60_000 });
  await expect(rows.nth(2).getByTestId("nest-row-check")).not.toContainText("בבדיקה", { timeout: 60_000 });

  await rows.nth(0).getByTestId("nest-row-qty").fill("6");
  await rows.nth(1).getByTestId("nest-row-qty").fill("10");
  await expect(page.getByTestId("kpi-copies")).toHaveText("17");

  // Every row shows a drawn preview of the part, the name stays on one line,
  // and the side panel shows the hovered part large.
  const thumb = rows.nth(0).locator("img").first();
  await expect(thumb).toBeVisible();
  expect(await thumb.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(112);
  const nameBox = await rows.nth(0).getByTestId("nest-row-name").boundingBox();
  expect(nameBox?.height ?? 99).toBeLessThan(30);
  await rows.nth(2).hover();
  await expect(page.getByTestId("nest-preview")).toContainText("trimesh_plate_holes.stl");

  // Number entry: typing replaces the value, an empty field does not snap
  // back mid-edit, and the stepper adds one.
  const qty = rows.nth(2).getByTestId("nest-row-qty");
  await qty.click();
  await page.keyboard.type("25");
  await expect(qty).toHaveValue("25");
  await qty.press("Backspace");
  await qty.press("Backspace");
  await expect(qty).toHaveValue("");
  await page.keyboard.type("3");
  await qty.press("Enter");
  await expect(qty).toHaveValue("3");
  await rows.nth(2).getByRole("button", { name: /^הפחת/ }).click();
  await rows.nth(2).getByRole("button", { name: /^הפחת/ }).click();
  await expect(qty).toHaveValue("1");
  await expect(page.getByTestId("kpi-copies")).toHaveText("17");

  await page.getByTestId("nest-to-settings").click();
  await page.getByTestId("nest-budget").fill("0");
  await page.getByTestId("nest-start").click();

  await expect(page.getByTestId("nest-summary")).toContainText("שובצו 17 מתוך 17", { timeout: 120_000 });
  await expect(page.getByTestId("kpi-parts")).toHaveText("17");
  await expect(page.getByTestId("kpi-violations")).toHaveText("0");
  const density = Number((await page.getByTestId("kpi-density").innerText()).replace("%", ""));
  expect(density).toBeGreaterThan(0.5);
  // The headline density is the one definition the shop uses: part volume
  // over the full chamber.
  await expect(page.getByTestId("nest-density-card")).toContainText("חלקי נפח התא המלא");
  await expect(page.getByTestId("nest-density-card")).toContainText(`${density.toFixed(1)}%`);
  await expect(page.getByTestId("mjf-viewer")).toBeVisible();

  // The build can be inspected part by part, and the urgent questions are
  // answered on the screen: how much powder to load, how much room is left.
  await expect(page.getByTestId("nest-contents").locator("li")).toHaveCount(3);
  await expect(page.getByTestId("nest-loaded-powder")).toContainText("ק״ג");

  await page.getByTestId("nest-to-export").click();
  // The export is named, and addressed to a build software rather than to
  // a list of file formats.
  await page.getByTestId("nest-job-name").fill("T1");
  await expect(page.getByTestId("nest-target-buildManager")).toBeVisible();
  const download = page.waitForEvent("download");
  await page.getByTestId("nest-export-all").click();
  const file = await download;
  expect(file.suggestedFilename()).toBe("mjf-T1-01.zip");
  const zip = readFileSync(await file.path());
  // STORE-only ZIP: entry names are readable in the raw bytes.
  const text = zip.toString("latin1");
  expect(text).toContain("T1-01.3mf");
  expect(text).toContain("T1-01-flat.3mf");
  expect(text).toContain("T1-01-placements.csv");
  expect(text).toContain("T1-01-report.html");
  expect(text.split(".stl").length - 1).toBeGreaterThanOrEqual(17);

  // Closing the loop: what was sent to print leaves the queue.
  await page.getByTestId("nest-remove-exported").click();
  await expect(page.getByTestId("kpi-unique")).toHaveText("0");
  // …and a slip is undoable.
  await page.getByTestId("nest-undo-button").click();
  await expect(page.getByTestId("kpi-copies")).toHaveText("17");
  await clearList(page);
  assertQuiet();
});

test("explains parts that cannot be placed and keeps the pool across a reload", async ({ page }) => {
  const assertQuiet = watchForErrors(page);
  await openNest(page);
  await page.getByTestId("nest-file-input").setInputFiles([sample("trimesh_tray_bottom.stl"), sample("trimesh_idler_riser.stl")]);
  await expect(page.getByTestId("nest-row")).toHaveCount(2);
  const rows = page.getByTestId("nest-row");
  // A 356 mm sheet forced to lie flat cannot fit a 284 mm deep chamber.
  await rows.nth(0).getByTestId("nest-row-orientation").selectOption("flat");
  await rows.nth(1).getByTestId("nest-row-qty").fill("3");

  // The pool is saved on the device and restored.
  await page.waitForTimeout(1200);
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("nest-row")).toHaveCount(2);
  await expect(page.getByTestId("nest-row").nth(0).getByTestId("nest-row-orientation")).toHaveValue("flat");

  await page.getByTestId("nest-to-settings").click();
  await page.getByTestId("nest-budget").fill("0");
  await page.getByTestId("nest-start").click();
  await expect(page.getByTestId("nest-summary")).toContainText("שובצו 3 מתוך 4", { timeout: 120_000 });
  await expect(page.getByTestId("nest-unplaced")).toContainText("כיוון ההדפסה שנבחר");
  await page.getByTestId("step-parts").click();
  await clearList(page);
  assertQuiet();
});

test("rejects a file that is not an STL with a Hebrew explanation", async ({ page }) => {
  const assertQuiet = watchForErrors(page);
  await openNest(page);
  await page.getByTestId("nest-file-input").setInputFiles({
    name: "broken.stl",
    mimeType: "model/stl",
    buffer: Buffer.from("this is not a mesh at all"),
  });
  await expect(page.getByTestId("nest-message-error")).toContainText("broken.stl");
  await expect(page.getByTestId("nest-row")).toHaveCount(0);
  assertQuiet();
});

test("packs tiny parts into sinter cages and counts the parts, not the cages", async ({ page }) => {
  const assertQuiet = watchForErrors(page);
  await openNest(page);
  // An 11 mm part (small enough to cage) and a 127 mm one (not).
  await page.getByTestId("nest-file-input").setInputFiles([sample("trimesh_busted_broken_mesh.stl"), sample("trimesh_featuretype.stl")]);
  await expect(page.getByTestId("nest-row")).toHaveCount(2);
  const rows = page.getByTestId("nest-row");
  await rows.nth(0).getByTestId("nest-row-qty").fill("24");
  await rows.nth(1).getByTestId("nest-row-qty").fill("2");
  await page.getByTestId("nest-to-settings").click();
  await page.getByTestId("nest-budget").fill("0");
  await page.getByText("הגדרות מתקדמות").click();
  await page.getByTestId("nest-cages").check();
  await page.getByTestId("nest-start").click();
  await expect(page.getByTestId("nest-summary")).toContainText("שובצו 26 מתוך 26", { timeout: 180_000 });
  await expect(page.getByTestId("nest-message-info")).toContainText("כלובים");
  // Far fewer placed objects than parts: the small ones travel inside cages.
  const objects = Number(await page.getByTestId("kpi-parts").innerText());
  expect(objects).toBeLessThan(26);
  expect(objects).toBeGreaterThanOrEqual(3);
  await expect(page.getByTestId("kpi-violations")).toHaveText("0");
  await page.getByTestId("step-parts").click();
  await clearList(page);
  assertQuiet();
});

test("a part fixed in part preparation is saved back into its nesting row", async ({ page }) => {
  const assertQuiet = watchForErrors(page);
  await openNest(page);
  await page.getByTestId("nest-file-input").setInputFiles(sample("trimesh_featuretype.stl"));
  const row = page.getByTestId("nest-row").first();
  await row.getByTestId("nest-row-qty").fill("5");
  await expect(page.getByTestId("nest-preview")).toContainText("190.5");
  // The check verdict is a link to the findings.
  await expect(row.getByTestId("nest-row-check")).toContainText("הערות", { timeout: 60_000 });
  await row.getByTestId("nest-row-check").getByRole("button").click();
  await page.waitForURL(/mjf-prep/);
  await expect(page.getByTestId("prep-finding-thickSection")).toBeVisible({ timeout: 90_000 });

  await page.getByTestId("step-improve").click();
  await page.getByTestId("prep-lighten").click();
  await expect(page.getByTestId("prep-history")).toContainText("ריקון", { timeout: 120_000 });
  await page.getByTestId("prep-drain").click();
  await expect(page.getByTestId("prep-history")).toContainText("חורי ניקוז", { timeout: 120_000 });
  await page.getByTestId("prep-save-to-nest-header").click();

  await page.waitForURL(/mjf-nest/);
  await expect(page.getByTestId("nest-row")).toHaveCount(1);
  await expect(page.getByTestId("nest-message-info")).toContainText("עודכן ברשימה");
  // Same row, same quantity, lighter part.
  await expect(page.getByTestId("nest-row").first().getByTestId("nest-row-qty")).toHaveValue("5");
  await expect(page.getByTestId("nest-preview")).not.toContainText("190.5");
  await clearList(page);
  assertQuiet();
});

test("pre-flight: unconfirmed units and tiny parts are raised before nesting, and one build can be planned alone", async ({ page }) => {
  const assertQuiet = watchForErrors(page);
  await openNest(page);
  await page.getByTestId("nest-order-next").fill("PO-77");
  await page.getByTestId("nest-file-input").setInputFiles([sample("trimesh_idler_riser.stl"), sample("trimesh_busted_broken_mesh.stl")]);
  const rows = page.getByTestId("nest-row");
  await expect(rows).toHaveCount(2);
  // The order typed before the drop lands on every file of that drop.
  await rows.nth(0).getByTestId("nest-row-more").click();
  await expect(rows.nth(0).locator("xpath=following-sibling::tr[1]").getByTestId("nest-row-order")).toHaveValue("PO-77");
  // Dropping the same file again does not create a second row.
  await page.getByTestId("nest-file-input").setInputFiles(sample("trimesh_idler_riser.stl"));
  await expect(rows).toHaveCount(2);
  await expect(page.getByTestId("nest-message-warn").filter({ hasText: "כבר ברשימה" })).toBeVisible();

  await rows.nth(1).getByTestId("nest-row-qty").fill("6");
  await page.getByTestId("nest-to-settings").click();
  // The inch guess has not been confirmed: the run says so before it starts.
  await expect(page.getByTestId("nest-preflight-units")).toContainText("trimesh_idler_riser.stl");
  await expect(page.getByTestId("nest-preflight-tiny")).toContainText("קטנים מ-15");
  await page.getByTestId("step-parts").click();
  await rows.nth(0).getByTestId("nest-row-unit-confirm").click();
  await page.getByTestId("nest-to-settings").click();
  await expect(page.getByTestId("nest-preflight-units")).toHaveCount(0);

  await page.getByTestId("nest-budget").fill("0");
  await page.getByTestId("nest-scope-next").check();
  await page.getByTestId("nest-start").click();
  await expect(page.getByTestId("nest-summary")).toContainText("שובצו 7 מתוך 7", { timeout: 120_000 });
  await expect(page.getByTestId("nest-summary")).toContainText("עוגה אחת");
  await page.getByTestId("step-parts").click();
  await clearList(page);
  assertQuiet();
});

test("a debug file downloaded from the result replays headlessly to the same build", async ({ page }, testInfo) => {
  const assertQuiet = watchForErrors(page);
  await openNest(page);
  await page.getByTestId("nest-file-input").setInputFiles([sample("trimesh_featuretype.stl"), sample("trimesh_plate_holes.stl")]);
  const rows = page.getByTestId("nest-row");
  await expect(rows).toHaveCount(2);
  await rows.nth(0).getByTestId("nest-row-qty").fill("4");
  await page.getByTestId("nest-to-settings").click();
  await page.getByTestId("nest-budget").fill("0");
  await page.getByTestId("nest-start").click();
  await expect(page.getByTestId("nest-summary")).toContainText("שובצו 5 מתוך 5", { timeout: 120_000 });

  // A reload (or a phone that froze the page) must not cost the result:
  // it comes back with the list, and the debug file is still on offer.
  await page.waitForTimeout(1500);
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("nest-summary")).toContainText("שובצו 5 מתוך 5", { timeout: 30_000 });
  await expect(page.getByTestId("kpi-parts")).toHaveText("5");
  await page.getByTestId("nest-debug").locator("summary").click();

  const download = page.waitForEvent("download");
  await page.getByTestId("nest-debug-download").click();
  const file = testInfo.outputPath("nest-debug.zip");
  await (await download).saveAs(file);

  // The same file a user would send: the CLI must read it and reach the
  // recorded outcome with the recorded settings.
  const { execFileSync } = await import("node:child_process");
  const out = execFileSync("npx", ["tsx", "cli/nestReplay.ts", file, "--seconds", "0", "--iterations", "1"], { encoding: "utf8" });
  expect(out).toContain("trimesh_featuretype.stl: 127x63.5x34.925 mm");
  expect(out).toContain("unit inch");
  const lines = out.split("\n").filter((l) => l.startsWith("build 1:"));
  expect(lines).toHaveLength(2);
  // Recorded and replayed lines must agree word for word: same parts, same
  // density, same height.
  expect(lines[1]).toBe(lines[0]);
  expect(lines[0]).toContain("trimesh_featuretype.stl x4");
  expect(lines[0]).toContain("trimesh_plate_holes.stl x1");
  assertQuiet();
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("the whole journey fits a 390 px screen: cards instead of a table, no sideways scroll", async ({ page }) => {
    const assertQuiet = watchForErrors(page);
    /** Neither the document nor the scrolling frame may be wider than the screen. */
    const fits = async (where: string): Promise<void> => {
      const m = await page.evaluate(() => ({
        doc: document.documentElement.scrollWidth,
        frame: document.querySelector("header")?.parentElement?.scrollWidth ?? 0,
        width: window.innerWidth,
      }));
      expect(m.doc, `document width on ${where}`).toBeLessThanOrEqual(m.width);
      expect(m.frame, `frame width on ${where}`).toBeLessThanOrEqual(m.width);
    };

    await openNest(page);
    await fits("the empty list");
    // All five steps are on the bar without scrolling it.
    for (const id of ["parts", "settings", "run", "result", "export"]) await expect(page.getByTestId(`step-${id}`)).toBeInViewport();

    await page.getByTestId("nest-file-input").setInputFiles([
      sample("trimesh_featuretype.stl"),
      sample("trimesh_idler_riser.stl"),
      sample("nasa_fablab_artifact.stl"),
    ]);
    const rows = page.getByTestId("nest-row");
    await expect(rows).toHaveCount(3);
    // Every part is a card that lies inside the screen, not a 820 px row.
    for (let i = 0; i < 3; i++) {
      const box = await rows.nth(i).boundingBox();
      expect(box?.x ?? -1).toBeGreaterThanOrEqual(0);
      expect((box?.x ?? 0) + (box?.width ?? 999)).toBeLessThanOrEqual(390);
    }
    // The step's main action is pinned in view however long the list is.
    await expect(page.getByTestId("nest-to-settings")).toBeInViewport();

    // Quantity: typed, then nudged with a finger-sized button; the field is
    // 16 px so a phone does not zoom into it.
    const qty = rows.nth(0).getByTestId("nest-row-qty");
    await qty.fill("6");
    const plus = rows.nth(0).getByRole("button", { name: /^הוסף/ });
    const plusBox = await plus.boundingBox();
    expect(Math.min(plusBox?.width ?? 0, plusBox?.height ?? 0)).toBeGreaterThanOrEqual(44);
    await plus.click();
    await expect(qty).toHaveValue("7");
    await expect(page.getByTestId("kpi-copies")).toHaveText("9");
    expect(await qty.evaluate((el) => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(16);

    // The occasional controls are folded into the card and one tap away.
    await expect(rows.nth(0).getByTestId("nest-row-orientation")).toBeHidden();
    await rows.nth(0).getByTestId("nest-row-more").click();
    await rows.nth(0).getByTestId("nest-row-orientation").selectOption("flat");
    await rows.nth(0).getByTestId("nest-row-mandatory").check();
    await expect(rows.nth(0).getByTestId("nest-row-more")).toContainText("שוכב");
    await expect(rows.nth(0).getByTestId("nest-row-more")).toContainText("חובה");
    await rows.nth(0).getByTestId("nest-row-more").click();

    // No pointer to hover with: the picture opens the large preview.
    await expect(page.getByTestId("nest-preview")).toBeHidden();
    await rows.nth(2).getByTestId("nest-row-thumb").click();
    await expect(page.getByTestId("nest-preview-sheet")).toContainText("nasa_fablab_artifact.stl");
    await page.getByTestId("nest-preview-sheet-close").click();
    await expect(page.getByTestId("nest-preview-sheet")).toHaveCount(0);

    // One quantity for every row is still there, folded.
    await page.getByTestId("nest-bulk-toggle").click();
    await expect(page.getByTestId("nest-bulk-apply")).toBeVisible();
    await page.getByTestId("nest-bulk-toggle").click();
    await fits("the parts list");

    await page.getByTestId("nest-to-settings").click();
    await expect(page.getByTestId("nest-table")).toBeHidden();
    await page.getByTestId("nest-budget").fill("0");
    await fits("the settings");
    await expect(page.getByTestId("nest-start")).toBeInViewport();
    await page.getByTestId("nest-start").click();

    await expect(page.getByTestId("nest-summary")).toContainText("שובצו 9 מתוך 9", { timeout: 120_000 });
    // The build is drawn across the screen at a usable height, with the
    // slider that cuts it right below and the way onward pinned.
    const viewer = await page.getByTestId("mjf-viewer").boundingBox();
    expect(viewer?.width ?? 0).toBeGreaterThanOrEqual(380);
    expect(viewer?.height ?? 0).toBeGreaterThanOrEqual(260);
    expect(viewer?.height ?? 999).toBeLessThanOrEqual(844 / 2);
    await expect(page.getByTestId("nest-clip")).toBeInViewport();
    await expect(page.getByTestId("kpi-parts")).toHaveText("9");
    await fits("the result");
    await expect(page.getByTestId("nest-to-export")).toBeInViewport();
    await page.getByTestId("nest-to-export").click();

    await page.getByTestId("nest-job-name").fill("M1");
    await fits("the export");
    await expect(page.getByTestId("nest-export-all")).toBeInViewport();
    const download = page.waitForEvent("download");
    await page.getByTestId("nest-export-all").click();
    expect((await download).suggestedFilename()).toBe("mjf-M1-01.zip");

    await page.getByTestId("step-parts").click();
    await clearList(page);
    assertQuiet();
  });
});
