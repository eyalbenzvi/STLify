import { describe, expect, it } from "vitest";
import { DEFAULT_NEST_SETTINGS, getMjfMachine, type MjfNestSettings } from "@/lib/mjf/profiles";
import { boxMesh, hollowBoxMesh, mergeMeshes } from "@/lib/testing/meshFixtures";
import { editBuild, nestBuilds } from "../engine";
import { placeMesh } from "../exportBuild";
import { layerSliceAreas, sliceAreaMm2, buildPartMask } from "../partMask";
import { sanitizeNestSettings, wallMargins, type NestZone } from "../settings";
import type { NestPart } from "../types";
import { findSpacingViolations, makeVerifyShape, type VerifyItem } from "../verify";

const machine = getMjfMachine("hpJetFusion5620");
const settings = (patch: Partial<MjfNestSettings> = {}): MjfNestSettings => ({
  ...DEFAULT_NEST_SETTINGS,
  voxelMm: 4,
  timeBudgetSec: 0,
  ...patch,
});
function part(id: string, size: [number, number, number], patch: Partial<NestPart> = {}): NestPart {
  return { id, name: id, mesh: boxMesh(...size), quantity: 1, mandatory: false, priority: 3, orientation: "free", ...patch };
}
const zone = (minMm: [number, number, number], sizeMm: [number, number, number], kind: NestZone["kind"] = "forbidden"): NestZone => ({
  id: `z${minMm.join("-")}`,
  name: "אזור 1",
  kind,
  minMm,
  sizeMm,
});

describe("chamber zones (F-06)", () => {
  it("keeps every vertex of every placed part out of forbidden and reserved boxes", async () => {
    const zones = [zone([0, 0, 0], [190, 284, 380]), zone([300, 200, 0], [80, 84, 60], "samples")];
    const s = settings({ zones });
    const parts = [part("a", [60, 40, 20], { quantity: 12 }), part("b", [30, 30, 30], { quantity: 10 })];
    const result = await nestBuilds(parts, machine, s, {}, { maxIterations: 2 });
    expect(result.placed).toBeGreaterThan(10);
    const byId = new Map(parts.map((p) => [p.id, p]));
    for (const b of result.builds) {
      expect(b.zoneViolations ?? []).toHaveLength(0);
      for (const pl of b.placements) {
        const m = placeMesh((byId.get(pl.partId) as NestPart).mesh, pl);
        for (let i = 0; i < m.positions.length; i += 3) {
          for (const z of zones) {
            const inside = [0, 1, 2].every((a) => m.positions[i + a] > z.minMm[a] + 1e-3 && m.positions[i + a] < z.minMm[a] + z.sizeMm[a] - 1e-3);
            expect(inside).toBe(false);
          }
        }
      }
    }
  });

  it("uses a separate margin per wall", async () => {
    const s = settings({ marginsPerWall: true, marginXMinMm: 40, marginXMaxMm: 0, marginYMinMm: 20, marginYMaxMm: 12 });
    expect(wallMargins(s)).toEqual([40, 0, 20, 12]);
    const result = await nestBuilds([part("a", [50, 50, 50], { quantity: 30 })], machine, s, {}, { maxIterations: 1 });
    expect(result.placed).toBe(30);
    for (const pl of result.builds[0].placements) {
      expect(pl.boundsMm.min[0]).toBeGreaterThanOrEqual(40 - 1e-6);
      expect(pl.boundsMm.min[1]).toBeGreaterThanOrEqual(20 - 1e-6);
      expect(pl.boundsMm.max[0]).toBeLessThanOrEqual(380 + 1e-6);
      expect(pl.boundsMm.max[1]).toBeLessThanOrEqual(284 - 12 + 1e-6);
    }
    // The first part sits in the corner the margins leave.
    expect(Math.min(...result.builds[0].placements.map((p) => p.boundsMm.min[0]))).toBeCloseTo(40, 6);
  });

  it("says that a zone is what keeps a part out", async () => {
    // The part needs the full length of the chamber; a zone takes the far end.
    const s = settings({ zones: [zone([300, 0, 0], [80, 284, 380])] });
    const result = await nestBuilds([part("long", [340, 20, 20], { orientation: "locked" })], machine, s, {}, { maxIterations: 1 });
    expect(result.placed).toBe(0);
    expect(result.unplaced[0].reason).toBe("zone");
    expect(result.unplaced[0].reasonHe).toContain("אזור 1");
  });

  it("keeps zones in force when a build is repaired or re-nested", async () => {
    const zones = [zone([0, 0, 0], [380, 142, 380])];
    const s = settings({ zones });
    const parts = [part("a", [60, 40, 20], { quantity: 8 })];
    const result = await nestBuilds(parts, machine, s, {}, { maxIterations: 1 });
    const edit = await editBuild(parts, machine, s, result.builds[0], { mode: "renest" });
    expect(edit.build.placements).toHaveLength(8);
    for (const pl of edit.build.placements) expect(pl.boundsMm.min[1]).toBeGreaterThanOrEqual(142 - 1e-6);
    // A placement pushed into the zone by hand is reported.
    const moved = edit.build.placements.map((pl, i) =>
      i === 0 ? { ...pl, translationMm: [pl.translationMm[0], pl.translationMm[1] - 100, pl.translationMm[2]] as [number, number, number], boundsMm: { min: [pl.boundsMm.min[0], pl.boundsMm.min[1] - 100, pl.boundsMm.min[2]] as [number, number, number], max: [pl.boundsMm.max[0], pl.boundsMm.max[1] - 100, pl.boundsMm.max[2]] as [number, number, number] } } : pl
    );
    const applied = await editBuild(parts, machine, s, edit.build, { mode: "apply", placements: moved });
    expect(applied.build.zoneViolations).toHaveLength(1);
    expect(applied.build.manuallyEdited).toBe(true);
  });

  it("loads settings written before the new fields existed", () => {
    const old = { spacingMm: 7, voxelMm: 3, zones: "garbage", heatAreaWarnPct: "x" };
    const s = sanitizeNestSettings(old);
    expect(s.spacingMm).toBe(7);
    expect(s.zones).toEqual([]);
    expect(s.heatAreaWarnPct).toBe(30);
    expect(s.diagonalMode).toBe("blocked");
    const two = sanitizeNestSettings({ zones: [zone([0, 0, 0], [1, 1, 1], "samples"), zone([5, 0, 0], [1, 1, 1], "samples")] });
    expect(two.zones).toHaveLength(1);
  });
});

