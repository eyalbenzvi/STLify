/** Honeycomb lattice (F-13), textures (F-14), and the phone journey through the new controls. */

import { expect, test } from "@playwright/test";
import { watchForErrors } from "./helpers";
import { boxesStl, kpiNumber, loadSample, openPrep, shot } from "./mjfPrepHelpers";

test("texture: dots raised on a picked face, as a proposal and then applied", async ({ page }) => {
  const assertQuiet = watchForErrors(page);
  await openPrep(page);
  await page.getByTestId("prep-file-input").setInputFiles({ name: "block.stl", mimeType: "model/stl", buffer: boxesStl([[0, 0, 0, 40, 25, 10]]) });
  await expect(page.getByTestId("prep-readiness")).toBeVisible({ timeout: 120_000 });
  const before = await kpiNumber(page, "kpi-volume");
  await page.getByTestId("step-improve").click();
  await page.getByTestId("prep-texture").locator("summary").click();
  await page.getByTestId("prep-texture-pick").click();
  await expect(page.getByTestId("prep-texture-face")).toContainText("הקישו על פאה");
  const viewer = await page.getByTestId("mjf-viewer").boundingBox();
  if (!viewer) throw new Error("viewer not laid out");
  await page.mouse.click(viewer.x + viewer.width / 2, viewer.y + viewer.height / 2);
  await expect(page.getByTestId("prep-texture-face")).toContainText("נבחרה פאה אחת");
  await page.getByTestId("prep-texture-pitch").fill("3");
  await page.getByTestId("prep-texture-pitch").blur();
  await page.getByTestId("prep-texture-preview").click();
  await expect(page.getByTestId("prep-texture-proposal")).toContainText("מספר איברים", { timeout: 60_000 });
  await page.screenshot({ path: shot("texture-proposal") });
  expect(await kpiNumber(page, "kpi-volume")).toBe(before);
  await page.getByTestId("prep-texture-apply").click();
  await expect(page.getByTestId("prep-message-ok")).toContainText("נוספה טקסטורת נקודות בולטת", { timeout: 120_000 });
  await expect(page.getByTestId("prep-history")).toContainText("טקסטורה: נקודות");
  await expect(page.getByTestId("kpi-status")).not.toContainText("חוסמ");
  assertQuiet();
});

test("honeycomb lattice on a real part: built with drain passages, or refused with the reason", async ({ page }) => {
  test.setTimeout(300_000);
  const assertQuiet = watchForErrors(page);
  await openPrep(page);
  await loadSample(page, "trimesh_featuretype.stl");
  const before = await kpiNumber(page, "kpi-weight");
  await page.getByTestId("step-improve").click();
  await page.getByTestId("prep-mode-lattice").click();
  // Honeycomb is the default lattice, with walls of at least 1 mm.
  await expect(page.getByTestId("prep-lattice-type")).toHaveValue("honeycomb");
  await expect(page.getByTestId("prep-lattice-holes")).toContainText("חורי מעבר של 3 מ״מ");
  await page.getByTestId("prep-lattice-wall").fill("0.6");
  await page.getByTestId("prep-lattice-wall").blur();
  await expect(page.getByTestId("prep-lattice-wall")).toHaveValue("1");
  await page.getByTestId("prep-lighten").click();
  const done = page.getByTestId("prep-message-ok").or(page.getByTestId("prep-message-warn")).or(page.getByTestId("prep-message-error"));
  await expect(done).toBeVisible({ timeout: 240_000 });
  if (await page.getByTestId("prep-message-error").isVisible()) {
    await expect(page.getByTestId("prep-message-error")).toContainText("השריג");
    expect(await kpiNumber(page, "kpi-weight")).toBe(before);
  } else {
    await expect(done).toContainText("נחסכו");
    expect(await kpiNumber(page, "kpi-weight")).toBeLessThan(before * 0.9);
    // Look inside: the section shows the cells.
    await page.getByTestId("prep-section-toggle").click();
    await page.getByTestId("prep-section-pos-input").fill("12");
    // Walls and passages take up part of the section, but far from all of it.
    const area = Number(((await page.getByTestId("prep-section-area").innerText()).match(/([\d.]+) mm²/) ?? [])[1]);
    expect(area).toBeGreaterThan(500);
    expect(area).toBeLessThan(127 * 63.5 * 0.75);
    await page.screenshot({ path: shot("honeycomb-section") });
  }
  assertQuiet();
});

