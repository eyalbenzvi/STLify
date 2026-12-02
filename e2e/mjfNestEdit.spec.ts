/**
 * Manual editing of a finished build (F-09): move with keys, fields and the
 * pointer, turn, lock, remove, re-nest the rest, save — and the reduced set
 * on a phone.
 */

import { expect, test, type Page } from "@playwright/test";
import { watchForErrors } from "./helpers";
import { downloadedZip, openWithParts, shot, zipText } from "./mjfNestHelpers";

async function nestRisers(page: Page, quantity: number): Promise<void> {
  await openWithParts(page, ["trimesh_idler_riser.stl"], [quantity]);
  await page.getByTestId("nest-to-settings").click();
  await page.getByTestId("nest-budget").fill("0");
  // These journeys are about moving parts around, and are written for parts
  // lying level on the floor; the quality lean has its own test below.
  await page.getByTestId("nest-advanced").locator("> summary").click();
  await page.getByTestId("nest-auto-orientation").selectOption("density");
  await page.getByTestId("nest-start").click();
  await expect(page.getByTestId("nest-summary")).toContainText(`שובצו ${quantity} מתוך ${quantity}`, { timeout: 120_000 });
}

const fieldValue = async (page: Page, axis: "x" | "y" | "z"): Promise<number> => Number(await page.getByTestId(`nest-edit-${axis}`).inputValue());

