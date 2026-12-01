/**
 * Defects found by using the nesting screen after the feature batch: each
 * test is the way the defect was met, on a desk and on a phone.
 */

import { expect, test, type Page } from "@playwright/test";
import { watchForErrors } from "./helpers";
import { downloadedZip, openWithParts, zipText } from "./mjfNestHelpers";

async function nest(page: Page, files: string[], quantities: number[]): Promise<void> {
  await openWithParts(page, files, quantities);
  const confirm = page.getByTestId("nest-confirm-units");
  if (await confirm.count()) await confirm.click();
  await page.getByTestId("nest-to-settings").click();
  await page.getByTestId("nest-budget").fill("0");
  await page.getByTestId("nest-start").click();
  await expect(page.getByTestId("nest-to-export")).toBeVisible({ timeout: 120_000 });
}

/** Triangles of a binary STL, and edges that do not have exactly two faces. */
function stlShape(bytes: Buffer): { triangles: number; badEdges: number } {
  const triangles = bytes.readUInt32LE(80);
  const key = (at: number): string => `${bytes.readFloatLE(at).toFixed(4)},${bytes.readFloatLE(at + 4).toFixed(4)},${bytes.readFloatLE(at + 8).toFixed(4)}`;
  const edges = new Map<string, number>();
  for (let t = 0; t < triangles; t++) {
    const base = 84 + t * 50 + 12;
    const v = [key(base), key(base + 12), key(base + 24)];
    for (let e = 0; e < 3; e++) {
      const a = v[e], b = v[(e + 1) % 3];
      const k = a < b ? `${a}|${b}` : `${b}|${a}`;
      edges.set(k, (edges.get(k) ?? 0) + 1);
    }
  }
  let badEdges = 0;
  for (const n of edges.values()) if (n !== 2) badEdges++;
  return { triangles, badEdges };
}

for (const width of [1500, 390]) {
  test(`zone fields stay inside their card at ${width} px, and one flat plate raises no local-concentration warning`, async ({ page }) => {
    if (width < 1024) await page.setViewportSize({ width, height: 844 });
    await openWithParts(page, ["trimesh_plate_holes.stl"], [1]);
    await page.getByTestId("nest-to-settings").click();
    await page.getByTestId("nest-advanced").locator("> summary").click();
    await page.getByTestId("nest-zones").locator("summary").first().click();
    await page.getByTestId("nest-zone-add").click();
    const card = (await page.getByTestId("nest-zone-0").boundingBox())!;
    const boxes = [];
    for (const id of ["nest-zone-x-0", "nest-zone-y-0", "nest-zone-z-0", "nest-zone-sx-0", "nest-zone-sy-0", "nest-zone-sz-0"]) {
      const box = (await page.getByTestId(id).boundingBox())!;
      expect(box.x, id).toBeGreaterThanOrEqual(card.x);
      expect(box.x + box.width, id).toBeLessThanOrEqual(card.x + card.width);
      expect(box.width, id).toBeGreaterThanOrEqual(48);
      boxes.push(box);
    }
    // The three fields of a row do not overlap one another.
    const row = boxes.slice(0, 3).sort((a, b) => a.x - b.x);
    expect(row[0].x + row[0].width).toBeLessThanOrEqual(row[1].x);
    expect(row[1].x + row[1].width).toBeLessThanOrEqual(row[2].x);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    await page.getByTestId("nest-zone-remove-0").click();
    await page.getByTestId("nest-zone-remove-confirm-0").click();

    await page.getByTestId("nest-budget").fill("0");
    await page.getByTestId("nest-start").click();
    await expect(page.getByTestId("nest-to-export")).toBeVisible({ timeout: 120_000 });
    // A plate 203 × 305 mm fills any 50 mm window by itself; that is not a dense build.
    await expect(page.getByTestId("nest-plan").or(page.getByTestId("nest-density-card")).first()).toBeVisible();
    await expect(page.locator("body")).not.toContainText("מהחלון מותך");
  });
}

