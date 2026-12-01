/**
 * MJF part preparation, end to end in a real browser.
 *
 * Each journey ends on a number the real pipeline produced — weight, the
 * list of findings, a safety factor — because a button that lights up
 * proves nothing about whether the worker, the kernel and the checks are
 * actually connected.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { watchForErrors } from "./helpers";

const sample = (name: string): string => join(process.cwd(), "test-assets/mjf-samples", name);

async function openPrep(page: Page): Promise<void> {
  await page.goto("/mjf-prep", { waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("prep-file-input")).toBeAttached();
  // The file input exists in the server's HTML; wait until it is wired up.
  await expect(page.getByTestId("prep-ready")).toBeAttached();
}

/** Count viewer pixels matching a colour test — proves an overlay is DRAWN. */
async function countPixels(page: Page, kind: "orange" | "blue" | "red"): Promise<number> {
  return page.evaluate(async (which) => {
    const canvas = document.querySelector("canvas") as HTMLCanvasElement;
    const image = new Image();
    image.src = canvas.toDataURL("image/png");
    await image.decode();
    const c = document.createElement("canvas");
    c.width = image.width;
    c.height = image.height;
    const ctx = c.getContext("2d") as CanvasRenderingContext2D;
    ctx.drawImage(image, 0, 0);
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) {
      const r = d[i], g = d[i + 1], b = d[i + 2];
      const hit =
        which === "orange" ? r > 170 && g > 50 && g < 190 && b < 90
        : which === "red" ? r > 180 && g < 80 && b < 80
        : b > 130 && r < 110 && b > r + 60;
      if (hit) n++;
    }
    return n;
  }, kind);
}

const grams = async (page: Page): Promise<number> =>
  Number((await page.getByTestId("kpi-weight").innerText()).replace(/[^\d.]/g, ""));

test("asks about units, checks, lightens, drains, edits the holes and undoes", async ({ page }) => {
  const assertQuiet = watchForErrors(page);
  await openPrep(page);

  // An inch-modelled part: the module must ask rather than guess silently.
  await page.getByTestId("prep-file-input").setInputFiles(sample("trimesh_featuretype.stl"));
  await expect(page.getByTestId("prep-unit-question")).toContainText("אינצ");
  await page.getByTestId("prep-unit-accept").click();

  await expect(page.getByTestId("prep-readiness")).toBeVisible({ timeout: 90_000 });
  await expect(page.getByTestId("prep-dims")).toContainText("127.0");
  // A 35 mm block is a thick section, and the finding offers the fix.
  await expect(page.getByTestId("prep-finding-thickSection")).toBeVisible();
  await page.getByTestId("prep-show-thickSection").click();
  await expect(page.getByTestId("prep-legend")).toContainText("עבה");
  // The legend alone proves nothing: the thick faces must actually be orange.
  await expect.poll(() => countPixels(page, "orange"), { timeout: 15_000 }).toBeGreaterThan(2000);
  await expect(page.getByTestId("prep-orientation")).toContainText("כיוון הדפסה מומלץ");
  const before = await grams(page);
  expect(before).toBeGreaterThan(50);

  // Hollowing must reduce the weight and create a sealed void.
  await page.getByTestId("prep-fix-thickSection").click();
  await page.getByTestId("prep-lighten").click();
  await expect(page.getByTestId("prep-message-ok").or(page.getByTestId("prep-message-warn"))).toContainText("נחסכו", { timeout: 120_000 });
  const hollow = await grams(page);
  expect(hollow).toBeLessThan(before * 0.9);
  await expect(page.getByTestId("kpi-trapped")).toBeVisible();
  await expect(page.getByTestId("kpi-status")).toContainText("חוסמ");
  // "There are problems" is a link to the problems themselves.
  await page.getByTestId("kpi-status").click();
  await expect(page.getByTestId("prep-finding-trappedPowder")).toBeVisible();
  await page.getByTestId("step-improve").click();

  // Where the holes will go is shown BEFORE drilling, and a hole can be
  // added by clicking the part.
  await page.getByTestId("prep-drain-preview").click();
  await expect(page.getByTestId("prep-drain-list")).toContainText("חור אוטומטי מלמטה");
  await expect(page.getByTestId("prep-drain-list")).toContainText("חור אוטומטי מלמעלה");
  await expect.poll(() => countPixels(page, "red"), { timeout: 15_000 }).toBeGreaterThan(40);
  await page.getByTestId("prep-drain-pick").click();
  await expect(page.getByTestId("prep-drain-picking")).toBeVisible();
  const viewer = await page.getByTestId("mjf-viewer").boundingBox();
  if (!viewer) throw new Error("viewer not laid out");
  await page.mouse.click(viewer.x + viewer.width / 2, viewer.y + viewer.height / 2);
  await expect(page.getByTestId("prep-drain-list")).toContainText("חור ידני 1");

  // Drain holes open the void: no trapped powder, nothing blocking.
  await page.getByTestId("prep-drain").click();
  await expect(page.getByTestId("prep-history")).toContainText("חורי ניקוז", { timeout: 120_000 });
  await expect(page.getByTestId("kpi-trapped")).toHaveCount(0);
  await expect(page.getByTestId("kpi-status")).not.toContainText("חוסמ");
  const drained = await grams(page);
  expect(drained).toBeLessThan(hollow);

  // Drilled holes stay editable: remove the clicked one and update. The
  // part is re-cut from before the drilling, so it gains that material back
  // and the history still shows ONE drain step.
  await expect(page.getByTestId("prep-drain-status")).toContainText("קדוחים בחלק");
  await expect(page.getByTestId("prep-drain")).toBeDisabled();
  await page.getByTestId("prep-drain-hole-remove").last().click();
  await expect(page.getByTestId("prep-drain")).toHaveText("עדכן את החורים בחלק");
  await page.getByTestId("prep-drain").click();
  await expect(page.getByTestId("prep-drain")).toHaveText("החורים מעודכנים", { timeout: 120_000 });
  // One hole fewer can only leave more material (the clicked hole may be
  // small enough to round away at 0.1 g).
  expect(await grams(page)).toBeGreaterThanOrEqual(drained);
  await expect(page.getByTestId("prep-history").locator("li")).toHaveCount(3);
  await expect(page.getByTestId("prep-drain-list").locator("li")).toHaveCount(2);

  // Undo returns to the hollow-but-sealed state.
  await page.getByTestId("prep-undo").click();
  await expect(page.getByTestId("kpi-trapped")).toBeVisible({ timeout: 90_000 });
  await page.getByTestId("prep-drain").click();
  await expect(page.getByTestId("kpi-trapped")).toHaveCount(0, { timeout: 120_000 });
  assertQuiet();
});

