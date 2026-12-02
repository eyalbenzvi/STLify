import { describe, expect, it } from "vitest";
import { DEFAULT_NEST_SETTINGS, getMjfMachine, type MjfNestSettings } from "@/lib/mjf/profiles";
import { boxMesh, mergeMeshes } from "@/lib/testing/meshFixtures";
import { Container } from "../container";
import { editBuild, nestBuilds } from "../engine";
import { ORIENTATIONS, allowedOrientations, rotateMesh } from "../orientations";
import { buildPartMask } from "../partMask";
import type { BuildResult, NestPart, Placement } from "../types";
import { surfaceSamples } from "../verify";

const machine = getMjfMachine("hpJetFusion5620");
const settings = (patch: Partial<MjfNestSettings> = {}): MjfNestSettings => ({
  ...DEFAULT_NEST_SETTINGS,
  voxelMm: 4,
  timeBudgetSec: 0,
  ...patch,
});

function part(id: string, size: [number, number, number], patch: Partial<NestPart> = {}): NestPart {
  return {
    id,
    name: id,
    mesh: boxMesh(...size),
    quantity: 1,
    mandatory: false,
    priority: 3,
    orientation: "free",
    ...patch,
  };
}

/** Axis-aligned gap between two placed boxes (0 when they overlap). */
function boxGap(a: Placement, b: Placement): number {
  let sq = 0;
  for (let ax = 0; ax < 3; ax++) {
    const d = Math.max(a.boundsMm.min[ax] - b.boundsMm.max[ax], b.boundsMm.min[ax] - a.boundsMm.max[ax], 0);
    sq += d * d;
  }
  return Math.sqrt(sq);
}

function expectInsideChamber(build: BuildResult, s: MjfNestSettings): void {
  const v = machine.buildVolumeMm;
  for (const p of build.placements) {
    expect(p.boundsMm.min[0]).toBeGreaterThanOrEqual(s.marginSideMm - 1e-6);
    expect(p.boundsMm.min[1]).toBeGreaterThanOrEqual(s.marginSideMm - 1e-6);
    expect(p.boundsMm.min[2]).toBeGreaterThanOrEqual(s.marginBottomMm - 1e-6);
    expect(p.boundsMm.max[0]).toBeLessThanOrEqual(v.x - s.marginSideMm + 1e-6);
    expect(p.boundsMm.max[1]).toBeLessThanOrEqual(v.y - s.marginSideMm + 1e-6);
    expect(p.boundsMm.max[2]).toBeLessThanOrEqual(v.z - s.marginTopMm + 1e-6);
  }
}

describe("orientations", () => {
  it("has 24 distinct proper rotations with identity first", () => {
    expect(ORIENTATIONS).toHaveLength(24);
    expect(new Set(ORIENTATIONS.map((m) => m.join(","))).size).toBe(24);
    expect(ORIENTATIONS[0]).toEqual([1, 0, 0, 0, 1, 0, 0, 0, 1]);
    for (const m of ORIENTATIONS) {
      const det =
        m[0] * (m[4] * m[8] - m[5] * m[7]) - m[1] * (m[3] * m[8] - m[5] * m[6]) + m[2] * (m[3] * m[7] - m[4] * m[6]);
      expect(det).toBe(1);
    }
  });

  it("restricts by mode", () => {
    const size = { x: 100, y: 20, z: 5 };
    expect(allowedOrientations("locked", size)).toEqual([0]);
    expect(allowedOrientations("zOnly", size)).toEqual([0, 1, 2, 3]);
    expect(allowedOrientations("free", size)).toHaveLength(24);
    const flat = allowedOrientations("flat", size);
    const upright = allowedOrientations("upright", size);
    expect(flat).toHaveLength(8);
    expect(upright).toHaveLength(8);
    const rotated = rotateMesh(boxMesh(100, 20, 5), ORIENTATIONS[upright[0]]);
    let minZ = Infinity, maxZ = -Infinity;
    for (let i = 2; i < rotated.positions.length; i += 3) {
      minZ = Math.min(minZ, rotated.positions[i]);
      maxZ = Math.max(maxZ, rotated.positions[i]);
    }
    expect(maxZ - minZ).toBeCloseTo(100, 4);
  });
});

