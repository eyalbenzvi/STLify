import { describe, expect, it } from "vitest";
import { DEFAULT_NEST_SETTINGS, getMjfMachine, type MjfNestSettings } from "@/lib/mjf/profiles";
import { boxMesh } from "@/lib/testing/meshFixtures";
import { editBuild, nestBuilds } from "../engine";
import { placeMesh } from "../exportBuild";
import { RZ45, convexHull2d, isAxisAligned, meshExtent, minBoxOrientation, multiply3 } from "../extraOrientations";
import { rotateMesh, rotatedExtent } from "../orientations";
import type { NestPart } from "../types";

const machine = getMjfMachine("hpJetFusion5620");
const settings = (patch: Partial<MjfNestSettings> = {}): MjfNestSettings => ({ ...DEFAULT_NEST_SETTINGS, voxelMm: 4, timeBudgetSec: 0, ...patch });
const part = (id: string, mesh: NestPart["mesh"], patch: Partial<NestPart> = {}): NestPart => ({
  id, name: id, mesh, quantity: 1, mandatory: false, priority: 3, orientation: "free", ...patch,
});
const rad = (deg: number): number => (deg * Math.PI) / 180;
const rz = (deg: number): number[] => [Math.cos(rad(deg)), -Math.sin(rad(deg)), 0, Math.sin(rad(deg)), Math.cos(rad(deg)), 0, 0, 0, 1];
const ry = (deg: number): number[] => [Math.cos(rad(deg)), 0, Math.sin(rad(deg)), 0, 1, 0, -Math.sin(rad(deg)), 0, Math.cos(rad(deg))];