test("manual editing: the shortcuts keep working after a button was pressed, and the label sits on the part", async ({ page }) => {
  const assertQuiet = watchForErrors(page);
  await nest(page, ["trimesh_idler_riser.stl"], [3]);
  await page.getByTestId("nest-edit-start").click();
  await expect(page.getByTestId("nest-edit-panel")).toBeVisible({ timeout: 60_000 });
  const items = page.getByTestId("nest-edit-list").locator("button");
  await items.nth(2).click();

  // The label is centred on its anchor, not hung beside it (right-to-left page).
  const handle = page.getByTestId("nest-edit-handle");
  await expect(handle).toBeVisible();
  const off = await handle.evaluate((el) => {
    const label = el.getBoundingClientRect();
    const anchor = (el.parentElement?.parentElement as HTMLElement).getBoundingClientRect();
    return Math.abs((label.left + label.right) / 2 - anchor.left);
  });
  expect(off).toBeLessThan(3);

  // A rotation by its button disables that button while it works; the keys still answer after.
  await page.getByTestId("nest-edit-z").fill("150");
  await page.getByTestId("nest-edit-z").press("Enter");
  await expect(page.getByTestId("nest-edit-live")).toContainText("נשמר בטיוטה", { timeout: 30_000 });
  await page.getByTestId("nest-edit-rot-z").click();
  await expect(page.getByTestId("nest-edit-rot-z")).toBeEnabled({ timeout: 30_000 });
  await page.keyboard.press("l");
  await expect(page.getByTestId("nest-edit-lock")).toBeChecked();
  await page.keyboard.press("l");
  await expect(page.getByTestId("nest-edit-lock")).not.toBeChecked();

  // "Yes, remove" disappears with the part; Ctrl+Z still brings the part back.
  await page.keyboard.press("Delete");
  await page.getByTestId("nest-edit-remove-confirm").click();
  await expect(items).toHaveCount(2);
  await page.keyboard.press("Control+z");
  await expect(items).toHaveCount(3);
  await page.keyboard.press("Control+y");
  await expect(items).toHaveCount(2);
  await page.getByTestId("nest-edit-save").click();
  await expect(page.getByTestId("nest-message-info")).toContainText("וחלק אחד חזר לתור", { timeout: 60_000 });
  assertQuiet();
});