describe("part mask and container", () => {
  it("sees a wall thinner than a voxel", () => {
    const mask = buildPartMask(boxMesh(40, 40, 0.6), { voxelMm: 2, spacingMm: 4, volumeMm3: 960 });
    expect(mask.body.count).toBeGreaterThanOrEqual(400);
    expect(mask.halo.count).toBeGreaterThan(mask.body.count);
  });

  it("detects overlap at arbitrary bit offsets", () => {
    const mask = buildPartMask(boxMesh(20, 20, 20), { voxelMm: 2, spacingMm: 0, volumeMm3: 8000 });
    const c = new Container(120, 40, 40, 6);
    c.stamp(mask.body, 37, 5, 5);
    expect(c.collides(mask.body, 37, 5, 5)).toBe(true);
    expect(c.collides(mask.body, 30, 5, 5)).toBe(true);
    expect(c.collides(mask.body, 46, 5, 5)).toBe(true);
    expect(c.collides(mask.body, 47, 5, 5)).toBe(false);
    expect(c.collides(mask.body, 27, 5, 5)).toBe(false);
    expect(c.collides(mask.body, 37, 15, 5)).toBe(false);
  });
});

describe("surfaceSamples", () => {
  it("terminates and stays in budget on a mesh denser than the budget", () => {
    // 40,000 loose vertices: more than the sample budget before any
    // triangle is subdivided. This used to loop forever.
    const n = 40_000;
    const positions = new Float32Array(n * 3);
    for (let i = 0; i < positions.length; i++) positions[i] = (i * 7919) % 97;
    const indices = new Uint32Array(n - (n % 3));
    for (let i = 0; i < indices.length; i++) indices[i] = i;
    const samples = surfaceSamples({ positions, indices }, 2.5);
    expect(samples.length / 3).toBeLessThanOrEqual(30_000);
    expect(samples.length).toBeGreaterThan(0);
  });

  it("subdivides large triangles of a coarse mesh", () => {
    const samples = surfaceSamples(boxMesh(100, 100, 100), 5);
    expect(samples.length / 3).toBeGreaterThan(1000);
    expect(samples.length / 3).toBeLessThanOrEqual(30_000);
  });
});

