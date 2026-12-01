/**
 * Sweep and loft against analytic volumes: Pappus for a circle on an arc,
 * the frustum formula for a loft between two circles.
 */

import { describe, expect, it } from "vitest";
import { getGeometryKernel, liveSolidCount } from "../../kernel";
import { countBodies, MechRefusal } from "../mechCommon";
import { loftSolid, signedArea, sweepSolid, triangulate, type Pt, type SweepPath } from "../sweepLoft";

const circle = (r: number, n = 96, cx = 0, cy = 0): Pt[] =>
  Array.from({ length: n }, (_, i) => [cx + r * Math.cos((i / n) * 2 * Math.PI), cy + r * Math.sin((i / n) * 2 * Math.PI)] as Pt);
const rect = (w: number, h: number): Pt[] => [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]];
const within = (actual: number, expected: number, tolerance: number) =>
  expect(Math.abs(actual - expected) / expected).toBeLessThan(tolerance);

function code(run: () => unknown): string {
  try {
    run();
  } catch (err) {
    if (err instanceof MechRefusal) return err.code;
    throw err;
  }
  return "accepted";
}

describe("sweep", () => {
  it("a circle on a quarter arc has the Pappus volume", async () => {
    const kernel = await getGeometryKernel();
    for (const ccw of [true, false]) {
      const path: SweepPath = { start: [20, 0], segments: [{ kind: "arc", to: ccw ? [0, 20] : [0, -20], center: [0, 0], ccw }] };
      const outcome = sweepSolid(kernel, [circle(3)], path);
      within(outcome.volumeMm3, Math.PI * 9 * ((Math.PI / 2) * 20), 0.01);
      within(outcome.pathLengthMm, (Math.PI / 2) * 20, 1e-6);
      // It ends where the path ends: on the Y axis, 20 from the centre.
      const box = outcome.solid.boundingBox();
      expect(box.max.x).toBeCloseTo(23, 1);
      expect(ccw ? box.max.y : -box.min.y).toBeCloseTo(23, 1);
      expect(ccw ? box.min.y : -box.max.y).toBeCloseTo(0, 2);
      outcome.solid.dispose();
    }
  });

  it("a full circle path gives the torus volume", async () => {
    const kernel = await getGeometryKernel();
    const outcome = sweepSolid(kernel, [circle(4)], { start: [25, 0], segments: [{ kind: "arc", to: [25, 0], center: [0, 0], ccw: true }] });
    within(outcome.volumeMm3, 2 * Math.PI * 25 * Math.PI * 16, 0.01);
    expect(outcome.closed).toBe(true);
    outcome.solid.dispose();
  });

  it("an off-centre profile follows Pappus with its own centroid radius", async () => {
    const kernel = await getGeometryKernel();
    // Centroid 2 mm to the LEFT of a CCW path: 2 mm nearer the centre.
    const outcome = sweepSolid(kernel, [circle(2, 96, 2, 0)], { start: [20, 0], segments: [{ kind: "arc", to: [-20, 0], center: [0, 0], ccw: true }] });
    within(outcome.volumeMm3, Math.PI * 4 * Math.PI * 18, 0.01);
    outcome.solid.dispose();
  });

  it("line, arc, line: one body with area x length volume", async () => {
    const kernel = await getGeometryKernel();
    const path: SweepPath = {
      start: [0, 0],
      segments: [
        { kind: "line", to: [30, 0] },
        { kind: "arc", to: [40, 10], center: [30, 10], ccw: true },
        { kind: "line", to: [40, 35] },
      ],
    };
    const outcome = sweepSolid(kernel, [rect(4, 6)], path);
    within(outcome.volumeMm3, 24 * (30 + (Math.PI / 2) * 10 + 25), 0.01);
    expect(countBodies(outcome.solid.toMeshData())).toBe(1);
    outcome.solid.dispose();
  });

  it("a hollow profile stays hollow along a smooth path", async () => {
    const kernel = await getGeometryKernel();
    const tube = [circle(5), circle(3).reverse()];
    const outcome = sweepSolid(kernel, tube, { start: [30, 0], segments: [{ kind: "arc", to: [0, 30], center: [0, 0], ccw: true }] });
    within(outcome.volumeMm3, Math.PI * (25 - 9) * (Math.PI / 2) * 30, 0.01);
    outcome.solid.dispose();
  });

  it("a corner between two lines is filled by the hull joint", async () => {
    const kernel = await getGeometryKernel();
    const elbow: SweepPath = { start: [0, 0], segments: [{ kind: "line", to: [30, 0] }, { kind: "line", to: [30, 30] }] };
    const outcome = sweepSolid(kernel, [rect(6, 6)], elbow);
    // Two 30 x 6 x 6 legs (2160) share a 3 x 3 x 6 block at the corner (-54);
    // the hull joint adds the bevel outside the corner, a 4.5 mm2 triangle (+27).
    expect(outcome.volumeMm3).toBeCloseTo(2160 - 54 + 27, 0);
    expect(countBodies(outcome.solid.toMeshData())).toBe(1);
    outcome.solid.dispose();
    // A concave (L) profile goes through the same corner piece by piece.
    const ell: Pt[] = [[-3, -3], [3, -3], [3, 0], [0, 0], [0, 3], [-3, 3]];
    const concave = sweepSolid(kernel, [ell], elbow);
    expect(concave.solid.status()).toBe("NoError");
    expect(countBodies(concave.solid.toMeshData())).toBe(1);
    concave.solid.dispose();
  });

  it("refuses an arc whose radius is not larger than the profile half-width", async () => {
    const kernel = await getGeometryKernel();
    const tight: SweepPath = { start: [3, 0], segments: [{ kind: "arc", to: [0, 3], center: [0, 0], ccw: true }] };
    try {
      sweepSolid(kernel, [rect(10, 4)], tight);
      throw new Error("accepted");
    } catch (err) {
      expect((err as MechRefusal).code).toBe("sweep/tight-arc");
      expect((err as MechRefusal).whyHe).toBe(
        "במסלול יש קשת ברדיוס 3.0 מ״מ, והפרופיל ברוחב 10.0 מ״מ. הרדיוס חייב להיות 5.0 מ״מ לפחות, אחרת הגוף חותך את עצמו."
      );
    }
    expect(code(() => sweepSolid(kernel, [rect(10, 4)], { start: [5, 0], segments: [{ kind: "arc", to: [0, 5], center: [0, 0], ccw: true }] }))).toBe("sweep/tight-arc");
    const ok = sweepSolid(kernel, [rect(10, 4)], { start: [5.5, 0], segments: [{ kind: "arc", to: [0, 5.5], center: [0, 0], ccw: true }] });
    ok.solid.dispose();
  });

  it("refuses a hollow profile on a path with a corner, and an open profile", async () => {
    const kernel = await getGeometryKernel();
    const elbow: SweepPath = { start: [0, 0], segments: [{ kind: "line", to: [30, 0] }, { kind: "line", to: [30, 30] }] };
    expect(code(() => sweepSolid(kernel, [circle(5), circle(3).reverse()], elbow))).toBe("sweep/hole-corner");
    expect(code(() => sweepSolid(kernel, [], elbow))).toBe("sweep/open-profile");
  });

  it("does not leak kernel handles", async () => {
    const kernel = await getGeometryKernel();
    const before = liveSolidCount();
    const elbow: SweepPath = { start: [0, 0], segments: [{ kind: "line", to: [30, 0] }, { kind: "line", to: [30, 30] }] };
    sweepSolid(kernel, [rect(6, 6)], elbow).solid.dispose();
    code(() => sweepSolid(kernel, [circle(5), circle(3).reverse()], elbow));
    expect(liveSolidCount()).toBe(before);
  });
});

