/** Shared pieces of the part-preparation browser journeys. */

import { join } from "node:path";
import { expect, type Page } from "@playwright/test";

export const sample = (name: string): string => join(process.cwd(), "test-assets/mjf-samples", name);

/** Where screenshots for a human to look at are written (not asserted on). */
export const shot = (name: string): string => join(process.env.E2E_SHOTS ?? "test-results/shots", `${name}.png`);

export async function openPrep(page: Page): Promise<void> {
  await page.goto("/mjf-prep", { waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("prep-file-input")).toBeAttached();
  // The file input exists in the server's HTML; wait until it is wired up.
  await expect(page.getByTestId("prep-ready")).toBeAttached();
}

/** Load a sample part and wait for its check; answers the unit question if asked. */
export async function loadSample(page: Page, file: string): Promise<void> {
  await page.getByTestId("prep-file-input").setInputFiles(sample(file));
  const ready = page.getByTestId("prep-readiness");
  const ask = page.getByTestId("prep-unit-accept");
  await expect(ready.or(ask).first()).toBeVisible({ timeout: 120_000 });
  if (await ask.isVisible()) await ask.click();
  await expect(ready).toBeVisible({ timeout: 120_000 });
}

/** Count viewer pixels matching a colour test — proves something is DRAWN. */
export async function countPixels(page: Page, kind: "orange" | "blue" | "red" | "yellow" | "green"): Promise<number> {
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
        : which === "yellow" ? r > 190 && g > 160 && b < 90
        : which === "green" ? g > 120 && r < 110 && b < 130 && g > r + 50
        : b > 130 && r < 110 && b > r + 60;
      if (hit) n++;
    }
    return n;
  }, kind);
}

/** A binary STL of axis-aligned boxes: [x, y, z, sx, sy, sz] each. */
export function boxesStl(boxes: number[][]): Buffer {
  const tris: number[][] = [];
  for (const [x, y, z, sx, sy, sz] of boxes) {
    const v = [
      [x, y, z], [x + sx, y, z], [x + sx, y + sy, z], [x, y + sy, z],
      [x, y, z + sz], [x + sx, y, z + sz], [x + sx, y + sy, z + sz], [x, y + sy, z + sz],
    ];
    for (const [a, b, c, d] of [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [2, 3, 7, 6], [1, 2, 6, 5], [3, 0, 4, 7]]) {
      tris.push([...v[a], ...v[b], ...v[c]], [...v[a], ...v[c], ...v[d]]);
    }
  }
  const out = Buffer.alloc(84 + tris.length * 50);
  out.writeUInt32LE(tris.length, 80);
  tris.forEach((t, i) => {
    for (let q = 0; q < 9; q++) out.writeFloatLE(t[q], 84 + i * 50 + 12 + q * 4);
  });
  return out;
}

export const kpiNumber = async (page: Page, testId: string): Promise<number> =>
  Number((await page.getByTestId(testId).innerText()).replace(/[^\d.]/g, ""));