test("a part is moved by keys, by number and by dragging; an illegal place is refused; the build is saved as edited", async ({ page }) => {
  const assertQuiet = watchForErrors(page);
  await nestRisers(page, 4);
  // Export first, so that the edit can be seen to clear the "exported" mark.
  await page.getByTestId("nest-to-export").click();
  const [first] = await Promise.all([page.waitForEvent("download"), page.getByTestId("nest-export-all").click()]);
  const before = zipText(await downloadedZip(first), "placements.csv");
  await expect(page.getByTestId("nest-exported")).toBeVisible();
  await page.getByTestId("step-result").click();

  await page.getByTestId("nest-edit-start").click();
  await expect(page.getByTestId("nest-edit-panel")).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("nest-edit-panel")).toContainText("עריכת עוגה 1 · טיוטה");
  // The stepper is locked while a draft is open.
  await expect(page.getByTestId("step-export")).toBeDisabled();
  await expect(page.getByTestId("nest-edit-legend")).toContainText("ירוק ✓: מיקום תקין");
  await expect(page.getByTestId("nest-edit-save")).toBeDisabled();

  const items = page.getByTestId("nest-edit-list").locator("button");
  await expect(items).toHaveCount(4);
  await items.nth(3).click();
  await expect(page.getByTestId("nest-edit-handle")).toBeVisible();
  const x0 = await fieldValue(page, "x");
  const y0 = await fieldValue(page, "y");

  // Keyboard: up in Z by ten lattice steps (20 mm), then confirm.
  await page.getByTestId("nest-edit-panel").focus();
  await page.keyboard.press("Shift+PageUp");
  await expect(page.getByTestId("nest-edit-handle")).toHaveAttribute("data-state", "ok");
  await expect(page.getByTestId("nest-edit-live")).toContainText("המרווח תקין");
  expect(await fieldValue(page, "z")).toBe(25);
  // Esc drops the move, Enter keeps it.
  await page.keyboard.press("Escape");
  expect(await fieldValue(page, "z")).toBe(5);
  await page.keyboard.press("Shift+PageUp");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("nest-edit-pending")).toHaveCount(0, { timeout: 30_000 });
  expect(await fieldValue(page, "z")).toBe(25);
  await expect(page.getByTestId("nest-edit-save")).toBeEnabled();

  // A number typed into a field snaps to the lattice (2 mm steps from the 5 mm margin).
  await page.getByTestId("nest-edit-z").fill("44.2");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("nest-edit-z")).toHaveValue("45", { timeout: 30_000 });

  // Onto another part: refused with the reason, and the part goes back.
  await items.nth(0).click();
  const ax = await fieldValue(page, "x");
  const ay = await fieldValue(page, "y");
  await items.nth(3).click();
  await page.getByTestId("nest-edit-z").fill("5");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("nest-edit-z")).toHaveValue("5", { timeout: 30_000 });
  await page.getByTestId("nest-edit-x").fill(String(ax + 2));
  await page.keyboard.press("Enter");
  if (ay !== y0) {
    await page.getByTestId("nest-edit-y").fill(String(ay));
    await page.keyboard.press("Enter");
  }
  await expect(page.getByTestId("nest-edit-note")).toContainText("החלק חזר למקומו", { timeout: 30_000 });
  await expect(page.getByTestId("nest-edit-note")).toContainText("המרחק המינימלי 5 מ״מ");
  expect(await fieldValue(page, "x")).toBe(x0);

  // Out of the chamber: refused as well.
  await page.getByTestId("nest-edit-x").fill("900");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("nest-edit-note")).toContainText("יוצא מהתא");
  expect(await fieldValue(page, "x")).toBe(x0);

  // Dragging with the pointer: grab the part by its marker and pull it away.
  const handle = await page.getByTestId("nest-edit-handle").boundingBox();
  if (!handle) throw new Error("no handle");
  const gx = handle.x + handle.width / 2, gy = handle.y + handle.height / 2 + 14;
  await page.mouse.move(gx, gy);
  await page.mouse.down();
  // The press selects whatever is under the pointer — the nearest part on
  // that line of sight, which need not be the one chosen in the list.
  const xs = await fieldValue(page, "x");
  const ys = await fieldValue(page, "y");
  // Pull it around until the live check turns green: which way is "free"
  // depends on where the search happened to put the neighbours.
  let free = false;
  for (const [dx, dy] of [[70, 0], [-70, 0], [0, -60], [0, 60], [110, -50], [-110, 50], [140, 40], [-140, -40]]) {
    await page.mouse.move(gx + dx, gy + dy, { steps: 5 });
    await expect(page.getByTestId("nest-edit-handle")).not.toHaveAttribute("data-state", "idle");
    if ((await page.getByTestId("nest-edit-handle").getAttribute("data-state")) === "ok") {
      free = true;
      break;
    }
    await shot(page, "edit-drag-desktop");
  }
  expect(free).toBe(true);
  await page.mouse.up();
  await expect(page.getByTestId("nest-edit-pending")).toHaveCount(0, { timeout: 30_000 });
  const x1 = await fieldValue(page, "x");
  const y1 = await fieldValue(page, "y");
  expect(x1 !== xs || y1 !== ys).toBe(true);
  // Still on the lattice.
  expect((x1 - 5) % 2).toBe(0);
  expect((y1 - 5) % 2).toBe(0);

  // Undo and redo inside the draft.
  await page.getByTestId("nest-edit-undo").click();
  expect(await fieldValue(page, "x")).toBe(xs);
  expect(await fieldValue(page, "y")).toBe(ys);
  await page.getByTestId("nest-edit-redo").click();
  expect(await fieldValue(page, "x")).toBe(x1);

  // A quarter turn about X stands the part up: its height changes.
  await page.getByTestId("nest-edit-rot-x").click();
  await expect(page.getByTestId("job-progress")).toHaveCount(0, { timeout: 30_000 });
  await expect(page.getByTestId("nest-edit-note")).toHaveCount(0);

  // Locked: it cannot be moved, and says so.
  await page.getByTestId("nest-edit-lock").check();
  await expect(page.getByTestId("nest-edit-x")).toBeDisabled();
  await page.getByTestId("nest-edit-panel").focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByTestId("nest-edit-note")).toContainText("החלק נעול");
  await shot(page, "edit-panel-desktop");

  // Save: the build is marked as edited and is no longer "exported".
  await page.getByTestId("nest-edit-save").click();
  await expect(page.getByTestId("nest-edit-panel")).toHaveCount(0, { timeout: 60_000 });
  await expect(page.getByTestId("nest-edited-flag")).toBeVisible();
  await expect(page.getByTestId("nest-edit-start")).toBeFocused();
  await expect(page.getByTestId("kpi-violations")).toHaveText("0");
  await page.getByTestId("nest-to-export").click();
  await expect(page.getByTestId("nest-exported")).toHaveCount(0);
  const [second] = await Promise.all([page.waitForEvent("download"), page.getByTestId("nest-export-all").click()]);
  const files = await downloadedZip(second);
  expect(zipText(files, "placements.csv")).not.toBe(before);
  expect(zipText(files, "report.html")).toContain("נערכה ידנית");
  assertQuiet();
});

