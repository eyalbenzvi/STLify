/**
 * Open shell acceptance (F-24): the thinnest MEASURED wall is at least the
 * requested thickness, an opening that does not reach the cavity is refused,
 * and no sealed void is left behind.
 */

import { describe, expect, it } from "vitest";
import { MeshBvh } from "../../bvh";
import { getGeometryKernel, type Solid } from "../../kernel";
import { shellSolid } from "../fillet";
import { OpError } from "../layerOps";
import { countSealedVoids } from "../mechCommon";

/**
 * Wall thickness measured on the RESULT, independently of the shell code:
 * from every vertex that is not on the original surface (a cavity vertex),
 * the distance to the original surface.
 */
function thinnestWall(original: Solid, result: Solid): number {
  const outer = new MeshBvh(original.toMeshData());
  const mesh = result.toMeshData();
  let min = Infinity;
  for (let i = 0; i < mesh.positions.length; i += 3) {
    const nearest = outer.closestPoint({ x: mesh.positions[i], y: mesh.positions[i + 1], z: mesh.positions[i + 2] });
    const distance = Math.sqrt(nearest?.distanceSq ?? 0);
    // Vertices on the outside surface (and on the rim of the opening) are at 0.
    if (distance > 0.05) min = Math.min(min, distance);
  }
  return min;
}

describe("open shell acceptance", () => {
  it("a box: every measured wall is at least the requested thickness, and exactly it on flat walls", async () => {
    const kernel = await getGeometryKernel();
    for (const wall of [1, 2, 3.5]) {
      const original = kernel.box(40, 30, 25, true);
      const outcome = shellSolid(kernel, original.duplicate(), { wallThicknessMm: wall, opening: "top" });
      expect(outcome.minWallMm).toBeGreaterThanOrEqual(wall - 1e-3);
      expect(thinnestWall(original, outcome.solid)).toBeGreaterThanOrEqual(wall - 1e-3);
      // Flat walls are not thicker than asked: the cavity is 2 walls narrower.
      const box = outcome.solid.boundingBox();
      expect(box.max.x - box.min.x).toBeCloseTo(40, 3);
      const inner = outcome.solid.slicePolygons(0).map((polygon) => {
        const xs = polygon.map((point) => point[0]);
        return Math.max(...xs) - Math.min(...xs);
      });
      expect(Math.min(...inner)).toBeCloseTo(40 - 2 * wall, 2);
      expect(outcome.sealedVoids).toBe(0);
      expect(countSealedVoids(outcome.solid.toMeshData())).toBe(0);
      original.dispose();
      outcome.solid.dispose();
    }
  });

  it("a cylinder and an L-shaped body: measured wall >= requested (not within 10%, at least)", async () => {
    const kernel = await getGeometryKernel();
    const bodies = [
      kernel.cylinder(15, 30, 64),
      kernel.box(40, 40, 20, false).subtract(kernel.box(25, 25, 30, false).translate(15, 15, -5)),
    ];
    for (const original of bodies) {
      const outcome = shellSolid(kernel, original.duplicate(), { wallThicknessMm: 2, opening: "top" });
      expect(thinnestWall(original, outcome.solid)).toBeGreaterThanOrEqual(2 - 0.02);
      expect(outcome.minWallMm).toBeGreaterThanOrEqual(2 - 0.02);
      // ...and not wastefully thick either.
      expect(outcome.minWallMm).toBeLessThan(2.2);
      expect(countSealedVoids(outcome.solid.toMeshData())).toBe(0);
      original.dispose();
      outcome.solid.dispose();
    }
  });

  it("refuses an opening that does not reach the cavity", async () => {
    const kernel = await getGeometryKernel();
    // A body with a thin, solid boss on top: the slab cut off the top only
    // shortens the boss and never reaches the cavity below.
    const body = kernel
      .box(40, 40, 20, true)
      .union(kernel.box(3, 3, 20, true).translate(0, 0, 18));
    try {
      shellSolid(kernel, body, { wallThicknessMm: 2, opening: "top" });
      throw new Error("accepted");
    } catch (err) {
      expect(err).toBeInstanceOf(OpError);
      expect((err as OpError).messageHe).toContain("אינו מגיע לחלל הפנימי");
      expect((err as OpError).messageHe).toContain("חלל סגור");
    }
  });

  it("the same body opens from below, with no void left", async () => {
    const kernel = await getGeometryKernel();
    const body = kernel
      .box(40, 40, 20, true)
      .union(kernel.box(3, 3, 20, true).translate(0, 0, 18));
    const outcome = shellSolid(kernel, body, { wallThicknessMm: 2, opening: "bottom" });
    expect(outcome.sealedVoids).toBe(0);
    expect(outcome.minWallMm).toBeGreaterThanOrEqual(2 - 0.02);
    outcome.solid.dispose();
  });

  it("refuses when one of two cavities stays sealed", async () => {
    const kernel = await getGeometryKernel();
    // Two chambers joined by a neck too thin to be hollowed.
    const body = kernel
      .box(20, 20, 20, true)
      .union(kernel.box(20, 20, 20, true).translate(40, 0, -3))
      .union(kernel.box(30, 3, 3, true).translate(20, 0, 0));
    expect(() => shellSolid(kernel, body, { wallThicknessMm: 2, opening: "top" })).toThrow(/חלל סגור|חללים סגורים/);
  });

  it("a sealed shell is still allowed on request, and says powder will be trapped", async () => {
    const kernel = await getGeometryKernel();
    const outcome = shellSolid(kernel, kernel.box(30, 30, 30, true), { wallThicknessMm: 2, opening: "none" });
    expect(outcome.sealedVoids).toBe(1);
    expect(outcome.warningsHe.join(" ")).toContain("האבקה תיכלא");
    outcome.solid.dispose();
  });
});
