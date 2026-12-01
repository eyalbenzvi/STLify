/**
 * STEP import in a real browser: the converter is a 7.6 MB WASM file that is
 * fetched by a dedicated worker, so the things worth proving are that it is
 * NOT fetched until a STEP file is chosen, that the part arrives with the
 * dimensions written in the file, and that a file that cannot become a part
 * says why instead of loading something empty.
 */

import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { watchForErrors } from "./helpers";

const step = (name: string): string => join(process.cwd(), "test-assets/step", name);
const stl = (name: string): string => join(process.cwd(), "test-assets/mjf-samples", name);

/** Record every request for the converter's files. */
function watchConverter(page: Page): { urls: string[]; wasmBytes: () => Promise<number> } {
  const urls: string[] = [];
  let wasm: Promise<number> = Promise.resolve(0);
  page.on("request", (request) => {
    if (request.url().includes("/occt/")) urls.push(new URL(request.url()).pathname);
  });
  page.on("response", (response) => {
    if (response.url().endsWith("/occt/occt-import-js.wasm")) wasm = response.body().then((b) => b.length, () => 0);
  });
  return { urls, wasmBytes: () => wasm };
}

async function openPrep(page: Page): Promise<void> {
  // Wait for hydration too: a file chosen before React attaches its handlers is lost.
  await page.goto("/mjf-prep", { waitUntil: "networkidle" });
  await expect(page.getByTestId("prep-file-input")).toBeAttached();
}

async function openNest(page: Page): Promise<void> {
  await page.goto("/mjf-nest", { waitUntil: "networkidle" });
  await expect(page.getByTestId("nest-file-input")).toBeAttached();
}

test("part preparation: nothing of the converter is downloaded until a STEP file is chosen; then the box loads at 20 x 30 x 10 mm", async ({ page }) => {
  const assertQuiet = watchForErrors(page);
  const converter = watchConverter(page);
  await openPrep(page);
  await expect(page.getByTestId("prep-file-input")).toHaveAttribute("accept", /\.step,\.stp/);

  // A whole STL journey first: load and check a part.
  await page.getByTestId("prep-file-input").setInputFiles(stl("trimesh_plate_holes.stl"));
  await expect(page.getByTestId("prep-readiness")).toBeVisible({ timeout: 90_000 });
  await page.waitForLoadState("networkidle");
  expect(converter.urls, "no converter request before a STEP file").toEqual([]);

  await page.getByTestId("step-load").click();
  await page.getByTestId("prep-file-input").setInputFiles(step("box-20x30x10.step"));
  await expect(page.getByTestId("prep-dims")).toHaveText("20.0 × 30.0 × 10.0 mm", { timeout: 90_000 });
  // The file states its unit: no question was asked on the way.
  await expect(page.getByTestId("prep-unit-question")).toHaveCount(0);
  await expect(page.getByTestId("kpi-volume")).toContainText("6.0");

  expect(converter.urls.sort()).toEqual(["/occt/occt-import-js.js", "/occt/occt-import-js.wasm"]);
  // The binary is the separate, unmodified library file.
  expect(await converter.wasmBytes()).toBe(7_604_031);

  await page.getByTestId("step-load").click();
  await expect(page.getByTestId("prep-step-summary")).toContainText("STEP · 0.02 מ״מ / 10°");
  await expect(page.getByTestId("prep-step-summary")).toContainText("מילימטרים");
  assertQuiet();
});