test("a label field made in part preparation gets a different identifier on every copy at export, and the sheet says so", async ({ page }) => {
  const assertQuiet = watchForErrors(page);
  await openWithParts(page, ["trimesh_featuretype.stl", "trimesh_idler_riser.stl"], [3, 2]);
  await page.getByTestId("nest-confirm-units").click();
  await page.getByTestId("nest-row-more").first().click();
  await page.getByTestId("nest-row-open-prep").first().click();
  await page.waitForURL(/mjf-prep/);
  await page.getByTestId("step-improve").click({ timeout: 120_000 });
  await page.getByTestId("prep-label").locator("summary").click();
  await page.getByTestId("prep-label-kind").selectOption("field");
  await page.getByTestId("prep-label-suggest").click();
  await expect(page.getByTestId("prep-label-face-0")).toBeVisible({ timeout: 60_000 });
  await page.getByTestId("prep-label-preview").click();
  await page.getByTestId("prep-label-apply").click();
  await expect(page.getByTestId("prep-label-field")).toBeVisible({ timeout: 60_000 });
  await page.getByTestId("prep-save-to-nest-header").click();
  await page.waitForURL(/mjf-nest/);
  await expect(page.getByTestId("nest-message-info")).toContainText("עודכן ברשימה", { timeout: 30_000 });
  await expect(page.getByTestId("nest-row").first().getByTestId("nest-row-check")).not.toContainText("בבדיקה", { timeout: 90_000 });

  await page.getByTestId("nest-to-settings").click();
  await page.getByTestId("nest-budget").fill("0");
  await page.getByTestId("nest-start").click();
  await expect(page.getByTestId("nest-to-export")).toBeVisible({ timeout: 120_000 });
  await page.getByTestId("nest-to-export").click();
  await page.getByTestId("nest-labels").locator("summary").first().click();
  await page.getByTestId("nest-labels-enable").check();
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("nest-export-all").click()]);
  const files = await downloadedZip(download);
  // Three copies carry a field; each is counted once, whatever the number of carriers.
  await expect(page.getByTestId("nest-message-info")).toContainText("הוטבע על 3 עותקים");

  const stl = (n: number, name: string): Buffer => {
    const key = [...files.keys()].find((k) => k.includes(`_${name}_${n}.stl`));
    if (!key) throw new Error(`no copy ${n} of ${name} in ${[...files.keys()].join(", ")}`);
    return files.get(key) as Buffer;
  };
  const copies = [1, 2, 3].map((n) => stl(n, "trimesh_featuretype"));
  const shapes = copies.map(stlShape);
  for (const s of shapes) expect(s.badEdges).toBe(0);
  // Different text, different mesh.
  expect(copies[0].equals(copies[1])).toBe(false);
  expect(copies[1].equals(copies[2])).toBe(false);
  // Labelled copies carry more triangles than the part had; unlabelled copies are identical in shape.
  const plain = [1, 2].map((n) => stlShape(stl(n, "trimesh_idler_riser")));
  expect(plain[0].triangles).toBe(plain[1].triangles);
  expect(plain[0].badEdges).toBe(0);

  const report = zipText(files, "report.html");
  expect(report).toContain("המזהה מוטבע על העותקים שהוכן בהם אזור תווית");
  expect(report).not.toContain("המזהים אינם מוטבעים");
  // The build's identifier reads left to right inside the Hebrew heading.
  expect(report).toMatch(/<h1>[^<]*<bdi dir="ltr">\d{6}-PA12-01<\/bdi><\/h1>/);
  assertQuiet();
});

test("a Hebrew file name reads in order, and changing a setting after a result says the result was dropped", async ({ page }) => {
  const assertQuiet = watchForErrors(page);
  const { readFileSync } = await import("node:fs");
  const { sample } = await import("./mjfNestHelpers");
  await openWithParts(page, [], []);
  const name = "תושבת מיסב (לקוח אלביט).stl";
  await page.getByTestId("nest-file-input").setInputFiles([{ name, mimeType: "model/stl", buffer: readFileSync(sample("trimesh_idler_riser.stl")) }]);
  const shown = page.getByTestId("nest-row-name");
  await expect(shown).toHaveCount(1);
  // One run of text, read right to left: split in two inside a left-to-right
  // line, the words changed places.
  await expect(shown).toHaveText(name);
  await expect(shown).toHaveAttribute("dir", "rtl");
  expect(await shown.locator("span").count()).toBe(0);
  await expect(page.getByTestId("nest-message-warn")).toContainText("חלק אחד נראה קטן מאוד");
  await page.getByTestId("nest-confirm-units").click();
  await expect(page.getByTestId("nest-row-check")).not.toContainText("בבדיקה", { timeout: 90_000 });

  await page.getByTestId("nest-to-settings").click();
  await page.getByTestId("nest-budget").fill("0");
  await page.getByTestId("nest-start").click();
  await expect(page.getByTestId("nest-to-export")).toBeVisible({ timeout: 120_000 });
  await page.getByTestId("step-settings").click();
  await expect(page.getByTestId("nest-message-warn")).toHaveCount(0);
  await page.getByTestId("nest-spacing").fill("8");
  await page.getByTestId("nest-spacing").blur();
  await expect(page.getByTestId("step-result")).toBeDisabled();
  await expect(page.getByTestId("nest-message-warn")).toContainText("ההגדרות השתנו, ולכן תוצאת הקינון הקודמת בוטלה");
  assertQuiet();
});