describe("nestBuilds", () => {
  it("places every copy, inside the chamber, with the spacing kept", async () => {
    const s = settings();
    const result = await nestBuilds([part("a", [40, 30, 20], { quantity: 12 })], machine, s, {}, { maxIterations: 1 });
    expect(result.placed).toBe(12);
    expect(result.builds).toHaveLength(1);
    const build = result.builds[0];
    expectInsideChamber(build, s);
    expect(build.spacingViolations).toHaveLength(0);
    for (let i = 0; i < build.placements.length; i++) {
      for (let j = i + 1; j < build.placements.length; j++) {
        expect(boxGap(build.placements[i], build.placements[j])).toBeGreaterThanOrEqual(s.spacingMm - 1e-6);
      }
    }
  });

  it("fills the floor before stacking", async () => {
    const result = await nestBuilds([part("a", [50, 50, 10], { quantity: 6 })], machine, settings({ autoOrientation: "density" }), {}, { maxIterations: 1 });
    const build = result.builds[0];
    expect(build.heightMm).toBeLessThan(25);
  });

  describe("automatic orientation for print quality", () => {
    const up = (p: Placement): number[] => [p.rotation[6], p.rotation[7], p.rotation[8]];

    it("leans a flat part a little out of XY, about its long side", async () => {
      // A 120 × 60 × 6 plate, modelled standing on its edge on purpose.
      const result = await nestBuilds([part("plate", [120, 6, 60], { quantity: 4 })], machine, settings(), {}, { maxIterations: 1 });
      expect(result.placed).toBe(4);
      for (const p of result.builds[0].placements) {
        expect(p.tilted).toBe(true);
        expect(p.diagonal).toBeUndefined();
        // The thin dimension (the part's Y) is 15° off vertical...
        expect(Math.abs(up(p)[1])).toBeCloseTo(Math.cos((15 * Math.PI) / 180), 4);
        // ...the long dimension (the part's X) lies exactly in the XY plane...
        expect(up(p)[0]).toBeCloseTo(0, 6);
        // ...and the build is as tall as the lean makes it, not 60 or 120.
        const h = p.boundsMm.max[2] - p.boundsMm.min[2];
        expect(h).toBeCloseTo(6 * Math.cos((15 * Math.PI) / 180) + 60 * Math.sin((15 * Math.PI) / 180), 1);
      }
      expect(result.builds[0].spacingViolations).toHaveLength(0);
    });

    it("follows the tilt setting, and a tilt of zero lays the part flat", async () => {
      const lean = await nestBuilds([part("plate", [120, 60, 6])], machine, settings({ tiltDeg: 8 }), {}, { maxIterations: 1 });
      expect(Math.abs(up(lean.builds[0].placements[0])[2])).toBeCloseTo(Math.cos((8 * Math.PI) / 180), 4);
      const level = await nestBuilds([part("plate", [120, 6, 60])], machine, settings({ tiltDeg: 0 }), {}, { maxIterations: 1 });
      const p = level.builds[0].placements[0];
      expect(p.tilted).toBeUndefined();
      expect(p.boundsMm.max[2] - p.boundsMm.min[2]).toBeCloseTo(6, 3);
    });

    it("keeps the longest dimension of a part that is not flat out of Z", async () => {
      // A 200 × 40 × 40 bar loaded standing up.
      const result = await nestBuilds([part("bar", [40, 40, 200], { quantity: 6 })], machine, settings(), {}, { maxIterations: 1 });
      expect(result.placed).toBe(6);
      for (const p of result.builds[0].placements) {
        expect(p.tilted).toBeUndefined();
        expect(p.boundsMm.max[2] - p.boundsMm.min[2]).toBeCloseTo(40, 3);
      }
    });

    it("leaves the operator's own instruction alone", async () => {
      for (const patch of [{ orientation: "locked" as const }, { orientation: "flat" as const }, { orientation: "upright" as const }, { keepOrientation: true }]) {
        const result = await nestBuilds([part("plate", [120, 6, 60], patch)], machine, settings(), {}, { maxIterations: 1 });
        expect(result.builds[0].placements[0].tilted, JSON.stringify(patch)).toBeUndefined();
      }
      const locked = await nestBuilds([part("plate", [120, 6, 60], { orientation: "locked" })], machine, settings(), {}, { maxIterations: 1 });
      expect(locked.builds[0].placements[0].boundsMm.max[2] - locked.builds[0].placements[0].boundsMm.min[2]).toBeCloseTo(60, 3);
    });

    it("packs for density alone when asked to", async () => {
      const result = await nestBuilds([part("plate", [120, 6, 60], { quantity: 4 })], machine, settings({ autoOrientation: "density" }), {}, { maxIterations: 1 });
      expect(result.builds[0].placements.every((p) => !p.tilted)).toBe(true);
    });

    it("lays a flat part level when there is no height for the lean", async () => {
      // Leaning, the sheet stands 76 mm tall; the build is limited to 40.
      const result = await nestBuilds([part("sheet", [360, 270, 6])], machine, settings({ maxBuildHeightMm: 40 }), {}, { maxIterations: 1 });
      expect(result.placed).toBe(1);
      const p = result.builds[0].placements[0];
      expect(p.tilted).toBeUndefined();
      expect(p.boundsMm.max[2] - p.boundsMm.min[2]).toBeCloseTo(6, 3);
    });

    it("keeps the lean through a manual edit of the build", async () => {
      const parts = [part("plate", [120, 6, 60], { quantity: 2 })];
      const s = settings();
      const result = await nestBuilds(parts, machine, s, {}, { maxIterations: 1 });
      const edited = await editBuild(parts, machine, s, result.builds[0], { mode: "remove", remove: [] });
      expect(edited.build.placements.every((p) => p.tilted)).toBe(true);
      expect(edited.build.placements.map((p) => p.boundsMm)).toEqual(result.builds[0].placements.map((p) => p.boundsMm));
    });
  });

  it("is deterministic", async () => {
    const parts = [part("a", [40, 30, 20], { quantity: 8 }), part("b", [15, 15, 60], { quantity: 10 })];
    const one = await nestBuilds(parts, machine, settings(), {}, { maxIterations: 3 });
    const two = await nestBuilds(parts, machine, settings(), {}, { maxIterations: 3 });
    expect(JSON.stringify(one.builds.map((b) => b.placements))).toBe(JSON.stringify(two.builds.map((b) => b.placements)));
  });

  it("honours orientation modes", async () => {
    const locked = await nestBuilds([part("a", [100, 20, 5], { orientation: "locked", quantity: 3 })], machine, settings(), {}, { maxIterations: 1 });
    for (const p of locked.builds[0].placements) expect(p.orientationIndex).toBe(0);
    const upright = await nestBuilds([part("a", [100, 20, 5], { orientation: "upright", quantity: 3 })], machine, settings(), {}, { maxIterations: 1 });
    for (const p of upright.builds[0].placements) {
      expect(p.boundsMm.max[2] - p.boundsMm.min[2]).toBeCloseTo(100, 3);
    }
  });

  it("reports a part that cannot fit, and one blocked only by its orientation", async () => {
    const result = await nestBuilds(
      [part("huge", [500, 500, 500]), part("tall", [20, 20, 330], { orientation: "flat" }), part("ok", [20, 20, 20])],
      machine,
      // "flat" forces the 330 mm axis horizontal: it fits X (370 usable) but
      // this test narrows the chamber so only standing up would work.
      settings({ marginSideMm: 40 }),
      {},
      { maxIterations: 1 }
    );
    const reasons = Object.fromEntries(result.unplaced.map((u) => [u.partId, u.reason]));
    expect(reasons.huge).toBe("tooLarge");
    expect(reasons.tall).toBe("orientation");
    expect(result.placed).toBe(1);
  });

  it("stops at the density cap and opens another build", async () => {
    // Each block is 1.5% of the chamber; a 4% cap allows two per build.
    const s = settings({ maxDensityPct: 4 });
    const result = await nestBuilds([part("a", [100, 100, 61.5], { quantity: 5 })], machine, s, {}, { maxIterations: 1 });
    expect(result.placed).toBe(5);
    expect(result.builds.length).toBe(3);
    for (const b of result.builds) expect(b.densityPct).toBeLessThanOrEqual(4 + 1e-6);
    // The cap, not the chamber, is what opened the extra builds.
    expect(result.builds.map((b) => b.closedBy)).toEqual(["density", "density", null]);
  });

  it("fills one build when there is no cap, and blames the chamber when it overflows", async () => {
    const roomy = await nestBuilds([part("a", [100, 100, 61.5], { quantity: 5 })], machine, settings({ maxDensityPct: 100 }), {}, { maxIterations: 1 });
    expect(roomy.builds).toHaveLength(1);
    expect(roomy.builds[0].closedBy).toBeNull();
    // 300 mm cubes: one per build, whatever the cap says.
    const full = await nestBuilds([part("big", [300, 270, 300], { quantity: 2, orientation: "locked" })], machine, settings({ maxDensityPct: 100 }), {}, { maxIterations: 1 });
    expect(full.builds).toHaveLength(2);
    expect(full.builds[0].closedBy).toBe("space");
  });

  it("never opens a build for filler parts alone", async () => {
    // One block per build at this cap; the filler copies that do not fit
    // build 1 must not create builds 2 and 3.
    const s = settings({ maxDensityPct: 2 });
    const result = await nestBuilds(
      [part("order", [100, 100, 61.5], { priority: 3 }), part("stock", [100, 100, 61.5], { quantity: 2, priority: 1 })],
      machine,
      s,
      {},
      { maxIterations: 1 }
    );
    expect(result.builds).toHaveLength(1);
    expect(result.builds[0].placements.map((p) => p.partId)).toEqual(["order"]);
    expect(result.unplaced).toEqual([
      { partId: "stock", count: 2, reason: "filler", reasonHe: "חלק מילוי: לא נפתחת עוגה חדשה בשבילו" },
    ]);
  });

  it("plans only the next build when asked, and says the rest is queued", async () => {
    const result = await nestBuilds(
      [part("big", [300, 270, 300], { quantity: 3, orientation: "locked" })],
      machine,
      settings(),
      {},
      { maxIterations: 1, maxBuilds: 1 }
    );
    expect(result.builds).toHaveLength(1);
    expect(result.unplaced[0]).toMatchObject({ partId: "big", count: 2, reason: "nextBuild" });
  });

  it("puts mandatory and high-priority parts in the first build", async () => {
    const s = settings({ maxDensityPct: 4 });
    const result = await nestBuilds(
      [
        part("filler", [100, 100, 61.5], { quantity: 3, priority: 1 }),
        part("urgent", [100, 100, 61.5], { priority: 5 }),
        part("must", [100, 100, 61.5], { mandatory: true, priority: 1 }),
      ],
      machine,
      s,
      {},
      { maxIterations: 1 }
    );
    const first = result.builds[0].placements.map((p) => p.partId).sort();
    expect(first).toEqual(["must", "urgent"]);
  });

  it("does not let small urgent parts shut larger parts out of the build", async () => {
    // Laid down first, the urgent cubes carpet the floor and the fourth slab
    // no longer fits under the ceiling; the chamber holds everything when
    // the slabs go down first and the cubes fill the strip beside them.
    const result = await nestBuilds(
      [
        part("slab", [300, 270, 80], { quantity: 4, orientation: "locked" }),
        part("cube", [20, 20, 20], { quantity: 100, priority: 5 }),
      ],
      machine,
      settings(),
      {},
      { maxIterations: 1 }
    );
    expect(result.builds).toHaveLength(1);
    expect(result.placed).toBe(104);
    expect(result.builds[0].spacingViolations).toHaveLength(0);
  });

  it("stops searching as soon as every part is placed", async () => {
    const result = await nestBuilds(
      [part("a", [60, 40, 20], { quantity: 12 }), part("b", [30, 30, 30], { quantity: 20 })],
      machine,
      settings({ timeBudgetSec: 60 })
    );
    expect(result.placed).toBe(32);
    expect(result.builds).toHaveLength(1);
    expect(result.iterations).toBe(1);
  });

  it("still gives a higher rank the place when not everything fits", async () => {
    const result = await nestBuilds(
      [
        part("slab", [300, 270, 80], { quantity: 6, orientation: "locked" }),
        part("must", [300, 270, 80], { quantity: 2, mandatory: true, orientation: "locked" }),
      ],
      machine,
      settings(),
      {},
      { maxIterations: 1 }
    );
    const first = result.builds[0].placements.filter((p) => p.partId === "must");
    expect(first).toHaveLength(2);
  });

  it("keeps one orientation across copies when asked", async () => {
    const result = await nestBuilds(
      [part("a", [60, 25, 10], { quantity: 20, sameOrientation: true })],
      machine,
      settings(),
      {},
      { maxIterations: 1 }
    );
    const used = new Set(result.builds.flatMap((b) => b.placements.map((p) => p.orientationIndex)));
    expect(used.size).toBe(1);
  });

  it("gives a massive part its wider clearance from both sides", async () => {
    const s = settings({ voxelMm: 2 });
    const result = await nestBuilds(
      [part("big", [60, 60, 40], { maxThicknessMm: 40 }), part("small", [20, 20, 20], { quantity: 30 })],
      machine,
      s,
      {},
      { maxIterations: 1 }
    );
    const build = result.builds[0];
    const big = build.placements.find((p) => p.partId === "big") as Placement;
    for (const p of build.placements) {
      if (p.partId === "big") continue;
      expect(boxGap(big, p)).toBeGreaterThanOrEqual(s.massiveSpacingMm - 1e-6);
    }
  });

  it("nests a small part inside a ring only when allowed", async () => {
    // A square ring lying flat: 100 mm outside, 70 mm hole, built from four
    // wall blocks so the hole really is empty.
    const ring = mergeMeshes([
      boxMesh(15, 100, 10),
      boxMesh(15, 100, 10, [85, 0, 0]),
      boxMesh(70, 15, 10, [15, 0, 0]),
      boxMesh(70, 15, 10, [15, 85, 0]),
    ]);
    const parts = [
      part("ring", [0, 0, 0], { mesh: ring, orientation: "locked", volumeMm3: (100 * 100 - 70 * 70) * 10 }),
      part("plug", [30, 30, 10], { orientation: "locked" }),
    ];
    // A chamber only just larger than the ring: the plug fits nowhere but
    // inside it, and there is no headroom to stack it on top.
    const tight = { ...machine, buildVolumeMm: { x: 110, y: 110, z: 30 } };
    const inside = (r: Awaited<ReturnType<typeof nestBuilds>>): boolean => {
      const ringP = r.builds[0].placements.find((p) => p.partId === "ring") as Placement;
      const plug = r.builds[0].placements.find((p) => p.partId === "plug");
      return (
        !!plug &&
        plug.boundsMm.min[0] > ringP.boundsMm.min[0] && plug.boundsMm.max[0] < ringP.boundsMm.max[0] &&
        plug.boundsMm.min[1] > ringP.boundsMm.min[1] && plug.boundsMm.max[1] < ringP.boundsMm.max[1] &&
        plug.boundsMm.min[2] < ringP.boundsMm.max[2]
      );
    };
    const allowed = await nestBuilds(parts, tight, settings({ voxelMm: 2, maxDensityPct: 100 }), {}, { maxIterations: 1, maxBuilds: 1 });
    expect(allowed.placed).toBe(2);
    expect(inside(allowed)).toBe(true);
    expect(allowed.builds[0].spacingViolations).toHaveLength(0);
    // Sitting in an open hole, the plug lifts straight out: not interlocked.
    expect(allowed.builds[0].interlocked).toHaveLength(0);
    const forbidden = await nestBuilds(parts, tight, settings({ voxelMm: 2, maxDensityPct: 100, allowNestingInside: false }), {}, { maxIterations: 1, maxBuilds: 1 });
    expect(forbidden.placed).toBe(1);
    expect(forbidden.unplaced[0].partId).toBe("plug");
  });

  it("flags a part sealed inside another part's cavity", async () => {
    // A box with one small window: the ball inside can never come out.
    const shell = mergeMeshes([
      boxMesh(60, 60, 4),
      boxMesh(60, 60, 4, [0, 0, 56]),
      boxMesh(4, 60, 52, [0, 0, 4]),
      boxMesh(4, 60, 52, [56, 0, 4]),
      boxMesh(52, 4, 52, [4, 0, 4]),
      boxMesh(52, 4, 52, [4, 56, 4]),
    ]);
    const tight = { ...machine, buildVolumeMm: { x: 70, y: 70, z: 70 } };
    const result = await nestBuilds(
      [
        part("shell", [0, 0, 0], { mesh: shell, orientation: "locked", volumeMm3: 60 ** 3 - 52 ** 3 }),
        part("ball", [16, 16, 16], { orientation: "locked" }),
      ],
      tight,
      settings({ voxelMm: 2, maxDensityPct: 100 }),
      {},
      { maxIterations: 1, maxBuilds: 1 }
    );
    // The ball is not left sealed in: with nowhere else to go in this
    // chamber it waits for the next build, and nothing is reported locked.
    expect(result.placed).toBe(1);
    expect(result.builds[0].placements.map((p) => p.partId)).toEqual(["shell"]);
    expect(result.builds[0].interlocked).toHaveLength(0);
    expect(result.unplaced).toEqual([{ partId: "ball", count: 1, reason: "nextBuild", reasonHe: "נשאר בתור לעוגה הבאה" }]);
    // With a second build allowed, it goes there.
    const two = await nestBuilds(
      [
        part("shell", [0, 0, 0], { mesh: shell, orientation: "locked", volumeMm3: 60 ** 3 - 52 ** 3 }),
        part("ball", [16, 16, 16], { orientation: "locked" }),
      ],
      tight,
      settings({ voxelMm: 2, maxDensityPct: 100 }),
      {},
      { maxIterations: 1 }
    );
    expect(two.placed).toBe(2);
    expect(two.builds).toHaveLength(2);
  });

  it("reports the layer area profile and both density figures", async () => {
    const result = await nestBuilds([part("a", [100, 100, 20], { orientation: "locked" })], machine, settings(), {}, { maxIterations: 1 });
    const b = result.builds[0];
    expect(b.fusedVolumeMm3).toBeCloseTo(200000, -2);
    let sum = 0;
    for (const a of b.layerAreaMm2) sum += a * b.layerStepMm;
    expect(sum).toBeCloseTo(200000, -3);
    expect(b.densityOfUsedHeightPct).toBeGreaterThan(b.densityPct);
  });

  it("stops when asked and keeps what it has", async () => {
    let calls = 0;
    const result = await nestBuilds(
      [part("a", [30, 30, 30], { quantity: 400 })],
      machine,
      settings(),
      { shouldStop: () => ++calls > 40 },
      { maxIterations: 5 }
    );
    expect(result.placed).toBeGreaterThan(0);
    expect(result.placed).toBeLessThan(400);
  });
});
