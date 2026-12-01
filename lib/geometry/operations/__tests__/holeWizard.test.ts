/**
 * Hole wizard: the hole passes a pin of the nominal diameter, removes the
 * analytic volume, and is refused where it would damage the part.
 */

import { describe, expect, it } from "vitest";
import { getGeometryKernel, liveSolidCount, type Solid } from "../../kernel";
import {
  CLEARANCE_DIAMETER_MM,
  COUNTERBORE_DIAMETER_MM,
  COUNTERSINK_DIAMETER_MM,
  drillHoleConsuming,
  HOLE_SIZES,
  resolveHoleDimensions,
  type HoleSpec,
} from "../holeWizard";
import { circumscribedRadius, MECH_SETTINGS, MechRefusal, segmentsForSagitta } from "../mechCommon";

const spec = (over: Partial<HoleSpec> = {}): HoleSpec => ({
  holeType: "through",
  size: "M4",
  customDiameterMm: 5,
  depthMm: 5,
  insertDiameterMm: 5.6,
  insertLengthMm: 8.1,
  allowanceMm: 0.1,
  ...over,
});

const TOP = { point: { x: 0, y: 0, z: 10 }, normal: { x: 0, y: 0, z: 1 }, u: 0, v: 0 };

/** Largest pin that passes the hole at height z: twice the distance from the axis to the nearest flat. */
function inscribedDiameter(solid: Solid, z: number, cx = 0, cy = 0): number {
  let nearest = Infinity;
  for (const polygon of solid.slicePolygons(z)) {
    // The hole outline is the polygon around the axis, not the outer one.
    const radius = Math.hypot(polygon[0][0] - cx, polygon[0][1] - cy);
    if (radius > 12) continue;
    for (let i = 0; i < polygon.length; i++) {
      const [ax, ay] = polygon[i];
      const [bx, by] = polygon[(i + 1) % polygon.length];
      const dx = bx - ax;
      const dy = by - ay;
      const t = Math.max(0, Math.min(1, ((cx - ax) * dx + (cy - ay) * dy) / (dx * dx + dy * dy)));
      nearest = Math.min(nearest, Math.hypot(cx - (ax + t * dx), cy - (ay + t * dy)));
    }
  }
  return nearest * 2;
}

function refusalCode(run: () => unknown): string {
  try {
    run();
  } catch (err) {
    if (err instanceof MechRefusal) return err.code;
    throw err;
  }
  return "accepted";
}

describe("hole wizard: tables", () => {
  it("uses ISO 273 medium clearance holes", () => {
    expect(HOLE_SIZES.map((size) => CLEARANCE_DIAMETER_MM[size])).toEqual([2.4, 2.9, 3.4, 4.5, 5.5, 6.6, 9.0]);
    expect(COUNTERBORE_DIAMETER_MM.M5).toBe(10);
    expect(COUNTERSINK_DIAMETER_MM.M6).toBe(13.44);
  });

  it("summarises a counterbored M4 as the interface document shows it", () => {
    const dims = resolveHoleDimensions(spec({ holeType: "counterbore", depthMm: 0 }));
    expect(dims.summaryHe).toBe("M4 עם שקע: חור Ø4.5 דרך הכול, שקע Ø8.0 בעומק 4.4 מ״מ");
  });

  it("makes an insert hole 0.1 mm wider and 1 mm deeper than the insert", () => {
    const dims = resolveHoleDimensions(spec({ holeType: "insert" }));
    expect(dims.diameterMm).toBeCloseTo(5.7, 9);
    expect(dims.depthMm).toBeCloseTo(9.1, 9);
  });

  it("refuses a counterbore the table does not cover", () => {
    expect(refusalCode(() => resolveHoleDimensions(spec({ holeType: "counterbore", size: "M2" })))).toBe("hole/no-table");
  });

  it("keeps the polygon within the sagitta of the circle", () => {
    for (const size of HOLE_SIZES) {
      const r = CLEARANCE_DIAMETER_MM[size] / 2;
      const n = segmentsForSagitta(r, MECH_SETTINGS.sagittaMm);
      expect(circumscribedRadius(r, n, 0) - r).toBeLessThanOrEqual(MECH_SETTINGS.sagittaMm + 1e-9);
    }
  });
});