test("phone journey: the new controls that work on a phone, and one line for each that does not", async ({ page }) => {
  test.setTimeout(300_000);
  await page.setViewportSize({ width: 390, height: 844 });
  const assertQuiet = watchForErrors(page);
  await openPrep(page);
  await loadSample(page, "trimesh_featuretype.stl");

  // Check step: grouped findings, thresholds and mass properties are all there.
  await expect(page.getByTestId("prep-findings-group-rules")).toBeVisible();
  await expect(page.getByTestId("prep-rules")).toBeAttached();
  await page.getByTestId("prep-mass").locator("summary").click();
  await expect(page.getByTestId("prep-mass-row-0")).toContainText("mm");

  // Viewer: section in full; of the measuring tools only the two-tap distance.
  await page.getByTestId("mjf-viewer").scrollIntoViewIfNeeded();
  await page.getByTestId("prep-measure-toggle").click();
  await expect(page.getByTestId("prep-measure-desktop-only")).toHaveText("זמין במחשב: מדידות בין פאות, קוטר חור, מרכז למרכז, זווית ועובי דופן.");
  for (const id of ["wall", "hole", "face-face", "point-plane", "center-center", "angle"]) await expect(page.getByTestId(`prep-measure-${id}`)).toHaveCount(0);
  const viewer = await page.getByTestId("mjf-viewer").boundingBox();
  if (!viewer) throw new Error("viewer not laid out");
  await page.mouse.click(viewer.x + viewer.width / 2 - 25, viewer.y + viewer.height * 0.6);
  await page.mouse.click(viewer.x + viewer.width / 2 + 25, viewer.y + viewer.height * 0.6);
  await expect(page.getByTestId("prep-measure-sheet")).toContainText(/מרחק: \d+\.\d\d מ״מ/);
  await page.getByTestId("prep-section-toggle").click();
  await expect(page.getByTestId("prep-section-pos")).toBeVisible();
  await page.getByTestId("prep-section-pos-input").fill("10");
  await expect(page.getByTestId("prep-section-area")).toContainText("mm²");
  await page.screenshot({ path: shot("mobile-section") });
  await page.getByTestId("prep-section-toggle").click();

  // Improve step: label from the list, cut by numbers; picking is desktop only.
  await page.getByTestId("step-improve").click();
  await page.getByTestId("prep-label").locator("summary").click();
  await expect(page.getByTestId("prep-label-pick")).toHaveCount(0);
  await expect(page.getByTestId("prep-label-pick-desktop-only")).toHaveText("זמין במחשב: בחירת פאה אחרת על המודל.");
  await page.getByTestId("prep-label-text").fill("M7");
  await page.getByTestId("prep-label-suggest").click();
  await expect(page.getByTestId("prep-label-face-sheet")).toBeVisible({ timeout: 60_000 });
  await page.getByTestId("prep-label-preview").click();
  await expect(page.getByTestId("prep-label-proposal")).toBeVisible({ timeout: 60_000 });
  await page.getByTestId("prep-label-apply").click();
  await expect(page.getByTestId("prep-message-ok")).toContainText("התווית ״M7״ נוספה", { timeout: 120_000 });

  await page.getByTestId("prep-cut").locator("summary").click();
  await expect(page.getByTestId("prep-cut-status")).toContainText("חלק א");
  await page.getByTestId("prep-cut-connector").selectOption("none");
  await page.getByTestId("prep-cut-preview").click();
  await expect(page.getByTestId("prep-cut-proposal")).toBeVisible({ timeout: 120_000 });
  await page.getByTestId("prep-cut-discard").click();

  await page.getByTestId("prep-texture").locator("summary").click();
  await expect(page.getByTestId("prep-texture-desktop-only")).toHaveText("זמין במחשב: הוספת טקסטורה לפאות.");
  await expect(page.getByTestId("prep-texture-pick")).toHaveCount(0);
  await expect(page.getByTestId("prep-texture-pattern")).toHaveCount(0);
  // Nothing scrolls sideways.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  await page.screenshot({ path: shot("mobile-improve"), fullPage: false });
  assertQuiet();
});