describe("fused area per layer (F-07)", () => {
  it("measures the true cross-section: a ring is a ring, not a disc", () => {
    // A 40 mm square tube with a 30 mm square bore: 40² − 30² = 700 mm².
    const tube = hollowBoxMesh(40, 30);
    const solidArea = sliceAreaMm2(boxMesh(40, 40, 40), 20);
    expect(solidArea).toBeCloseTo(1600, 3);
    // hollowBoxMesh is a closed cavity: mid-height cuts through shell and void.
    expect(sliceAreaMm2(tube, 20)).toBeCloseTo(700, 2);
    // Near the top only the 5 mm lid is cut: a full 40 × 40.
    expect(sliceAreaMm2(tube, 38)).toBeCloseTo(1600, 2);
    const layers = layerSliceAreas(boxMesh(10, 10, 9), 0, 4, 3);
    expect(layers[0]).toBeCloseTo(100, 3);
    // The part ends inside the last layer (z 8..9 of 8..12): one section of three.
    expect(layers[2]).toBeCloseTo(100 / 3, 3);
  });

  it("puts the true area into the mask, where the filled mask would read a disc", () => {
    const tube = hollowBoxMesh(40, 30);
    const volume = 40 ** 3 - 30 ** 3;
    const mask = buildPartMask(tube, { voxelMm: 2, spacingMm: 5, volumeMm3: volume, fillConcavities: true });
    // Layer 10 (z 20..22) cuts the cavity.
    expect(mask.layerVoxels[10] * 4).toBeCloseTo(700, 0);
  });

  it("reports peak, jump and local concentration with their heights", async () => {
    // A 200 × 200 slab under a 40 × 40 post: peak 37% low, big jump at 20 mm.
    const mesh = mergeMeshes([boxMesh(200, 200, 20), translate(boxMesh(40, 40, 40), 0, 0, 20)]);
    const p: NestPart = { id: "t", name: "t", mesh, quantity: 1, mandatory: false, priority: 3, orientation: "locked", volumeMm3: 200 * 200 * 20 + 40 * 40 * 40 };
    const result = await nestBuilds([p], machine, settings(), {}, { maxIterations: 1 });
    const heat = result.builds[0].heat;
    expect(heat).toBeDefined();
    if (!heat) return;
    const bed = 380 * 284;
    expect(heat.peakPct).toBeCloseTo((40000 / bed) * 100, 0);
    expect(heat.jumpPct).toBeCloseTo(((40000 - 1600) / bed) * 100, 0);
    expect(heat.jumpZMm).toBeCloseTo(25, 0);
    // A window inside the slab is fully fused.
    expect(heat.localPct).toBeGreaterThan(95);
    expect(heat.windowMm).toBe(48);
  });

  it("only warns by default, and enforces the cap when asked", async () => {
    // Each plate fuses 100 × 100 = 9.3% of the bed. Six fit one layer.
    const parts = [part("plate", [100, 100, 8], { quantity: 6, orientation: "locked" })];
    const free = await nestBuilds(parts, machine, settings(), {}, { maxIterations: 1 });
    expect(free.builds[0].heat?.peakPct ?? 0).toBeGreaterThan(30);
    const capped = await nestBuilds(parts, machine, settings({ heatEnforce: true, heatAreaWarnPct: 20 }), {}, { maxIterations: 1 });
    expect(capped.placed).toBe(6);
    const bed = 380 * 284;
    for (const b of capped.builds) {
      for (const a of b.layerAreaMm2) expect((a / bed) * 100).toBeLessThanOrEqual(20 + 1e-3);
    }
    // The cap costs height.
    expect(capped.builds[0].heightMm).toBeGreaterThan(free.builds[0].heightMm);
  });

  it("names a part that exceeds the enforced cap on its own", async () => {
    const result = await nestBuilds(
      [part("slab", [300, 200, 10], { orientation: "flat" })],
      machine,
      settings({ heatEnforce: true, heatAreaWarnPct: 30 }),
      {},
      { maxIterations: 1 }
    );
    expect(result.placed).toBe(0);
    expect(result.unplaced[0].reason).toBe("heat");
    expect(result.unplaced[0].reasonHe).toContain("56%");
  });
});