test("nesting: STEP and STL load side by side; inches are converted, two solids stay one part", async ({ page }) => {
  const assertQuiet = watchForErrors(page);
  const converter = watchConverter(page);
  await openNest(page);
  await page.getByTestId("nest-file-input").setInputFiles(stl("trimesh_plate_holes.stl"));
  await expect(page.getByTestId("nest-row")).toHaveCount(1);
  await page.waitForLoadState("networkidle");
  expect(converter.urls).toEqual([]);

  await page.getByTestId("nest-file-input").setInputFiles([step("box-20x30x10.step"), step("box-inch.stp"), step("two-boxes.step")]);
  const rows = page.getByTestId("nest-row");
  await expect(rows).toHaveCount(4, { timeout: 90_000 });
  const dims = await page.getByTestId("nest-row-dims").allInnerTexts();
  const sorted = (text: string): number[] => (text.match(/[\d.]+/g) ?? []).map(Number).sort((a, b) => a - b);
  expect(sorted(dims[1])).toEqual([10, 20, 30]);
  // 1 x 2 x 0.5 inch = 25.4 x 50.8 x 12.7 mm; the list shows whole millimetres.
  expect(sorted(dims[2])).toEqual([13, 25, 51]);
  // Two boxes, 20 mm apart: one row spanning both.
  expect(sorted(dims[3])).toEqual([10, 30, 50]);
  await expect(page.getByTestId("nest-step-summary")).toHaveCount(3);
  await expect(page.getByTestId("nest-step-notice")).toContainText("2 גופים");
  // Units came from the files: no "check the units" question for the STEP rows.
  await expect(page.getByTestId("nest-message-error")).toHaveCount(0);
  assertQuiet();
});

test("a STEP file that cannot become a part says why, and nothing is loaded", async ({ page }) => {
  await openNest(page);
  await page.getByTestId("nest-file-input").setInputFiles([step("surface-only.step"), step("truncated.step")]);
  const errors = page.getByTestId("nest-message-error");
  await expect(errors).toHaveCount(2, { timeout: 90_000 });
  await expect(errors.nth(0)).toContainText("surface-only.step");
  await expect(errors.nth(0)).toContainText("משטחים בלבד");
  await expect(errors.nth(0)).toContainText("גוף מוצק (Solid)");
  await expect(errors.nth(1)).toContainText("truncated.step");
  await expect(errors.nth(1)).toContainText("לא נקרא כ-STEP תקין");
  await expect(errors.nth(1)).toContainText("AP214");
  await expect(page.getByTestId("nest-row")).toHaveCount(0);

  await openPrep(page);
  await page.getByTestId("prep-file-input").setInputFiles(step("surface-only.step"));
  await expect(page.getByTestId("prep-message-error")).toContainText("משטחים בלבד", { timeout: 90_000 });
  await expect(page.getByTestId("prep-message-error")).toContainText("שלחו STL");
  // Still on the load step, with no part.
  await expect(page.getByTestId("prep-file-input")).toBeAttached();
  await expect(page.getByTestId("prep-dims")).toHaveCount(0);
});

test("when the converter cannot be downloaded: a clear message, STL still works, and 'try again' loads the file", async ({ page }) => {
  await page.route("**/occt/occt-import-js.wasm", (route) => route.abort());
  await openNest(page);
  await page.getByTestId("nest-file-input").setInputFiles([step("box-20x30x10.step"), stl("trimesh_plate_holes.stl")]);
  await expect(page.getByTestId("nest-message-error")).toContainText("רכיב ה-STEP לא נטען", { timeout: 90_000 });
  await expect(page.getByTestId("nest-message-error")).toContainText("קובצי STL עובדים כרגיל");
  // The STL from the same drop loaded normally.
  await expect(page.getByTestId("nest-row")).toHaveCount(1);
  await expect(page.getByTestId("nest-step-unavailable")).toBeVisible();

  await page.unroute("**/occt/occt-import-js.wasm");
  await page.getByTestId("nest-step-retry").click();
  await expect(page.getByTestId("nest-row")).toHaveCount(2, { timeout: 90_000 });
  await expect(page.getByTestId("nest-step-unavailable")).toHaveCount(0);
});