describe("hole wizard: geometry", () => {
  it("a pin of the nominal diameter passes every through hole", async () => {
    const kernel = await getGeometryKernel();
    for (const size of HOLE_SIZES) {
      const block = kernel.box(40, 40, 20, true);
      const outcome = drillHoleConsuming(kernel, block, spec({ size }), TOP);
      const nominal = CLEARANCE_DIAMETER_MM[size];
      for (const z of [-9, 0, 9]) {
        const pin = inscribedDiameter(outcome.solid, z);
        expect(pin).toBeGreaterThanOrEqual(nominal);
        // ...and it is not oversized by more than the sagitta allows.
        expect(pin).toBeLessThan(nominal + 0.01);
      }
      outcome.solid.dispose();
    }
  });

  it("removes the analytic volume: through, blind, counterbore, countersink, insert", async () => {
    const kernel = await getGeometryKernel();
    const removed = (over: Partial<HoleSpec>) => {
      const outcome = drillHoleConsuming(kernel, kernel.box(40, 40, 20, true), spec(over), TOP);
      const volume = outcome.volumeBeforeMm3 - outcome.volumeAfterMm3;
      outcome.solid.dispose();
      return volume;
    };
    const cyl = (d: number, h: number) => (Math.PI * d * d * h) / 4;
    const within = (actual: number, expected: number) => {
      expect(Math.abs(actual - expected) / expected).toBeLessThan(0.005);
    };
    within(removed({}), cyl(4.5, 20));
    within(removed({ holeType: "blind", depthMm: 7 }), cyl(4.5, 7));
    within(removed({ holeType: "counterbore", depthMm: 0 }), cyl(4.5, 20) + cyl(8, 4.4) - cyl(4.5, 4.4));
    // Cone frustum from Ø8.96 at the surface to Ø4.5, 2.23 mm deep.
    const h = (8.96 - 4.5) / 2;
    const frustum = (Math.PI * h * (4.48 ** 2 + 4.48 * 2.25 + 2.25 ** 2)) / 3;
    within(removed({ holeType: "countersink", depthMm: 0 }), cyl(4.5, 20) + frustum - cyl(4.5, h));
    within(removed({ holeType: "insert" }), cyl(5.7, 9.1));
    within(removed({ size: "custom", customDiameterMm: 12 }), cyl(12, 20));
  });

  it("applies the two offsets along the face's own axes", async () => {
    const kernel = await getGeometryKernel();
    const outcome = drillHoleConsuming(kernel, kernel.box(40, 40, 20, true), spec(), { ...TOP, u: 8, v: -5 });
    expect(outcome.center.x).toBeCloseTo(8, 6);
    expect(outcome.center.y).toBeCloseTo(-5, 6);
    expect(inscribedDiameter(outcome.solid, 0, 8, -5)).toBeGreaterThanOrEqual(4.5);
    outcome.solid.dispose();
  });

  it("drills perpendicular to a side face", async () => {
    const kernel = await getGeometryKernel();
    const outcome = drillHoleConsuming(kernel, kernel.box(40, 40, 20, true), spec({ holeType: "blind", depthMm: 6 }), {
      point: { x: 20, y: 0, z: 0 },
      normal: { x: 1, y: 0, z: 0 },
      u: 0,
      v: 0,
    });
    const removed = outcome.volumeBeforeMm3 - outcome.volumeAfterMm3;
    expect(Math.abs(removed - (Math.PI * 4.5 * 4.5 * 6) / 4) / removed).toBeLessThan(0.005);
    outcome.solid.dispose();
  });

  it("goes through both walls of a hollow box", async () => {
    const kernel = await getGeometryKernel();
    const box = kernel.box(40, 40, 20, true).subtract(kernel.box(36, 36, 16, true));
    const outcome = drillHoleConsuming(kernel, box, spec(), TOP);
    const removed = outcome.volumeBeforeMm3 - outcome.volumeAfterMm3;
    expect(Math.abs(removed - (Math.PI * 4.5 * 4.5 * 4) / 4) / removed).toBeLessThan(0.005);
    outcome.solid.dispose();
  });

  it("accepts a through hole that leaves through a slanted face", async () => {
    const kernel = await getGeometryKernel();
    // A block whose underside is cut at 30 degrees.
    const wedge = kernel.box(40, 40, 30, true).trimByPlane(Math.sin(Math.PI / 6), 0, Math.cos(Math.PI / 6), -5);
    const outcome = drillHoleConsuming(kernel, wedge, spec(), { ...TOP, point: { x: 0, y: 0, z: 15 } });
    expect(outcome.volumeAfterMm3).toBeLessThan(outcome.volumeBeforeMm3);
    outcome.solid.dispose();
  });
});

