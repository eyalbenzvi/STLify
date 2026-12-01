/** Labels (F-02): the face is suggested, the label is proposed, nothing is written without "apply". */

import { expect, test } from "@playwright/test";
import { watchForErrors } from "./helpers";
import { boxesStl, countPixels, kpiNumber, loadSample, openPrep, shot } from "./mjfPrepHelpers";

test("label on a real part: suggested faces, a proposal in real geometry, apply, and a per-copy field", async ({ page }) => {
  const assertQuiet = watchForErrors(page);
  await openPrep(page);
  await loadSample(page, "trimesh_featuretype.stl");
  const before = await kpiNumber(page, "kpi-volume");
  await page.getByTestId("step-improve").click();
  await page.getByTestId("prep-label").locator("summary").click();

  // Hebrew does not print legibly at this size, and the field says so.
  await page.getByTestId("prep-label-text").fill("אב");
  await expect(page.getByTestId("prep-label-text-hint")).toContainText("אינו נתמך");
  await expect(page.getByTestId("prep-label-suggest")).toBeDisabled();
  await page.getByTestId("prep-label-text").fill("A-1042");
  await page.getByTestId("prep-label-suggest").click();
  await expect(page.getByTestId("prep-label-face-0")).toContainText("מומלצת", { timeout: 60_000 });
  const offered = await page.getByTestId("prep-label-faces").getByRole("radio").count();
  expect(offered).toBeGreaterThan(1);

  // "Do not suggest this face" removes it and is remembered.
  await page.getByTestId("prep-label-face-ban-0").click();
  await expect(page.getByTestId("prep-label-faces").getByRole("radio")).toHaveCount(offered - 1);
  await expect(page.getByTestId("prep-label-banned")).toContainText("בלי תווית");

  await page.getByTestId("prep-label-preview").click();
  await expect(page.getByTestId("prep-label-proposal")).toContainText("0.60 mm", { timeout: 60_000 });
  await expect(page.getByTestId("prep-legend")).toContainText("הצעה");
  // The proposal is drawn on the part (the view is not blank).
  await expect.poll(async () => (await countPixels(page, "blue")) + (await countPixels(page, "red")), { timeout: 15_000 }).toBeGreaterThan(20);
  await page.screenshot({ path: shot("label-proposal") });
  // Still a proposal: the part has not changed.
  expect(await kpiNumber(page, "kpi-volume")).toBe(before);
  // Changing a setting withdraws the proposal.
  await page.getByTestId("prep-label-depth").fill("0.6");
  await page.getByTestId("prep-label-depth").blur();
  await expect(page.getByTestId("prep-label-proposal")).toHaveCount(0);
  await page.getByTestId("prep-label-preview").click();
  await page.getByTestId("prep-label-apply").click();
  await expect(page.getByTestId("prep-message-ok")).toContainText("התווית ״A-1042״ נוספה", { timeout: 120_000 });
  await expect(page.getByTestId("prep-history")).toContainText("תווית ״A-1042״");
  // A sound part stays sound: no new blocking finding.
  await expect(page.getByTestId("kpi-status")).not.toContainText("חוסמ");

  // A field for a per-copy identifier changes nothing on the part itself.
  await page.getByTestId("prep-label-kind").selectOption("field");
  await page.getByTestId("prep-label-suggest").click();
  await expect(page.getByTestId("prep-label-face-0")).toBeVisible({ timeout: 60_000 });
  await page.getByTestId("prep-label-preview").click();
  await page.getByTestId("prep-label-apply").click();
  await expect(page.getByTestId("prep-label-field")).toContainText("8 תווים");
  await expect(page.getByTestId("prep-history").locator("li")).toHaveCount(2);
  assertQuiet();
});

test("label refused when it would leave too thin a wall; embossing is offered instead", async ({ page }) => {
  const assertQuiet = watchForErrors(page);
  await openPrep(page);
  await page.getByTestId("prep-file-input").setInputFiles({ name: "sheet.stl", mimeType: "model/stl", buffer: boxesStl([[0, 0, 0, 60, 30, 0.9]]) });
  await expect(page.getByTestId("prep-readiness")).toBeVisible({ timeout: 120_000 });
  await page.getByTestId("step-improve").click();
  await page.getByTestId("prep-label").locator("summary").click();
  await page.getByTestId("prep-label-text").fill("X7");
  await page.getByTestId("prep-label-suggest").click();
  await page.getByTestId("prep-label-face-0").click();
  await page.getByTestId("prep-label-preview").click();
  await expect(page.getByTestId("prep-label-refused")).toContainText("0.40 מ״מ", { timeout: 60_000 });
  await expect(page.getByTestId("prep-label-refused")).toContainText("החלק נשאר כפי שהיה");
  await expect(page.getByTestId("prep-label-apply")).toHaveCount(0);
  await page.getByTestId("prep-label-mode-emboss").click();
  await page.getByTestId("prep-label-preview").click();
  await expect(page.getByTestId("prep-label-proposal")).toBeVisible({ timeout: 60_000 });
  assertQuiet();
});