// The second half of the same journey, as its own test: together they ran
// 1.9 minutes against a 2 minute limit (every step re-checks a 165,000
// triangle hollow part), and timed out whenever the machine was busy.
test("analyses the strength of the lightened, drained part and exports it", async ({ page }) => {
  // The solve at the default accuracy is most of this test (about 50 s of 80).
  test.setTimeout(180_000);
  const assertQuiet = watchForErrors(page);
  await openPrep(page);
  await page.getByTestId("prep-file-input").setInputFiles(sample("trimesh_featuretype.stl"));
  await page.getByTestId("prep-unit-accept").click();
  await expect(page.getByTestId("prep-readiness")).toBeVisible({ timeout: 90_000 });
  await page.getByTestId("step-improve").click();
  await page.getByTestId("prep-lighten").click();
  await expect(page.getByTestId("kpi-trapped")).toBeVisible({ timeout: 120_000 });
  // One click plans and drills.
  await page.getByTestId("prep-drain").click();
  await expect(page.getByTestId("prep-history")).toContainText("חורי ניקוז", { timeout: 120_000 });
  await expect(page.getByTestId("kpi-trapped")).toHaveCount(0);

  // Strength: a bending load gives a verdict and a finite safety factor.
  await page.getByTestId("step-strength").click();
  await page.getByTestId("prep-analyze").click();
  await expect(page.getByTestId("prep-strength-verdict")).toBeVisible({ timeout: 180_000 });
  const factor = Number(await page.getByTestId("prep-safety-factor").innerText());
  expect(factor).toBeGreaterThan(0);
  await expect(page.getByTestId("prep-legend")).toContainText("עמוס");
  await expect.poll(() => countPixels(page, "blue"), { timeout: 15_000 }).toBeGreaterThan(2000);

  // Export: a binary STL of the lightened part.
  await page.getByTestId("step-export").click();
  await expect(page.getByTestId("prep-before-after")).toContainText("%");
  const download = page.waitForEvent("download");
  await page.getByTestId("prep-download").click();
  const file = await download;
  expect(file.suggestedFilename()).toBe("trimesh_featuretype-mjf.stl");
  const bytes = readFileSync(await file.path());
  const triangles = bytes.readUInt32LE(80);
  expect(bytes.length).toBe(84 + triangles * 50);
  expect(triangles).toBeGreaterThan(3476);
  assertQuiet();
});

