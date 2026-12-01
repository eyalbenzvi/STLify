import { describe, expect, it } from "vitest";
import { getGeometryKernel, liveSolidCount } from "@/lib/geometry/kernel";
import { analyzeTopology } from "@/lib/geometry/repair/topology";
import { boxMesh } from "@/lib/testing/meshFixtures";
import { shellsOf } from "../bodies";
import { LightenError, honeycombVoid, latticeFillFraction, lightenPart } from "../lighten";
import { samplePart } from "./sampleParts";

describe("honeycomb lattice (F-13)", () => {
  it("has walls of the asked thickness and passages between cells", () => {
    const f = honeycombVoid(10, 1, "z", 3);
    // Cell centre: 5 mm to the wall's middle, minus half a wall.
    expect(f(0, 0, 2.5)).toBeCloseTo(4.5, 6);
    // On the wall between two cells (x = 5), away from any passage: solid, half a wall deep.
    expect(f(5, 0, 7.5)).toBeCloseTo(-0.5, 6);
    // The same spot at the level of the x-direction passages (z = 0): open, 1.5 mm radius.
    expect(f(5, 0, 0)).toBeCloseTo(1.5, 6);
    expect(f(5, 0, 1.4)).toBeGreaterThan(0);
    expect(f(5, 0, 1.6)).toBeLessThan(0);
    // Cells along X instead of Z.
    expect(honeycombVoid(10, 1, "x", 3)(2.5, 0, 0)).toBeCloseTo(4.5, 6);
    expect(latticeFillFraction("honeycomb", 10, 1)).toBeCloseTo(0.19, 6);
  });

  it("fills a block with one connected lattice and ONE connected void, near the predicted density", async () => {
    const kernel = await getGeometryKernel();
    const live = liveSolidCount();
    const block = boxMesh(50, 50, 40);
    const hollow = lightenPart(kernel, block, { shellMm: 2, lattice: null, maxVoxels: 300_000 });
    const comb = lightenPart(kernel, block, { shellMm: 2, lattice: { kind: "honeycomb", cellMm: 10, wallMm: 1 }, maxVoxels: 300_000 });
    expect(liveSolidCount()).toBe(live);
    const shells = shellsOf(comb.mesh);
    // No loose lattice islands, and no second pocket for powder to stay in.
    expect(shells.bodies).toHaveLength(1);
    expect(shells.voids).toHaveLength(1);
    expect(analyzeTopology(comb.mesh).boundaryEdgeCount).toBe(0);
    const voidVolume = 100_000 - hollow.volumeAfterMm3;
    const fill = (comb.volumeAfterMm3 - hollow.volumeAfterMm3) / voidVolume;
    // Predicted 19%; the passages take a little of it back.
    expect(fill).toBeGreaterThan(0.19 * 0.7);
    expect(fill).toBeLessThan(0.19 * 1.15);
  });

  it("refuses a wall under 1 mm, a cell too small for the passages, and a grid that cannot resolve the wall", async () => {
    const kernel = await getGeometryKernel();
    const block = boxMesh(50, 50, 40);
    expect(() => lightenPart(kernel, block, { shellMm: 2, lattice: { kind: "honeycomb", cellMm: 10, wallMm: 0.8 } })).toThrow(/מהמינימום לכוורת/);
    expect(() => lightenPart(kernel, block, { shellMm: 2, lattice: { kind: "honeycomb", cellMm: 4.5, wallMm: 1 } })).toThrow(/חורי מעבר/);
    // 370 × 270 × 300 mm at a 0.5 mm grid is far over the budget: refused, not coarsened.
    let message = "";
    try {
      lightenPart(kernel, boxMesh(370, 270, 300), { shellMm: 3, lattice: { kind: "honeycomb", cellMm: 12, wallMm: 1 }, maxVoxels: 200_000 });
    } catch (err) {
      expect(err).toBeInstanceOf(LightenError);
      message = (err as Error).message;
    }
    expect(message).toContain("הדופן הדקה ביותר שאפשר לחשב");
  });

  it("on a real part: one body and one void, or an explained refusal", async () => {
    const kernel = await getGeometryKernel();
    const part = samplePart("trimesh_featuretype");
    try {
      const out = lightenPart(kernel, part, { shellMm: 2, lattice: { kind: "honeycomb", cellMm: 10, wallMm: 1 }, maxVoxels: 600_000 });
      const shells = shellsOf(out.mesh);
      expect(shells.bodies).toHaveLength(1);
      expect(shells.voids).toHaveLength(1);
      expect(out.savedFraction).toBeGreaterThan(0.1);
    } catch (err) {
      expect(err).toBeInstanceOf(LightenError);
    }
  });
});
