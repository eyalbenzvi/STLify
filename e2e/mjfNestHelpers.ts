/**
 * Shared by the nesting browser tests: sample files, screenshots for a human
 * to look at, a clean device store, and reading the exported package.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Download, type Page } from "@playwright/test";

const SAMPLES = join(process.cwd(), "test-assets/mjf-samples");
export const sample = (name: string): string => join(SAMPLES, name);

/** Saved only when E2E_SHOTS names a folder. */
export async function shot(page: Page, name: string): Promise<void> {
  const dir = process.env.E2E_SHOTS;
  if (dir) await page.screenshot({ path: join(dir, `${name}.png`) });
}

/** Empty the device store, so a journey starts from a first visit. */
export async function resetStore(page: Page): Promise<void> {
  await page.goto("/mjf-nest", { waitUntil: "domcontentloaded" });
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const request = indexedDB.deleteDatabase("printcraft-mjf");
        request.onsuccess = request.onerror = request.onblocked = () => resolve();
      })
  );
}

/** A fresh nesting screen with the given sample files loaded and checked. */
export async function openWithParts(page: Page, files: string[], quantities: number[] = []): Promise<void> {
  await resetStore(page);
  await page.goto("/mjf-nest", { waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("nest-file-input")).toBeAttached();
  // The server-rendered field exists before the page listens to it; files
  // chosen in that gap are dropped (seen when the machine is busy).
  await page.waitForFunction(() => {
    const input = document.querySelector('[data-testid="nest-file-input"]');
    return !!input && Object.keys(input).some((k) => k.startsWith("__reactProps"));
  });
  await page.getByTestId("nest-file-input").setInputFiles(files.map(sample));
  const rows = page.getByTestId("nest-row");
  await expect(rows).toHaveCount(files.length);
  for (let i = 0; i < files.length; i++) {
    if (quantities[i] !== undefined) await rows.nth(i).getByTestId("nest-row-qty").fill(String(quantities[i]));
    await expect(rows.nth(i).getByTestId("nest-row-check")).not.toContainText("בבדיקה", { timeout: 90_000 });
  }
}

/** Files of an archive written without compression (which is how the app writes them). */
export function readStoredZip(bytes: Buffer): Map<string, Buffer> {
  const out = new Map<string, Buffer>();
  let offset = 0;
  while (offset + 30 <= bytes.length && bytes.readUInt32LE(offset) === 0x04034b50) {
    const size = bytes.readUInt32LE(offset + 18);
    const nameLength = bytes.readUInt16LE(offset + 26);
    const extraLength = bytes.readUInt16LE(offset + 28);
    const name = bytes.subarray(offset + 30, offset + 30 + nameLength).toString("utf8");
    const start = offset + 30 + nameLength + extraLength;
    out.set(name, bytes.subarray(start, start + size));
    offset = start + size;
  }
  return out;
}

export async function downloadedZip(download: Download): Promise<Map<string, Buffer>> {
  return readStoredZip(readFileSync((await download.path()) as string));
}

/** Text of the one file whose name ends with `suffix`. */
export function zipText(files: Map<string, Buffer>, suffix: string): string {
  const name = [...files.keys()].find((n) => n.endsWith(suffix));
  if (!name) throw new Error(`no ${suffix} in ${[...files.keys()].join(", ")}`);
  return (files.get(name) as Buffer).toString("utf8");
}
