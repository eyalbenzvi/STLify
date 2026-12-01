/**
 * Part preparation: defects found by using the screen on the real sample
 * parts. Each test is the journey that went wrong, ending on what the part
 * actually is afterwards rather than on the message.
 */

import { readFileSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { watchForErrors } from "./helpers";
import { kpiNumber, loadSample, openPrep, sample } from "./mjfPrepHelpers";

/** The nesting list as stored on the device. */
async function nestRows(page: Page): Promise<{ name: string; geometryApproval?: string; labelField?: unknown }[]> {
  return page.evaluate(
    () =>
      new Promise((resolve) => {
        const open = indexedDB.open("printcraft-mjf", 1);
        open.onsuccess = () => {
          const all = open.result.transaction("kv").objectStore("kv").getAll();
          all.onsuccess = () => resolve(((all.result as { pool?: unknown[] }[]).find((v) => v && v.pool)?.pool ?? []) as never);
        };
      })
  );
}

test("cancel means cancel: a hollowing that was cancelled is not applied when it finishes", async ({ page }) => {
  const assertQuiet = watchForErrors(page);
  await openPrep(page);
  await loadSample(page, "trimesh_featuretype.stl");
  const before = await kpiNumber(page, "kpi-weight");
  await page.getByTestId("step-improve").click();
  await page.getByTestId("prep-lighten").click();
  await page.getByTestId("job-cancel").click();
  // The screen is free at once …
  await expect(page.getByTestId("job-progress")).toHaveCount(0, { timeout: 3000 });
  // … and stays as it was after the abandoned calculation has run its course.
  await page.waitForTimeout(15_000);
  await expect(page.getByTestId("prep-history").locator("li")).toHaveCount(1);
  await expect(page.getByTestId("kpi-trapped")).toHaveCount(0);
  expect(await kpiNumber(page, "kpi-weight")).toBe(before);
  // The next operation runs normally.
  await page.getByTestId("prep-lighten").click();
  await expect(page.getByTestId("prep-history").locator("li")).toHaveCount(2, { timeout: 120_000 });
  expect(await kpiNumber(page, "kpi-weight")).toBeLessThan(before * 0.9);
  assertQuiet();
});

test("a label proposal made before hollowing cannot put the solid part back", async ({ page }) => {
  const assertQuiet = watchForErrors(page);
  await openPrep(page);
  await loadSample(page, "trimesh_idler_riser.stl");
  const solid = await kpiNumber(page, "kpi-weight");
  await page.getByTestId("step-improve").click();
  await page.getByTestId("prep-label").locator("summary").click();
  await page.getByTestId("prep-label-text").fill("AB-12");
  await page.getByTestId("prep-label-suggest").click();
  await page.getByTestId("prep-label-preview").click();
  await expect(page.getByTestId("prep-label-apply")).toBeVisible({ timeout: 60_000 });
  // The part changes under the proposal.
  await page.getByTestId("prep-lighten").click();
  await expect(page.getByTestId("kpi-trapped")).toBeVisible({ timeout: 120_000 });
  const hollow = await kpiNumber(page, "kpi-weight");
  expect(hollow).toBeLessThan(solid * 0.95);
  // The proposal for the old shape is gone, and says why.
  await expect(page.getByTestId("prep-label-apply")).toHaveCount(0);
  await expect(page.getByTestId("prep-label-stale")).toBeVisible();
  // A new proposal is for the hollow part: applying it keeps the weight.
  await page.getByTestId("prep-label-suggest").click();
  await page.getByTestId("prep-label-preview").click();
  await page.getByTestId("prep-label-apply").click();
  await expect(page.getByTestId("prep-history").locator("li")).toHaveCount(3, { timeout: 120_000 });
  expect(await kpiNumber(page, "kpi-weight")).toBeLessThan(solid * 0.95);
  assertQuiet();
});

test("a change that does not block nesting still reaches the nesting row, marked unsigned; the part on screen is the one restored", async ({ page }) => {
  const assertQuiet = watchForErrors(page);
  await openPrep(page);
  // Another part first: coming back must not restore this one.
  await loadSample(page, "trimesh_busted_broken_mesh.stl");
  await page.waitForTimeout(1200);
  await page.getByTestId("step-load").click();
  await loadSample(page, "trimesh_idler_riser.stl");
  await page.getByTestId("step-improve").click();
  await page.getByTestId("prep-lighten").click();
  await expect(page.getByTestId("kpi-trapped")).toBeVisible({ timeout: 120_000 });
  await page.getByTestId("step-export").click();
  await expect(page.getByTestId("prep-g1b")).toContainText("ריקון");
  // Hollowing is recorded, not blocked.
  await expect(page.getByTestId("prep-add-to-nest")).toBeEnabled();
  await page.getByTestId("prep-add-to-nest").click();
  await page.waitForURL(/mjf-nest/);
  await expect(page.getByTestId("nest-row").filter({ hasText: "idler_riser" })).toHaveCount(1);
  const row = (await nestRows(page)).find((r) => r.name.includes("idler_riser"));
  expect(row?.geometryApproval).toContain("שונה: ריקון");
  expect(row?.geometryApproval).toContain("לא נרשם אישור");
  await page.getByTestId("nest-clear").click();
  await page.getByTestId("nest-clear-confirm").click();
  await page.goto("/mjf-prep");
  await expect(page.getByTestId("prep-message-info")).toContainText("idler_riser", { timeout: 90_000 });
  assertQuiet();
});

test("the section does not follow the user into another step", async ({ page }) => {
  const assertQuiet = watchForErrors(page);
  await openPrep(page);
  await loadSample(page, "trimesh_idler_riser.stl");
  await page.getByTestId("prep-section-toggle").click();
  await expect(page.getByTestId("prep-section")).toBeVisible();
  await page.getByTestId("step-improve").click();
  await expect(page.getByTestId("prep-section")).toHaveCount(0);
  await expect(page.getByTestId("prep-section-toggle")).toHaveAttribute("aria-pressed", "false");
  // Nor does it hide the part from a tool that waits for a click on it.
  await page.getByTestId("prep-section-toggle").click();
  await page.getByTestId("prep-drain-pick").click();
  await expect(page.getByTestId("prep-viewer-toolbar")).toHaveCount(0);
  await page.getByTestId("prep-drain-pick").click();
  await page.getByTestId("step-check").click();
  await expect(page.getByTestId("prep-section")).toHaveCount(0);
  assertQuiet();
});

test("holes that touch at a point are not closed with a fin; the wizard does not call the part ready", async ({ page }) => {
  const assertQuiet = watchForErrors(page);
  // The bracket with every 40th triangle missing.
  const source = readFileSync(sample("trimesh_idler_riser.stl"));
  const count = source.readUInt32LE(80);
  const kept: Buffer[] = [];
  for (let t = 0; t < count; t++) if (t % 40 !== 7) kept.push(source.subarray(84 + t * 50, 84 + (t + 1) * 50));
  const header = Buffer.alloc(84);
  header.writeUInt32LE(kept.length, 80);
  await openPrep(page);
  await page.getByTestId("prep-file-input").setInputFiles({ name: "holed.stl", mimeType: "model/stl", buffer: Buffer.concat([header, ...kept]) });
  await page.getByTestId("prep-unit-accept").click();
  await expect(page.getByTestId("prep-readiness")).toContainText("לא מוכן", { timeout: 90_000 });
  await page.getByTestId("prep-repair-open").first().click();
  await expect(page.getByTestId("prep-repair-diagnosis")).toBeVisible({ timeout: 60_000 });
  await page.getByTestId("prep-repair-run-basic").click();
  await expect(page.getByTestId("prep-repair-run-holes")).toBeVisible({ timeout: 120_000 });
  await page.getByTestId("prep-repair-run-holes").click();
  // Most holes close; the two pairs that share a corner stay open, and the
  // stage says so instead of reporting a closed, ready part.
  await expect(page.getByTestId("prep-repair-state-3")).toHaveText("לא הספיק", { timeout: 120_000 });
  await expect(page.getByTestId("prep-repair-stage-3")).toContainText("דופן כפולה");
  await expect(page.getByTestId("prep-repair-sound")).toHaveCount(0);
  await page.getByTestId("prep-repair-back").click();
  // No wall of no thickness was invented.
  await expect(page.getByTestId("prep-readiness")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("prep-finding-thinWall")).toHaveCount(0);
  await expect(page.getByTestId("prep-finding-meshOpen")).toBeVisible();
  assertQuiet();
});

test("a label that would open the mesh of a faulty part is refused", async ({ page }) => {
  const assertQuiet = watchForErrors(page);
  await openPrep(page);
  await loadSample(page, "trimesh_adis16480_housing.stl");
  // Only the engraved text of this housing is a "small detail".
  await expect(page.getByTestId("prep-finding-small-emboss")).toContainText("0.13");
  await page.getByTestId("step-improve").click();
  await page.getByTestId("prep-label").locator("summary").click();
  await page.getByTestId("prep-label-text").fill("A-1042");
  await page.getByTestId("prep-label-suggest").click();
  await page.getByTestId("prep-label-preview").click();
  await expect(page.getByTestId("prep-label-refused")).toContainText("פותחת את הרשת", { timeout: 60_000 });
  await expect(page.getByTestId("prep-label-apply")).toHaveCount(0);
  await expect(page.getByTestId("prep-history").locator("li")).toHaveCount(1);
  assertQuiet();
});

test("machined steps, treads and grooves are not reported as small embossed details", async ({ page }) => {
  const assertQuiet = watchForErrors(page);
  await openPrep(page);
  for (const file of ["trimesh_featuretype.stl", "nasa_mars2020_sample_tube.stl"]) {
    await loadSample(page, file);
    await expect(page.getByTestId("prep-finding-thickSection")).toBeVisible();
    await expect(page.getByTestId("prep-finding-small-emboss")).toHaveCount(0);
    await page.getByTestId("step-load").click();
  }
  assertQuiet();
});

for (const width of [360, 390, 412]) {
  test(`phone ${width} px: no sideways scroll, status in view, pick tools replaced by the available-on-a-computer line`, async ({ page }) => {
    const assertQuiet = watchForErrors(page);
    await page.setViewportSize({ width, height: 844 });
    await openPrep(page);
    await loadSample(page, "trimesh_idler_riser.stl");
    const sideways = (): Promise<number> => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(await sideways()).toBe(0);
    // The status is the first thing in the one-line summary bar.
    const status = await page.getByTestId("kpi-status").boundingBox();
    expect(status && status.x >= 0 && status.x + status.width <= width).toBe(true);
    await page.getByTestId("prep-measure-toggle").click();
    await expect(page.getByTestId("prep-measure-desktop-only")).toContainText("זמין במחשב");
    await page.getByTestId("prep-measure-toggle").click();
    await page.getByTestId("step-improve").click();
    expect(await sideways()).toBe(0);
    await expect(page.getByTestId("prep-drain-pick")).toHaveCount(0);
    await expect(page.getByTestId("prep-drain-pick-desktop-only")).toContainText("זמין במחשב");
    await page.getByTestId("prep-label").locator("summary").click();
    await expect(page.getByTestId("prep-label-pick")).toHaveCount(0);
    await expect(page.getByTestId("prep-label-pick-desktop-only")).toContainText("זמין במחשב");
    await page.getByTestId("prep-texture").locator("summary").click();
    await expect(page.getByTestId("prep-texture-desktop-only")).toContainText("זמין במחשב");
    // Every control is at least 40 px in its smaller direction, and no field zooms the page.
    const problems = await page.evaluate(() => {
      const out: string[] = [];
      for (const e of Array.from(document.querySelectorAll<HTMLElement>("button, a, select, input, summary"))) {
        const box = e.getBoundingClientRect();
        if (box.width === 0 || box.height === 0 || (e as HTMLInputElement).type === "file") continue;
        const tick = e.tagName === "INPUT" && ["checkbox", "radio"].includes((e as HTMLInputElement).type);
        const target = tick && e.closest("label") ? (e.closest("label") as HTMLElement).getBoundingClientRect() : box;
        if (Math.min(target.width, target.height) < 40) out.push(`small: ${e.dataset.testid ?? e.innerText.slice(0, 30)} ${Math.round(target.width)}x${Math.round(target.height)}`);
        if ((e.tagName === "SELECT" || (e.tagName === "INPUT" && !tick && (e as HTMLInputElement).type !== "range")) && parseFloat(getComputedStyle(e).fontSize) < 16) out.push(`font: ${e.dataset.testid}`);
      }
      return out;
    });
    expect(problems).toEqual([]);
    assertQuiet();
  });
}