test("the conversion shows what it is doing and can be cancelled; cancelling loads nothing", async ({ page }) => {
  // Hold the converter download so the progress line can be read and cancelled.
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/occt/occt-import-js.wasm", async (route) => {
    await held;
    await route.continue().catch(() => {});
  });
  await openPrep(page);
  await page.getByTestId("prep-file-input").setInputFiles(step("box-20x30x10.step"));
  await expect(page.getByTestId("job-progress")).toContainText("טוען את רכיב ה-STEP (כ-7.7MB, פעם אחת)");
  await page.getByTestId("job-cancel").click();
  await expect(page.getByTestId("prep-message-error")).toContainText("בוטלה");
  await expect(page.getByTestId("job-progress")).toHaveCount(0);
  await expect(page.getByTestId("prep-dims")).toHaveCount(0);
  release();

  // The same file loads normally afterwards.
  await page.unroute("**/occt/occt-import-js.wasm");
  await page.getByTestId("prep-file-input").setInputFiles(step("box-20x30x10.step"));
  await expect(page.getByTestId("prep-dims")).toHaveText("20.0 × 30.0 × 10.0 mm", { timeout: 90_000 });
});

test("part preparation: two solids arrive as one part and the multi-body finding offers the split; a new accuracy offers to convert again", async ({ page }) => {
  const assertQuiet = watchForErrors(page);
  await openPrep(page);
  await page.getByTestId("prep-file-input").setInputFiles(step("two-boxes.step"));
  await expect(page.getByTestId("prep-dims")).toHaveText("50.0 × 30.0 × 10.0 mm", { timeout: 90_000 });
  await expect(page.getByTestId("prep-finding-multiBody")).toContainText("2 גופים");

  await page.getByTestId("step-load").click();
  await expect(page.getByTestId("prep-step-notice")).toContainText("2 גופים");
  await expect(page.getByTestId("prep-step-reconvert")).toHaveCount(0);
  await page.getByTestId("prep-step-quality").locator("summary").click();
  await expect(page.getByTestId("prep-step-chord")).toHaveValue("0.02");
  await expect(page.getByTestId("prep-step-angle")).toHaveValue("10");
  await page.getByTestId("prep-step-chord").fill("0.1");
  await page.getByTestId("prep-step-chord").blur();
  await page.getByTestId("prep-step-reconvert").click();
  await expect(page.getByTestId("prep-dims")).toHaveText("50.0 × 30.0 × 10.0 mm", { timeout: 90_000 });
  await page.getByTestId("step-load").click();
  await expect(page.getByTestId("prep-step-summary")).toContainText("STEP · 0.1 מ״מ / 10°");
  assertQuiet();
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("choosing a STEP file works in both screens, and the download size is stated before it happens", async ({ page }) => {
    const assertQuiet = watchForErrors(page);
    const fits = async (where: string): Promise<void> => {
      const m = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, width: window.innerWidth }));
      expect(m.doc, `document width on ${where}`).toBeLessThanOrEqual(m.width);
    };

    await openPrep(page);
    await expect(page.getByTestId("prep-step-size-note")).toBeVisible();
    await expect(page.getByTestId("prep-step-size-note")).toContainText("כ-7.7MB, פעם אחת");
    await fits("prep, empty");
    await page.getByTestId("prep-file-input").setInputFiles(step("box-inch.stp"));
    await expect(page.getByTestId("prep-dims")).toHaveText("25.4 × 50.8 × 12.7 mm", { timeout: 90_000 });
    await expect(page.getByTestId("prep-unit-question")).toHaveCount(0);
    await fits("prep, after STEP");
    // The accuracy fields are plain number fields: usable on a phone.
    await page.getByTestId("step-load").click();
    await page.getByTestId("prep-step-quality").locator("summary").click();
    await expect(page.getByTestId("prep-step-chord")).toBeVisible();
    await expect(page.getByTestId("prep-step-summary")).toContainText("אינצ׳ים");
    await fits("prep, accuracy open");

    await openNest(page);
    await expect(page.getByTestId("nest-step-size-note")).toContainText("כ-7.7MB");
    // No accuracy settings in nesting: fixed at the defaults.
    await expect(page.getByTestId("nest-step-quality")).toHaveCount(0);
    await page.getByTestId("nest-file-input").setInputFiles(step("box-20x30x10.step"));
    await expect(page.getByTestId("nest-row")).toHaveCount(1, { timeout: 90_000 });
    await expect(page.getByTestId("nest-row-dims")).toContainText("30");
    await fits("nest, after STEP");
    assertQuiet();
  });
});
