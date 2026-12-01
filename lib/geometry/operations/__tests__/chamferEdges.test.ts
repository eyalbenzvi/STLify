/**
 * Edge chamfer: a straight convex edge loses exactly d² · L / 2, and
 * everything outside the supported scope is refused with its reason.
 */

import { describe, expect, it } from "vitest";
import { getGeometryKernel, liveSolidCount } from "../../kernel";
import { chamferEdge } from "../chamferEdges";
import { MechRefusal } from "../mechCommon";

function refusal(run: () => unknown): MechRefusal | null {
  try {
    run();
  } catch (err) {
    if (err instanceof MechRefusal) return err;
    throw err;
  }
  return null;
}

/** A pick on the top face, next to the +X top edge of a 40 x 30 x 20 box. */
const TOP_EDGE = { point: { x: 19.6, y: 3, z: 10 }, normal: { x: 0, y: 0, z: 1 } };

describe("edge chamfer", () => {
  it("removes d² · L / 2 from a straight convex edge", async () => {
    const kernel = await getGeometryKernel();
    for (const d of [0.5, 1, 2.5, 4]) {
      const outcome = chamferEdge(kernel, kernel.box(40, 30, 20, true), TOP_EDGE, d);
      const removed = outcome.volumeBeforeMm3 - outcome.volumeAfterMm3;
      expect(outcome.lengthMm).toBeCloseTo(30, 4);
      expect(outcome.dihedralDeg).toBeCloseTo(90, 4);
      expect(removed).toBeCloseTo((d * d * 30) / 2, 3);
      expect(outcome.solid.volumeMm3()).toBeCloseTo(40 * 30 * 20 - (d * d * 30) / 2, 3);
      // The outside dimensions are untouched.
      const box = outcome.solid.boundingBox();
      expect(box.max.x - box.min.x).toBeCloseTo(40, 4);
      expect(box.max.z - box.min.z).toBeCloseTo(20, 4);
      outcome.solid.dispose();
    }
  });

  it("finds the same edge from either adjacent face", async () => {
    const kernel = await getGeometryKernel();
    const fromSide = chamferEdge(kernel, kernel.box(40, 30, 20, true), { point: { x: 20, y: -4, z: 9.5 }, normal: { x: 1, y: 0, z: 0 } }, 2);
    expect(fromSide.volumeBeforeMm3 - fromSide.volumeAfterMm3).toBeCloseTo(60, 3);
    fromSide.solid.dispose();
  });

  it("chamfers a non-square edge by d² · sin(θ) · L / 2", async () => {
    const kernel = await getGeometryKernel();
    // A right-triangle prism standing on Z: one square corner, two 45° ones.
    const prism = kernel.extrude([[[0, 0], [30, 0], [0, 30]]], 20);
    // Edge along Z at the origin corner (90°): d² L / 2.
    const square = chamferEdge(kernel, prism.duplicate(), { point: { x: 0.3, y: 0, z: 10 }, normal: { x: 0, y: -1, z: 0 } }, 2);
    expect(square.volumeBeforeMm3 - square.volumeAfterMm3).toBeCloseTo((2 * 2 * 20) / 2, 3);
    square.solid.dispose();
    // Edge along Z at (30, 0): the faces' normals are 135° apart.
    const sharp = chamferEdge(kernel, prism, { point: { x: 29.5, y: 0, z: 10 }, normal: { x: 0, y: -1, z: 0 } }, 2);
    expect(sharp.dihedralDeg).toBeCloseTo(135, 3);
    expect(sharp.volumeBeforeMm3 - sharp.volumeAfterMm3).toBeCloseTo((2 * 2 * Math.sin(Math.PI * 0.75) * 20) / 2, 3);
    sharp.solid.dispose();
  });

  it("two chamfers on edges that meet at a corner both succeed", async () => {
    const kernel = await getGeometryKernel();
    const first = chamferEdge(kernel, kernel.box(40, 30, 20, true), TOP_EDGE, 2);
    const second = chamferEdge(kernel, first.solid, { point: { x: 3, y: 14.7, z: 10 }, normal: { x: 0, y: 0, z: 1 } }, 2);
    expect(second.solid.status()).toBe("NoError");
    // The second edge is 2 mm shorter at the corner the first chamfer took.
    expect(second.lengthMm).toBeCloseTo(38, 3);
    second.solid.dispose();
  });

  it("refuses a distance over 40% of the adjacent face, and offers the maximum", async () => {
    const kernel = await getGeometryKernel();
    // The side face is 20 mm tall: the limit is 8 mm.
    const err = refusal(() => chamferEdge(kernel, kernel.box(40, 30, 20, true), TOP_EDGE, 9));
    expect(err?.code).toBe("chamfer/too-large");
    expect(err?.whyHe).toContain("יותר מ-40% מרוחב הפאה הצמודה (20.0 מ״מ). המרב כאן 8.0 מ״מ");
    expect(err?.fixes[0].patch).toEqual({ distanceMm: 8 });
    const ok = chamferEdge(kernel, kernel.box(40, 30, 20, true), TOP_EDGE, 8);
    ok.solid.dispose();
  });

  it("refuses the rim of a cylinder: one of the faces is curved", async () => {
    const kernel = await getGeometryKernel();
    const err = refusal(() =>
      chamferEdge(kernel, kernel.cylinder(15, 20, 64), { point: { x: 14.8, y: 0, z: 20 }, normal: { x: 0, y: 0, z: 1 } }, 1)
    );
    expect(err?.code).toBe("chamfer/curved");
  });

  it("refuses a blunt edge and says how blunt", async () => {
    const kernel = await getGeometryKernel();
    // A 20-sided prism: neighbouring side faces are 18° apart.
    const err = refusal(() =>
      chamferEdge(kernel, kernel.cylinder(15, 20, 20), { point: { x: 15, y: 0, z: 10 }, normal: { x: 1, y: 0, z: 0 } }, 1)
    );
    expect(err?.code).toBe("chamfer/blunt");
    expect(err?.whyHe).toContain("קצה כמעט שטוח (18°): אין מה לשפע");
  });

  it("refuses a concave edge", async () => {
    const kernel = await getGeometryKernel();
    const ell = kernel.box(40, 40, 20, false).subtract(kernel.box(25, 25, 30, false).translate(15, 15, -5));
    // The inside corner of the L runs along Z at (15, 15).
    const err = refusal(() => chamferEdge(kernel, ell, { point: { x: 15, y: 15.4, z: 10 }, normal: { x: 1, y: 0, z: 0 } }, 1));
    expect(err?.code).toBe("chamfer/concave");
  });

  it("fails when the picked edge is gone, or its face has turned", async () => {
    const kernel = await getGeometryKernel();
    const gone = refusal(() => chamferEdge(kernel, kernel.box(20, 20, 20, true), TOP_EDGE, 1));
    expect(gone?.code).toBe("pick/miss");
    const turned = refusal(() =>
      chamferEdge(kernel, kernel.box(40, 30, 20, true).rotate(0, 0, 3), { point: { x: 19.6, y: 1, z: 10 }, normal: { x: 1, y: 0, z: 0 } }, 1)
    );
    expect(turned?.code).toBe("pick/turned");
  });

  it("does not leak kernel handles", async () => {
    const kernel = await getGeometryKernel();
    const before = liveSolidCount();
    chamferEdge(kernel, kernel.box(40, 30, 20, true), TOP_EDGE, 2).solid.dispose();
    refusal(() => chamferEdge(kernel, kernel.box(40, 30, 20, true), TOP_EDGE, 9));
    refusal(() => chamferEdge(kernel, kernel.cylinder(15, 20, 64), { point: { x: 14.8, y: 0, z: 20 }, normal: { x: 0, y: 0, z: 1 } }, 1));
    expect(liveSolidCount()).toBe(before);
  });
});