test("reports a broken mesh and repairs it in the wizard without rebuilding the surface", async ({ page }) => {
  const assertQuiet = watchForErrors(page);
  await openPrep(page);
  await page.getByTestId("prep-file-input").setInputFiles(sample("trimesh_multibody.stl"));
  // 1 mm across: the module asks about units before anything else.
  await page.getByTestId("prep-unit-accept").click();
  await expect(page.getByTestId("prep-readiness")).toContainText("לא מוכן", { timeout: 90_000 });
  await page.getByTestId("prep-repair-open").first().click();
  // Stage 1 says what is wrong, in numbers.
  await expect(page.getByTestId("prep-repair-diagnosis")).toContainText("פאות בכיוון הפוך", { timeout: 60_000 });
  await page.getByTestId("prep-repair-run-basic").click();
  // The standard repair re-orients 38 triangles; that is enough here.
  await expect(page.getByTestId("prep-repair-sound")).toBeVisible({ timeout: 120_000 });
  await expect(page.getByTestId("prep-repair-basic-result")).toContainText("גופים");
  await expect(page.getByTestId("prep-repair-state-3")).toHaveText("דולג");
  await expect(page.getByTestId("prep-repair-state-4")).toHaveText("דולג");
  await page.getByTestId("prep-repair-done").click();
  await expect(page.getByTestId("prep-readiness")).not.toContainText("לא מוכן");
  await expect(page.getByTestId("prep-repair-open")).toHaveCount(0);
  assertQuiet();
});

test("loads a bundled sample, switches material and reaches the nesting module", async ({ page }) => {
  const assertQuiet = watchForErrors(page);
  await openPrep(page);
  await page.getByTestId("prep-sample-nasa_fablab_artifact.stl").click();
  await expect(page.getByTestId("prep-readiness")).toBeVisible({ timeout: 120_000 });
  const pa12 = await grams(page);
  await page.getByTestId("material-select").selectOption("tpu01");
  await expect.poll(async () => grams(page), { timeout: 120_000 }).toBeGreaterThan(pa12 * 1.05);
  await page.getByRole("link", { name: "קינון עוגות" }).click();
  await expect(page.getByTestId("nest-file-input")).toBeAttached();
  assertQuiet();
});

test("rejects a file that is not an STL", async ({ page }) => {
  const assertQuiet = watchForErrors(page);
  await openPrep(page);
  await page.getByTestId("prep-file-input").setInputFiles({ name: "x.stl", mimeType: "model/stl", buffer: Buffer.from("not a mesh, sorry") });
  await expect(page.getByTestId("prep-message-error")).toBeVisible();
  assertQuiet();
});

test("a hollowed tyre keeps one drainable void (thin treads must not pierce the shell)", async ({ page }) => {
  const assertQuiet = watchForErrors(page);
  await openPrep(page);
  await page.getByTestId("prep-file-input").setInputFiles(sample("nasa_mars2020_wheel.stl"));
  await page.getByTestId("prep-unit-accept").click();
  await expect(page.getByTestId("prep-readiness")).toBeVisible({ timeout: 90_000 });
  await page.getByTestId("step-improve").click();
  await page.getByTestId("prep-lighten").click();
  // The message must describe what the re-check found, and the drain tool
  // must be usable: this is the case that used to leave it disabled.
  await expect(page.getByTestId("prep-message-ok").or(page.getByTestId("prep-message-warn"))).toContainText("חורי ניקוז", { timeout: 180_000 });
  await expect(page.getByTestId("kpi-trapped")).toBeVisible();
  await expect(page.getByTestId("prep-drain")).toBeEnabled();
  await page.getByTestId("prep-drain").click();
  await expect(page.getByTestId("prep-history")).toContainText("חורי ניקוז", { timeout: 180_000 });
  await expect(page.getByTestId("kpi-trapped")).toHaveCount(0);
  assertQuiet();
});