describe("loft", () => {
  it("two circles give the frustum volume", async () => {
    const kernel = await getGeometryKernel();
    for (const [r1, r2, h] of [[10, 5, 20], [4, 12, 7], [8, 8, 15]]) {
      const outcome = loftSolid(kernel, circle(r1, 128), circle(r2, 128), h);
      within(outcome.volumeMm3, (Math.PI * h * (r1 * r1 + r1 * r2 + r2 * r2)) / 3, 0.01);
      const box = outcome.solid.boundingBox();
      expect(box.min.z).toBeCloseTo(0, 5);
      expect(box.max.z).toBeCloseTo(h, 5);
      outcome.solid.dispose();
    }
  });

  it("aligns the start: a rotated start point does not twist the body", async () => {
    const kernel = await getGeometryKernel();
    const upper = circle(5, 128);
    const rotated = [...upper.slice(40), ...upper.slice(0, 40)].reverse();
    const outcome = loftSolid(kernel, circle(10, 128), rotated, 20);
    within(outcome.volumeMm3, (Math.PI * 20 * (100 + 50 + 25)) / 3, 0.01);
    outcome.solid.dispose();
  });

  it("keeps the corners of a square lofted to a circle", async () => {
    const kernel = await getGeometryKernel();
    const outcome = loftSolid(kernel, rect(20, 20), circle(6, 64), 15);
    expect(outcome.solid.status()).toBe("NoError");
    // The square's corners survive at the bottom.
    const box = outcome.solid.boundingBox();
    expect(box.max.x).toBeCloseTo(10, 4);
    expect(box.min.y).toBeCloseTo(-10, 4);
    expect(Math.abs(signedArea(outcome.solid.slicePolygons(0.001)[0]))).toBeGreaterThan(398);
    // Between the prism of the circle and the prism of the square.
    expect(outcome.volumeMm3).toBeGreaterThan(Math.PI * 36 * 15);
    expect(outcome.volumeMm3).toBeLessThan(400 * 15);
    outcome.solid.dispose();
  });

  it("lofts downwards and with an offset", async () => {
    const kernel = await getGeometryKernel();
    const outcome = loftSolid(kernel, circle(6, 96), circle(6, 96, 5, 0), -10);
    within(outcome.volumeMm3, Math.PI * 36 * 10, 0.01);
    expect(outcome.solid.boundingBox().min.z).toBeCloseTo(-10, 5);
    outcome.solid.dispose();
  });

  it("refuses profiles on the same plane and open profiles", async () => {
    const kernel = await getGeometryKernel();
    expect(code(() => loftSolid(kernel, circle(5), circle(5), 0))).toBe("loft/no-height");
    expect(code(() => loftSolid(kernel, [[0, 0], [1, 1]], circle(5), 10))).toBe("loft/open-profile");
  });

  it("triangulates a concave outline into its exact area", () => {
    const ell: Pt[] = [[0, 0], [6, 0], [6, 3], [3, 3], [3, 6], [0, 6]];
    const area = triangulate(ell).reduce((sum, [i, j, k]) => sum + signedArea([ell[i], ell[j], ell[k]]), 0);
    expect(area).toBeCloseTo(27, 9);
  });
});
