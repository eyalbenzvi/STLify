/** Helpers shared by the sketch journeys: clicking in sketch coordinates. */

import { expect, type Page } from "@playwright/test";
import { readDimensions } from "./helpers";

/** Client coordinates of a sketch-plane position on the sketch canvas. */
export async function sketchPoint(page: Page, x: number, y: number): Promise<{ x: number; y: number }> {
  return page.getByTestId("editor-sketch-canvas").evaluate(
    (svg, [sx, sy]) => {
      const matrix = (svg as SVGSVGElement).getScreenCTM();
      if (!matrix) throw new Error("no CTM");
      const p = new DOMPoint(sx, -sy).matrixTransform(matrix);
      return { x: p.x, y: p.y };
    },
    [x, y]
  );
}

export async function clickSketch(page: Page, x: number, y: number): Promise<void> {
  const at = await sketchPoint(page, x, y);
  await page.mouse.click(at.x, at.y);
}

export async function openNewSketch(page: Page): Promise<void> {
  await page.goto("/", { waitUntil: "networkidle" });
  await page.getByTestId("editor-create-sketch").click();
  await expect(page.getByTestId("editor-sketch-plane")).toBeVisible();
  await page.getByTestId("editor-sketch-plane-confirm").click();
  await expect(page.getByTestId("editor-sketch-panel")).toBeVisible();
}

/** Select what is under the given sketch positions, then give it a dimension. */
export async function dimension(page: Page, picks: [number, number][], value: string): Promise<void> {
  await page.getByTestId("editor-sketch-tool-select").click();
  for (const [x, y] of picks) await clickSketch(page, x, y);
  await page.getByTestId("editor-sketch-dim").click();
  const input = page.getByTestId("editor-sketch-dim-input");
  await expect(input).toBeVisible();
  await input.fill(value);
  await input.press("Enter");
  await expect(page.getByTestId("editor-sketch-dim-editor")).toBeHidden();
}

/**
 * A 40 × 20 rectangle with its corner on the origin and a Ø8 hole 10 mm from
 * the left and bottom edges: fully defined.
 */
export async function drawPlateWithHole(page: Page): Promise<void> {
  // Rectangle by two clicks; the first lands on the origin and is tied to it.
  await page.getByTestId("editor-sketch-tool-rect").click();
  await clickSketch(page, 0, 0);
  await clickSketch(page, 12, 8);
  await expect(page.getByTestId("editor-sketch-status")).toHaveAttribute("data-dof", "2");

  // Circle by typed coordinates: centre, then a point on the rim.
  await page.getByTestId("editor-sketch-tool-circle").click();
  await page.getByTestId("editor-sketch-coords").fill("6,4");
  await page.getByTestId("editor-sketch-coords").press("Enter");
  await page.getByTestId("editor-sketch-coords").fill("@2,0");
  await page.getByTestId("editor-sketch-coords").press("Enter");
  await expect(page.getByTestId("editor-sketch-status")).toHaveAttribute("data-dof", "5");

  await dimension(page, [[6, 0]], "40");
  await page.getByTestId("editor-sketch-fit").click();
  await dimension(page, [[40, 4]], "20");
  await page.getByTestId("editor-sketch-fit").click();
  await dimension(page, [[8, 4]], "8");
  // Circle to the left edge, then to the bottom edge.
  await dimension(page, [[10, 4], [0, 15]], "10");
  await dimension(page, [[14, 4], [30, 0]], "10");
}

/** Sketch a 40 × 20 plate with a hole and extrude it 10 mm. */
export async function buildPlate(page: Page): Promise<string> {
  await openNewSketch(page);
  await drawPlateWithHole(page);
  await page.getByTestId("editor-sketch-finish").click();
  await expect(page.getByTestId("editor-sketch-mode")).toBeHidden();
  await page.getByTestId("editor-tool-extrude").click();
  await expect(page.getByTestId("editor-extrude-form")).toBeVisible();
  await page.getByTestId("editor-extrude-apply").click();
  await expect(page.getByTestId("viewport-dimensions")).toBeVisible({ timeout: 60_000 });
  return readDimensions(page);
}

export async function setField(page: Page, testId: string, value: string): Promise<void> {
  const field = page.getByTestId(testId);
  await field.fill(value);
  await field.press("Enter");
}