test("rotate the part, see what a load case holds and loads, and send the part on to nesting", async ({ page }) => {
  const assertQuiet = watchForErrors(page);
  await openPrep(page);
  await page.getByTestId("prep-file-input").setInputFiles(sample("trimesh_idler_riser.stl"));
  // Each unit choice says what size it would make the part.
  await expect(page.getByTestId("prep-unit-accept")).toContainText("75");
  await page.getByTestId("prep-unit-accept").click();
  await expect(page.getByTestId("prep-readiness")).toBeVisible({ timeout: 90_000 });
  const before = await page.getByTestId("prep-dims").innerText();

  // The orientation advice has a handle: the part can be turned here.
  const choice = page.getByTestId("prep-rotate-choice");
  // Standing the part on its side changes which dimension is the height.
  const sideways = await choice.locator("option").filter({ hasText: "X למעלה" }).first().getAttribute("value");
  await choice.selectOption(sideways as string);
  await expect.poll(async () => page.getByTestId("prep-dims").innerText(), { timeout: 90_000 }).not.toBe(before);

  // Self-weight asks which way gravity pulls, and the regions a scenario
  // would hold and load can be seen before anything is solved.
  await page.getByTestId("step-strength").click();
  await page.getByTestId("prep-scenario").selectOption("gravity");
  await expect(page.getByTestId("prep-gravity-side")).toHaveValue("z-");
  await page.getByTestId("prep-show-regions").click();
  await expect(page.getByTestId("prep-regions")).toContainText("שטח מקובע", { timeout: 60_000 });
  await expect(page.getByTestId("prep-legend")).toContainText("מקובע");
  await expect.poll(() => countPixels(page, "blue"), { timeout: 15_000 }).toBeGreaterThan(200);

  // A result is for the inputs on screen: change one and it is gone.
  await page.getByTestId("prep-quality").selectOption("25000");
  await page.getByTestId("prep-analyze").click();
  await expect(page.getByTestId("prep-strength-verdict")).toBeVisible({ timeout: 180_000 });
  await page.getByTestId("prep-magnitude").fill("3");
  await expect(page.getByTestId("prep-strength-verdict")).toHaveCount(0);

  // A part loaded here goes on to the nesting list with a quantity.
  await page.getByTestId("step-export").click();
  await page.getByTestId("prep-nest-qty").fill("3");
  await page.getByTestId("prep-add-to-nest").click();
  await page.waitForURL(/mjf-nest/);
  const row = page.getByTestId("nest-row").filter({ hasText: "idler_riser" });
  await expect(row).toHaveCount(1);
  await expect(row.getByTestId("nest-row-qty")).toHaveValue("3");
  await page.getByTestId("nest-clear").click();
  await page.getByTestId("nest-clear-confirm").click();
  assertQuiet();
});

test("a reload brings back the part and the work done on it", async ({ page }) => {
  const assertQuiet = watchForErrors(page);
  await openPrep(page);
  await page.getByTestId("prep-file-input").setInputFiles(sample("trimesh_featuretype.stl"));
  await page.getByTestId("prep-unit-accept").click();
  await expect(page.getByTestId("prep-readiness")).toBeVisible({ timeout: 90_000 });
  const before = await grams(page);

  await page.getByTestId("prep-fix-thickSection").click();
  await page.getByTestId("prep-lighten").click();
  await expect(page.getByTestId("prep-message-ok").or(page.getByTestId("prep-message-warn"))).toContainText("נחסכו", { timeout: 120_000 });
  const hollow = await grams(page);
  expect(hollow).toBeLessThan(before * 0.9);

  await page.waitForTimeout(1500);
  await page.reload({ waitUntil: "domcontentloaded" });
  // The hollowed part, in millimetres, without being asked about units again.
  await expect(page.getByTestId("prep-message-info")).toContainText("שוחזרה העבודה", { timeout: 90_000 });
  // It reopens on the step it was left on; the hollowed weight is back.
  await expect(page.getByTestId("prep-lighten")).toBeVisible();
  expect(await grams(page)).toBeCloseTo(hollow, 0);
  await page.getByTestId("step-check").click();
  await expect(page.getByTestId("prep-dims")).toContainText("127.0");
  assertQuiet();
});

test("every finding proposes a fix, and thin walls are thickened by the minimum needed", async ({ page }) => {
  const assertQuiet = watchForErrors(page);
  await openPrep(page);
  await page.getByTestId("prep-file-input").setInputFiles(sample("trimesh_featuretype.stl"));
  await page.getByTestId("prep-unit-accept").click();
  await expect(page.getByTestId("prep-readiness")).toBeVisible({ timeout: 90_000 });

  // No finding is left without a proposal: a button, or a line saying what to do.
  const findings = page.getByTestId("prep-findings").locator("li");
  const count = await findings.count();
  expect(count).toBeGreaterThan(0);
  for (let i = 0; i < count; i++) {
    const item = findings.nth(i);
    const proposals =
      (await item.locator('[data-testid^="prep-fix-"]').count()) +
      (await item.locator('[data-testid^="prep-hint-"]').count()) +
      (await item.getByTestId("prep-repair-open").count());
    expect(proposals, await item.innerText()).toBeGreaterThan(0);
  }

  // The thin wall: the proposal names the minimum, and applying it removes the finding.
  await expect(page.getByTestId("prep-hint-thinWall")).toContainText("העיבוי המינימלי הנחוץ");
  const before = await grams(page);
  await page.getByTestId("prep-fix-thinWall").click();
  await expect(page.getByTestId("prep-message-ok")).toContainText("הדפנות הדקות עובו", { timeout: 120_000 });
  await expect(page.getByTestId("prep-finding-thinWall")).toHaveCount(0);
  // Only the thin regions grew: a little heavier, the same outline.
  const after = await grams(page);
  expect(after).toBeGreaterThan(before);
  expect(after).toBeLessThan(before * 1.03);
  await expect(page.getByTestId("prep-dims")).toContainText("127.0");
  assertQuiet();
});