describe("off-axis orientations (F-10)", () => {
  it("takes extents from the vertices: the rotated box of the box overstates them", () => {
    // A right-angled wedge: half of a 100 × 100 × 10 plate, cut along its diagonal.
    const wedge = {
      positions: new Float32Array([0, 0, 0, 100, 0, 0, 0, 100, 0, 0, 0, 10, 100, 0, 10, 0, 100, 10]),
      indices: new Uint32Array([0, 2, 1, 3, 4, 5, 0, 1, 4, 0, 4, 3, 1, 2, 5, 1, 5, 4, 2, 0, 3, 2, 3, 5]),
    };
    const fromBox = rotatedExtent({ x: 100, y: 100, z: 10 }, RZ45);
    const real = meshExtent(wedge, RZ45);
    // The box of the box: 141.4 × 141.4. The wedge itself: its hypotenuse
    // lies along X (141.4) and it is only 70.7 deep.
    expect(fromBox.x).toBeCloseTo(141.42, 1);
    expect(fromBox.y).toBeCloseTo(141.42, 1);
    expect(real.x).toBeCloseTo(141.42, 1);
    expect(real.y).toBeCloseTo(70.71, 1);
    expect(real.z).toBeCloseTo(10, 5);
  });

  it("finds the box of a part that was modelled off its axes", () => {
    const tilted = rotateMesh(boxMesh(120, 30, 10), multiply3(rz(31), ry(17)));
    const loose = meshExtent(tilted, [1, 0, 0, 0, 1, 0, 0, 0, 1]);
    expect(loose.x * loose.y * loose.z).toBeGreaterThan(120 * 30 * 10 * 3);
    const m = minBoxOrientation(tilted);
    expect(m).not.toBeNull();
    if (!m) return;
    expect(isAxisAligned(m)).toBe(false);
    const tight = meshExtent(tilted, m);
    expect([tight.x, tight.y, tight.z].sort((a, b) => a - b).map((v) => Math.round(v * 100) / 100)).toEqual([10, 30, 120]);
    // A proper rotation.
    const det = m[0] * (m[4] * m[8] - m[5] * m[7]) - m[1] * (m[3] * m[8] - m[5] * m[6]) + m[2] * (m[3] * m[7] - m[4] * m[6]);
    expect(det).toBeCloseTo(1, 6);
    // Nothing to gain for a part that already sits on its axes.
    expect(minBoxOrientation(boxMesh(120, 30, 10))).toBeNull();
  });

  it("2D hull: a square with points inside", () => {
    const hull = convexHull2d(new Float64Array([0, 0, 2, 0, 2, 2, 0, 2, 1, 1, 0.5, 1.5]));
    expect(hull.length / 2).toBe(4);
  });

  it("places a part that fits only on a diagonal, and keeps the spacing", async () => {
    // 420 mm long: longer than the chamber's floor, shorter than its XZ diagonal.
    const parts = [part("bar", boxMesh(420, 10, 10)), part("cube", boxMesh(40, 40, 40), { quantity: 4 })];
    const result = await nestBuilds(parts, machine, settings(), {}, { maxIterations: 1 });
    expect(result.placed).toBe(5);
    const build = result.builds[0];
    const bar = build.placements.find((p) => p.partId === "bar");
    expect(bar?.diagonal).toBe(true);
    expect(bar?.orientationIndex).toBeGreaterThanOrEqual(24);
    expect(build.spacingViolations).toHaveLength(0);
    // The stated bounds are the real bounds of the placed mesh, inside the margins.
    const mesh = placeMesh(parts[0].mesh, bar as NonNullable<typeof bar>);
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < mesh.positions.length; i += 3) {
      for (let a = 0; a < 3; a++) {
        lo[a] = Math.min(lo[a], mesh.positions[i + a]);
        hi[a] = Math.max(hi[a], mesh.positions[i + a]);
      }
    }
    for (let a = 0; a < 3; a++) {
      expect(lo[a]).toBeCloseTo((bar as NonNullable<typeof bar>).boundsMm.min[a], 3);
      expect(hi[a]).toBeCloseTo((bar as NonNullable<typeof bar>).boundsMm.max[a], 3);
      expect(lo[a]).toBeGreaterThanOrEqual(5 - 1e-6);
    }
    expect(hi[0]).toBeLessThanOrEqual(375 + 1e-6);
    expect(hi[2]).toBeLessThanOrEqual(375 + 1e-6);

    // The edit path rebuilds the same orientation from the stored rotation.
    const again = await editBuild(parts, machine, settings(), build, { mode: "remove", remove: [{ partId: "cube", instance: 0 }] });
    const barAgain = again.build.placements.find((p) => p.partId === "bar");
    expect(barAgain?.rotation).toEqual(bar?.rotation);
    expect(barAgain?.boundsMm).toEqual(bar?.boundsMm);
    expect(barAgain?.translationMm).toEqual(bar?.translationMm);
    expect(barAgain?.diagonal).toBe(true);
    expect(again.build.spacingViolations).toHaveLength(0);
  });

  it("respects the cosmetic lock, the locked mode and the 'never' setting", async () => {
    const cosmetic = await nestBuilds([part("bar", boxMesh(420, 10, 10), { keepOrientation: true })], machine, settings(), {}, { maxIterations: 1 });
    expect(cosmetic.placed).toBe(0);
    expect(cosmetic.unplaced[0].reason).toBe("orientation");
    expect(cosmetic.unplaced[0].reasonHe).toContain("באלכסון הוא היה נכנס");
    const never = await nestBuilds([part("bar", boxMesh(420, 10, 10))], machine, settings({ diagonalMode: "never" }), {}, { maxIterations: 1 });
    expect(never.placed).toBe(0);
    expect(never.unplaced[0].reason).toBe("tooLarge");
    const locked = await nestBuilds([part("bar", boxMesh(420, 10, 10), { orientation: "locked" })], machine, settings(), {}, { maxIterations: 1 });
    expect(locked.placed).toBe(0);
  });

  it("does not offer diagonals to a part that fits on the axes, unless it is slender and asked for", async () => {
    const tilted = rotateMesh(boxMesh(300, 12, 12), multiply3(rz(31), ry(17)));
    const byDefault = await nestBuilds([part("t", tilted)], machine, settings(), {}, { maxIterations: 1 });
    expect(byDefault.builds[0].placements[0].diagonal).toBeUndefined();
    // Not slender by its own (loose) box, so "slender" needs a real bar.
    const slender = await nestBuilds([part("bar", boxMesh(300, 12, 12))], machine, settings({ diagonalMode: "slender" }), {}, { maxIterations: 1 });
    // The bar lies flat on an axis: that is lower than any lean, and wins.
    expect(slender.builds[0].placements[0].diagonal).toBeUndefined();
    expect(slender.builds[0].heightMm).toBeLessThan(25);
  });
});