test("re-nesting the rest keeps a locked part in place; removing returns a part to the queue; leaving drops the draft", async ({ page }) => {
  const assertQuiet = watchForErrors(page);
  await nestRisers(page, 5);
  await page.getByTestId("nest-edit-start").click();
  const items = page.getByTestId("nest-edit-list").locator("button");
  await expect(items).toHaveCount(5, { timeout: 60_000 });

  // Move one part to the far side by number, lock it, re-nest the others.
  await items.nth(0).click();
  // Y first: the search laid the parts in a row along X.
  await page.getByTestId("nest-edit-y").fill("151");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("nest-edit-y")).toHaveValue("151", { timeout: 30_000 });
  await page.getByTestId("nest-edit-x").fill("251");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("nest-edit-x")).toHaveValue("251", { timeout: 30_000 });
  await page.getByTestId("nest-edit-lock").check();
  await page.getByTestId("nest-edit-renest").click();
  await expect(page.getByTestId("nest-edit-note")).toContainText("4 חלקים שובצו מחדש סביב חלק נעול אחד", { timeout: 60_000 });
  await expect(page.getByTestId("nest-edit-list")).toContainText("נעול");
  await page.getByTestId("nest-edit-list").locator("button", { hasText: "נעול" }).click();
  await expect(page.getByTestId("nest-edit-x")).toHaveValue("251");
  await expect(page.getByTestId("nest-edit-y")).toHaveValue("151");

  // Remove another part, with the confirmation in the row.
  await page.getByTestId("nest-edit-list").locator("button").filter({ hasNotText: "נעול" }).first().click();
  await page.getByTestId("nest-edit-remove").click();
  await page.getByTestId("nest-edit-remove-confirm").click();
  await expect(items).toHaveCount(4);
  await page.getByTestId("nest-edit-unlock-all").click();
  await expect(page.getByTestId("nest-edit-list")).not.toContainText("נעול");

  await page.getByTestId("nest-edit-save").click();
  await expect(page.getByTestId("nest-edit-panel")).toHaveCount(0, { timeout: 60_000 });
  await expect(page.getByTestId("kpi-parts")).toHaveText("4");
  await expect(page.getByTestId("nest-unplaced")).toContainText("×1");
  await expect(page.getByTestId("nest-summary")).toContainText("שובצו 4 מתוך 5");

  // A draft that is left is dropped, after a question.
  await page.getByTestId("nest-edit-start").click();
  await expect(items).toHaveCount(4, { timeout: 60_000 });
  await items.nth(0).click();
  await page.getByTestId("nest-edit-lock").check();
  await page.getByTestId("nest-edit-cancel").click();
  await page.getByTestId("nest-edit-cancel-confirm").click();
  await expect(page.getByTestId("nest-edit-panel")).toHaveCount(0);
  await expect(page.getByTestId("kpi-parts")).toHaveText("4");
  assertQuiet();
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("locking and removing work from the list; moving and turning are named as desktop-only", async ({ page }) => {
    const assertQuiet = watchForErrors(page);
    await openWithParts(page, ["trimesh_idler_riser.stl", "trimesh_plate_holes.stl"], [3, 2]);
    await page.getByTestId("nest-to-settings").click();
    await page.getByTestId("nest-budget").fill("0");
    await page.getByTestId("nest-start").click();
    await expect(page.getByTestId("nest-summary")).toContainText("שובצו 5 מתוך 5", { timeout: 120_000 });

    // No editor on a phone: the controls are not in the page at all.
    await expect(page.getByTestId("nest-edit-start")).toHaveCount(0);
    await expect(page.getByTestId("nest-edit-panel")).toHaveCount(0);
    await expect(page.getByTestId("nest-edit-desktop-only")).toHaveText("זמין במחשב: הזזה וסיבוב של חלקים בעוגה.");

    const actions = page.locator('[data-testid^="nest-contents-actions-"]');
    await expect(actions).toHaveCount(2);
    await actions.first().click();
    await expect(page.getByTestId("nest-part-sheet")).toBeVisible();
    await shot(page, "edit-sheet-phone");
    await page.getByTestId("nest-part-sheet-lock").check();
    await page.getByTestId("nest-part-sheet-close").click();
    await expect(page.locator('[data-testid^="nest-contents-locked-"]')).toHaveCount(1);
    await page.getByTestId("nest-renest-unlocked").click();
    await expect(page.getByTestId("nest-message-info")).toContainText("שובצו מחדש סביב", { timeout: 60_000 });
    await expect(page.getByTestId("kpi-parts")).toHaveText("5");
    await expect(page.locator('[data-testid^="nest-contents-locked-"]')).toHaveCount(1);

    await actions.last().click();
    await page.getByTestId("nest-part-sheet-remove").click();
    await page.getByTestId("nest-part-sheet-remove-confirm").click();
    await expect(page.getByTestId("nest-message-info")).toContainText("הוסרו מהעוגה וחזרו לתור", { timeout: 60_000 });
    await expect(actions).toHaveCount(1);
    const width = await page.evaluate(() => ({ doc: document.documentElement.scrollWidth, w: window.innerWidth }));
    expect(width.doc).toBeLessThanOrEqual(width.w);
    assertQuiet();
  });
});