function translate(mesh: ReturnType<typeof boxMesh>, x: number, y: number, z: number): ReturnType<typeof boxMesh> {
  const positions = new Float32Array(mesh.positions);
  for (let i = 0; i < positions.length; i += 3) {
    positions[i] += x;
    positions[i + 1] += y;
    positions[i + 2] += z;
  }
  return { positions, indices: mesh.indices };
}

describe("exact spacing check", () => {
  it("does not skip a later neighbour that needs a wider spacing (regression)", () => {
    // Sorted by X: A, then B (spacing 5, 7 mm away in X, far away in Y), then
    // C (spacing 10, 8 mm from A). The sweep used to stop at B, because B is
    // further than the A–B spacing, and never looked at C.
    const cube = boxMesh(10, 10, 10);
    const shape = makeVerifyShape(cube, 2);
    const item = (id: string, x: number, y: number, spacingMm: number): VerifyItem => ({
      placement: {
        partId: id,
        instance: 0,
        orientationIndex: 0,
        rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1],
        translationMm: [x, y, 0],
        boundsMm: { min: [x, y, 0], max: [x + 10, y + 10, 10] },
      },
      shape,
      spacingMm,
    });
    const found = findSpacingViolations([item("A", 0, 0, 5), item("B", 17, 100, 5), item("C", 18, 0, 10)]);
    expect(found).toHaveLength(1);
    expect([found[0].a.partId, found[0].b.partId].sort()).toEqual(["A", "C"]);
    expect(found[0].distanceMm).toBeCloseTo(8, 3);
  });
});