describe("hole wizard: refusals", () => {
  it("refuses a counterbore deeper than the plate, and warns when the seat is thin", async () => {
    const kernel = await getGeometryKernel();
    const before = liveSolidCount();
    // M4 counterbore is 4.4 mm deep: a 4 mm plate has no seat left at all.
    const thin = { point: { x: 0, y: 0, z: 2 }, normal: { x: 0, y: 0, z: 1 }, u: 0, v: 0 };
    expect(refusalCode(() => drillHoleConsuming(kernel, kernel.box(40, 40, 4, true), spec({ holeType: "counterbore", depthMm: 0 }), thin))).toBe(
      "hole/no-seat"
    );
    expect(liveSolidCount()).toBe(before);
    // A 5 mm plate leaves 0.6 mm under the head: built, with a warning.
    const five = { ...thin, point: { x: 0, y: 0, z: 2.5 } };
    const outcome = drillHoleConsuming(kernel, kernel.box(40, 40, 5, true), spec({ holeType: "counterbore", depthMm: 0 }), five);
    expect(outcome.warningsHe.join(" ")).toContain("0.6");
    outcome.solid.dispose();
    // A thick plate: no warning.
    const thick = drillHoleConsuming(kernel, kernel.box(40, 40, 20, true), spec({ holeType: "counterbore", depthMm: 0 }), TOP);
    expect(thick.warningsHe).toEqual([]);
    thick.solid.dispose();
  });

  it("fails when the picked point is no longer on the body", async () => {
    const kernel = await getGeometryKernel();
    const before = liveSolidCount();
    const code = refusalCode(() =>
      drillHoleConsuming(kernel, kernel.box(40, 40, 20, true), spec(), { ...TOP, point: { x: 0, y: 0, z: 14 } })
    );
    expect(code).toBe("pick/miss");
    expect(liveSolidCount()).toBe(before);
  });

  it("fails when the face has turned by more than one degree", async () => {
    const kernel = await getGeometryKernel();
    const tilted = (deg: number) =>
      refusalCode(() => {
        const outcome = drillHoleConsuming(kernel, kernel.box(40, 40, 20, true).rotate(deg, 0, 0).translate(0, 0, 0), spec(), {
          ...TOP,
          point: { x: 0, y: 0, z: 10 / Math.cos((deg * Math.PI) / 180) },
        });
        outcome.solid.dispose();
      });
    expect(tilted(0.5)).toBe("accepted");
    expect(tilted(2)).toBe("pick/turned");
  });

  it("refuses a curved face", async () => {
    const kernel = await getGeometryKernel();
    const code = refusalCode(() =>
      drillHoleConsuming(kernel, kernel.sphere(20, 96), spec(), { ...TOP, point: { x: 0, y: 0, z: 20 } })
    );
    expect(["hole/not-planar", "pick/turned", "pick/miss"]).toContain(code);
    expect(code).not.toBe("accepted");
  });

  it("refuses a mouth that hangs over the edge of the face", async () => {
    const kernel = await getGeometryKernel();
    expect(
      refusalCode(() => drillHoleConsuming(kernel, kernel.box(40, 40, 20, true), spec(), { ...TOP, u: 19, v: 0 }))
    ).toBe("hole/off-face");
  });

  it("refuses a hole that leaves less than the minimum wall", async () => {
    const kernel = await getGeometryKernel();
    // Axis 2.75 mm from the side: 0.5 mm of wall beside a 4.5 mm hole.
    try {
      drillHoleConsuming(kernel, kernel.box(40, 40, 20, true), spec(), { ...TOP, u: 17.25, v: 0 });
      throw new Error("accepted");
    } catch (err) {
      expect(err).toBeInstanceOf(MechRefusal);
      const refusal = err as MechRefusal;
      expect(refusal.code).toBe("hole/thin-wall");
      expect(refusal.whyHe).toContain("נשארים 0.5 מ״מ");
    }
  });

  it("blocks a through hole that breaks out of a side wall lower down", async () => {
    const kernel = await getGeometryKernel();
    // A T: a wide 6 mm plate on a narrow stem. The hole starts well inside
    // the plate, but its axis runs down the side of the stem.
    const tee = () => kernel.box(40, 40, 6, true).translate(0, 0, 17).union(kernel.box(10, 40, 14, false).translate(-5, -20, 0));
    const place = { point: { x: 0, y: 0, z: 20 }, normal: { x: 0, y: 0, z: 1 }, u: 5, v: 0 };
    try {
      drillHoleConsuming(kernel, tee(), spec(), place);
      throw new Error("accepted");
    } catch (err) {
      expect(err).toBeInstanceOf(MechRefusal);
      expect((err as MechRefusal).code).toBe("hole/breakout");
      // The way out that is offered: a fixed depth that stays in the plate.
      const patch = (err as MechRefusal).fixes.find((fix) => fix.patch)?.patch;
      expect(patch?.holeType).toBe("blind");
    }
    // The same place as a blind hole inside the plate is fine...
    const blind = drillHoleConsuming(kernel, tee(), spec({ holeType: "blind", depthMm: 4 }), place);
    blind.solid.dispose();
    // ...and a through hole clear of the stem is fine too.
    const clear = drillHoleConsuming(kernel, tee(), spec(), { ...place, u: 12 });
    clear.solid.dispose();
  });

  it("refuses an insert without enough material around it", async () => {
    const kernel = await getGeometryKernel();
    try {
      drillHoleConsuming(kernel, kernel.box(40, 40, 20, true), spec({ holeType: "insert" }), { ...TOP, u: 16.25 });
      throw new Error("accepted");
    } catch (err) {
      expect((err as MechRefusal).code).toBe("hole/thin-wall");
      expect((err as MechRefusal).whyHe).toContain("נדרשת דופן של 1.6 מ״מ, ויש 0.9");
    }
  });

  it("does not leak kernel handles, accepted or refused", async () => {
    const kernel = await getGeometryKernel();
    const before = liveSolidCount();
    drillHoleConsuming(kernel, kernel.box(40, 40, 20, true), spec({ holeType: "countersink", depthMm: 0 }), TOP).solid.dispose();
    refusalCode(() => drillHoleConsuming(kernel, kernel.box(40, 40, 20, true), spec(), { ...TOP, u: 17.25 }));
    expect(liveSolidCount()).toBe(before);
  });
});
