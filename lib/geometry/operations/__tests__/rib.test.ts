/**
 * Rib: sunk 1 mm into the body and united with it, one connected body,
 * refused when it does not rest on material.
 */

import { describe, expect, it } from "vitest";
import { getGeometryKernel, liveSolidCount, type GeometryKernel } from "../../kernel";
import { countBodies, MechRefusal } from "../mechCommon";
import { addRib, type RibSpec } from "../rib";

function refusal(run: () => unknown): MechRefusal | null {
  try {
    run();
  } catch (err) {
    if (err instanceof MechRefusal) return err;
    throw err;
  }
  return null;
}

/** A 60 x 40 x 4 floor (top at z = 4) with a 4 mm wall along its +X edge, 24 high. */
function bracket(kernel: GeometryKernel) {
  return kernel.box(60, 40, 4, false).union(kernel.box(4, 40, 24, false).translate(56, 0, 0));
}

const UP = { x: 0, y: 0, z: 1 };
const rib = (over: Partial<RibSpec> = {}): RibSpec => ({
  a: { x: 10, y: 20, z: 4 },
  b: { x: 40, y: 20, z: 4 },
  normal: UP,
  thicknessMm: 2,
  heightMm: 10,
  ...over,
});

describe("rib", () => {
  it("adds length x thickness x height above the face, as one body", async () => {
    const kernel = await getGeometryKernel();
    const outcome = addRib(kernel, bracket(kernel), rib());
    expect(outcome.lengthMm).toBeCloseTo(30, 5);
    expect(outcome.endsEmbedded).toEqual([false, false]);
    // The 1 mm sunk into the floor adds nothing: only what stands above it.
    expect(outcome.volumeAfterMm3 - outcome.volumeBeforeMm3).toBeCloseTo(30 * 2 * 10, 3);
    expect(countBodies(outcome.solid.toMeshData())).toBe(1);
    expect(outcome.solid.status()).toBe("NoError");
    expect(outcome.solid.boundingBox().max.z).toBeCloseTo(24, 4);
    outcome.solid.dispose();
  });

  it("sinks an end into the wall it runs into", async () => {
    const kernel = await getGeometryKernel();
    // From the middle of the floor to 1 mm short of the wall (its face is at x = 56).
    const outcome = addRib(kernel, bracket(kernel), rib({ b: { x: 55, y: 20, z: 4 } }));
    expect(outcome.endsEmbedded).toEqual([false, true]);
    expect(outcome.volumeAfterMm3 - outcome.volumeBeforeMm3).toBeCloseTo(46 * 2 * 10, 3);
    expect(countBodies(outcome.solid.toMeshData())).toBe(1);
    outcome.solid.dispose();
  });

  it("stands on a side face too", async () => {
    const kernel = await getGeometryKernel();
    const outcome = addRib(kernel, kernel.box(40, 40, 20, true), {
      a: { x: 20, y: -10, z: 0 },
      b: { x: 20, y: 10, z: 0 },
      normal: { x: 1, y: 0, z: 0 },
      thicknessMm: 3,
      heightMm: 5,
    });
    expect(outcome.solid.boundingBox().max.x).toBeCloseTo(25, 4);
    expect(outcome.volumeAfterMm3 - outcome.volumeBeforeMm3).toBeCloseTo(20 * 3 * 5, 3);
    outcome.solid.dispose();
  });

  it("refuses a thickness under the minimum wall, with the minimum on offer", async () => {
    const kernel = await getGeometryKernel();
    const err = refusal(() => addRib(kernel, bracket(kernel), rib({ thicknessMm: 0.6 })));
    expect(err?.code).toBe("rib/thin");
    expect(err?.whyHe).toBe("עובי 0.6 מ״מ מתחת לדופן המינימלית (0.8).");
    expect(err?.fixes[0].patch).toEqual({ thicknessMm: 0.8 });
  });

  it("refuses two points that are not on one flat face", async () => {
    const kernel = await getGeometryKernel();
    // The second point is on top of the wall, 20 mm higher.
    const stepped = refusal(() => addRib(kernel, bracket(kernel), rib({ b: { x: 58, y: 20, z: 24 } })));
    expect(stepped?.code).toBe("rib/not-one-face");
    expect(stepped?.whyHe).toBe("שתי הנקודות אינן על אותה פאה ישרה.");
    // Same plane, but a slot in the floor lies between the points.
    const slotted = bracket(kernel).subtract(kernel.box(4, 50, 10, false).translate(23, -5, -1));
    expect(refusal(() => addRib(kernel, slotted, rib()))?.code).toBe("rib/not-one-face");
  });

  it("refuses a rib whose base hangs over the edge of the face", async () => {
    const kernel = await getGeometryKernel();
    // Centre line 0.5 mm from the floor's edge, 4 mm thick: 1.5 mm overhang.
    const err = refusal(() =>
      addRib(kernel, bracket(kernel), rib({ a: { x: 10, y: 0.5, z: 4 }, b: { x: 40, y: 0.5, z: 4 }, thicknessMm: 4 }))
    );
    expect(err?.code).toBe("rib/no-material");
  });

  it("fails when a picked point is no longer on the body", async () => {
    const kernel = await getGeometryKernel();
    expect(refusal(() => addRib(kernel, bracket(kernel), rib({ a: { x: 10, y: 20, z: 9 } })))?.code).toBe("pick/miss");
  });

  it("does not leak kernel handles", async () => {
    const kernel = await getGeometryKernel();
    const before = liveSolidCount();
    addRib(kernel, bracket(kernel), rib()).solid.dispose();
    refusal(() => addRib(kernel, bracket(kernel), rib({ thicknessMm: 0.6 })));
    refusal(() => addRib(kernel, bracket(kernel), rib({ a: { x: 10, y: 0.5, z: 4 }, b: { x: 40, y: 0.5, z: 4 }, thicknessMm: 4 })));
    expect(liveSolidCount()).toBe(before);
  });
});