test("a flat part with no instruction is leaned for print quality, the result says so, and the lean can be changed or switched off", async ({ page }) => {
  const assertQuiet = watchForErrors(page);
  await openWithParts(page, ["trimesh_idler_riser.stl"], [4]);
  await page.getByTestId("nest-to-settings").click();
  await page.getByTestId("nest-budget").fill("0");
  await page.getByTestId("nest-advanced").locator("> summary").click();
  // Quality is the default, with a 15° lean.
  await expect(page.getByTestId("nest-auto-orientation")).toHaveValue("quality");
  await expect(page.getByTestId("nest-tilt-deg")).toHaveValue("15");
  await page.getByTestId("nest-start").click();
  await expect(page.getByTestId("nest-summary")).toContainText("שובצו 4 מתוך 4", { timeout: 120_000 });
  await expect(page.getByTestId("nest-tilt-summary")).toContainText("4 חלקים שטוחים הוטו");
  // A leaning 16 mm part stands taller than 16 mm.
  const leaning = Number((await page.getByTestId("kpi-height").innerText()).replace(/[^0-9.]/g, ""));
  expect(leaning).toBeGreaterThan(25);

  // Density only: the parts lie level again and nothing is reported as leaned.
  await page.getByTestId("step-settings").click();
  await page.getByTestId("nest-advanced").locator("> summary").click().catch(() => undefined);
  await expect(page.getByTestId("nest-auto-orientation")).toBeVisible();
  await page.getByTestId("nest-auto-orientation").selectOption("density");
  await expect(page.getByTestId("nest-tilt-deg")).toHaveCount(0);
  await page.getByTestId("nest-start").click();
  await expect(page.getByTestId("nest-summary")).toContainText("שובצו 4 מתוך 4", { timeout: 120_000 });
  await expect(page.getByTestId("nest-tilt-summary")).toHaveCount(0);
  const level = Number((await page.getByTestId("kpi-height").innerText()).replace(/[^0-9.]/g, ""));
  expect(level).toBeLessThan(leaning);
  assertQuiet();
});

