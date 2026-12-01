import { describe, expect, it } from "vitest";
import { getGeometryKernel, liveSolidCount } from "@/lib/geometry/kernel";
import { findTrappedCavities } from "@/lib/voxel/cavities";
import { voxelizeMesh } from "@/lib/voxel/voxelize";
import type { MeshData } from "@/lib/geometry/meshData";
import { boxMesh, mergeMeshes } from "@/lib/testing/meshFixtures";
import { buildCost, buildQuantities, partShare, standalonePartEstimate } from "../cost";
import { MeshBvh } from "@/lib/geometry/bvh";
import { LightenError, drillDrainHoles, lightenPart, manualDrainHole, planDrainHoles, planDrainHolesDetailed, solveShellForVolume } from "../lighten";
import { massProperties } from "../massProperties";
import { EMPTY_COST_RATES, getMjfMachine, getMjfMaterial } from "../profiles";

const machine = getMjfMachine("hpJetFusion5620");
const pa12 = getMjfMaterial("pa12");

describe("lightenPart", () => {
  it("hollows a block to the requested shell and leaks no solids", async () => {
    const kernel = await getGeometryKernel();
    const live = liveSolidCount();
    const out = lightenPart(kernel, boxMesh(40, 40, 40), { shellMm: 3, lattice: null, maxVoxels: 300_000 });
    // Ideal: 40³ − 34³ = 24,696 mm³ kept.
    expect(out.volumeAfterMm3).toBeGreaterThan(24696 * 0.9);
    expect(out.volumeAfterMm3).toBeLessThan(24696 * 1.12);
    expect(out.savedFraction).toBeGreaterThan(0.55);
    // The outer surface is untouched.
    const size = massProperties(out.mesh).sizeMm;
    expect(size.x).toBeCloseTo(40, 3);
    expect(liveSolidCount()).toBe(live);
  });

  it("fills the void with a gyroid of about the requested density", async () => {
    const kernel = await getGeometryKernel();
    const hollow = lightenPart(kernel, boxMesh(40, 40, 40), { shellMm: 2, lattice: null, maxVoxels: 300_000 });
    const filled = lightenPart(kernel, boxMesh(40, 40, 40), {
      shellMm: 2,
      lattice: { kind: "gyroid", cellMm: 10, wallMm: 1 },
      maxVoxels: 300_000,
    });
    expect(filled.volumeAfterMm3).toBeGreaterThan(hollow.volumeAfterMm3);
    // Lattice share of the void: a sheet gyroid's area is about 3.1 per cell
    // edge, so 1 mm walls in 10 mm cells fill roughly 31% of it.
    const voidVolume = 36 ** 3;
    const fraction = (filled.volumeAfterMm3 - hollow.volumeAfterMm3) / voidVolume;
    expect(fraction).toBeGreaterThan(0.27);
    expect(fraction).toBeLessThan(0.48);
    expect(filled.latticeGapMm).toBeCloseTo(4, 5);
  });

  it("refuses a part too thin to hollow, in Hebrew", async () => {
    const kernel = await getGeometryKernel();
    expect(() => lightenPart(kernel, boxMesh(40, 40, 4), { shellMm: 3, lattice: null })).toThrow(LightenError);
    // A honeycomb that is known to come out in millions of triangles is
    // refused before it is built (the 200 × 300 × 12.7 mm sample plate).
    expect(() => lightenPart(kernel, boxMesh(203, 305, 12.7), { shellMm: 2.5, lattice: { kind: "honeycomb", cellMm: 10, wallMm: 1, axis: "z" } })).toThrow(/מיליוני משולשים.*דופן התא/);
    // A result nothing downstream can process is refused, not handed back.
    expect(() => lightenPart(kernel, boxMesh(40, 40, 40), { shellMm: 2.5, lattice: null, maxResultTriangles: 500 })).toThrow(/מיליון משולשים/);
    expect(() => lightenPart(kernel, boxMesh(40, 40, 40), { shellMm: 2.5, lattice: { kind: "gyroid", cellMm: 10, wallMm: 1 }, maxResultTriangles: 500 })).toThrow(/השריג לא נוצר.*גודל התא/);
    expect(() => lightenPart(kernel, boxMesh(40, 40, 4), { shellMm: 3, lattice: null })).toThrow(/דק מדי/);
  });
});

describe("drain holes", () => {
  it("drills until nothing is sealed", async () => {
    const kernel = await getGeometryKernel();
    const hollow = lightenPart(kernel, boxMesh(40, 40, 40), { shellMm: 3, lattice: null, maxVoxels: 300_000 });
    const { grid } = voxelizeMesh(hollow.mesh, 1, { padVoxels: 2 });
    expect(findTrappedCavities(grid).cavities.length).toBe(1);
    const holes = planDrainHoles(grid, ["z-", "z+"], 5);
    expect(holes).toHaveLength(2);
    expect(holes[0].direction.z).toBe(-1);
    expect(holes[1].direction.z).toBe(1);
    const live = liveSolidCount();
    const drained = drillDrainHoles(kernel, hollow.mesh, holes, 1);
    expect(drained.remainingTrappedMm3).toBe(0);
    expect(drained.warningsHe).toHaveLength(0);
    expect(massProperties(drained.mesh).volumeMm3).toBeLessThan(hollow.volumeAfterMm3);
    expect(liveSolidCount()).toBe(live);
  });
});

describe("manual and sideways drain holes", () => {
  it("plans a hole on any requested side", async () => {
    const kernel = await getGeometryKernel();
    const hollow = lightenPart(kernel, boxMesh(40, 40, 40), { shellMm: 3, lattice: null, maxVoxels: 300_000 });
    const { grid } = voxelizeMesh(hollow.mesh, 1, { padVoxels: 2 });
    const holes = planDrainHoles(grid, ["x+"], 4);
    expect(holes).toHaveLength(1);
    expect(holes[0].direction).toEqual({ x: 1, y: 0, z: 0 });
    expect(drillDrainHoles(kernel, hollow.mesh, holes, 1).remainingTrappedMm3).toBe(0);
  });

  it("drills where the user clicked, to the depth of the wall there", async () => {
    const kernel = await getGeometryKernel();
    const hollow = lightenPart(kernel, boxMesh(40, 40, 40), { shellMm: 3, lattice: null, maxVoxels: 300_000 });
    // A click in the middle of the +Y face.
    const hole = manualDrainHole(new MeshBvh(hollow.mesh), { x: 20, y: 40, z: 20 }, { x: 0, y: 1, z: 0 }, 4);
    expect(hole.side).toBeNull();
    expect(hole.direction.y).toBeCloseTo(1, 6);
    // Wall is about 3 mm: the hole runs from inside the void to past the face.
    expect(hole.lengthMm).toBeGreaterThan(9);
    expect(hole.lengthMm).toBeLessThan(13);
    const drained = drillDrainHoles(kernel, hollow.mesh, [hole], 1);
    expect(drained.remainingTrappedMm3).toBe(0);
  });

  it("drills along a slanted normal", async () => {
    const kernel = await getGeometryKernel();
    const hollow = lightenPart(kernel, boxMesh(40, 40, 40), { shellMm: 3, lattice: null, maxVoxels: 300_000 });
    const n = { x: 0.3, y: 0, z: 0.954 };
    const hole = manualDrainHole(new MeshBvh(hollow.mesh), { x: 20, y: 20, z: 40 }, n, 4);
    expect(drillDrainHoles(kernel, hollow.mesh, [hole], 1).remainingTrappedMm3).toBe(0);
  });
});

describe("solveShellForVolume", () => {
  it("finds the shell for a target and explains the unreachable ones", () => {
    const mesh = boxMesh(40, 40, 40);
    // 40³ − 30³ = 37,000 mm³ corresponds to a 5 mm shell.
    const hit = solveShellForVolume(mesh, 37000, 1, 300_000);
    expect(hit.shellMm).toBeGreaterThan(4.3);
    expect(hit.shellMm).toBeLessThan(5.7);
    expect(solveShellForVolume(mesh, 100, 1, 300_000).shellMm).toBeNull();
    expect(solveShellForVolume(mesh, 100, 1, 300_000).messageHe).toContain("אינו ניתן להשגה");
    expect(solveShellForVolume(mesh, 1e9, 1, 300_000).shellMm).toBeNull();
  });
});

describe("cost", () => {
  it("computes quantities for a full-height build", () => {
    const q = buildQuantities(4_000_000, 380, machine, pa12);
    expect(q.printHours).toBeCloseTo((4750 * 8.7) / 3600, 3);
    expect(q.fusedGrams).toBeCloseTo(4040, 0);
    // Bed 41,009,600 mm³ minus the parts, at 0.425 g/cm³.
    expect(q.loosePowderGrams).toBeCloseTo(((41_009_600 - 4_000_000) / 1000) * 0.425, 0);
    expect(q.loadedPowderGrams).toBeCloseTo(q.fusedGrams + q.loosePowderGrams, 6);
    // At about 10% density the parts fuse roughly what a 20% refresh adds:
    // fresh powder is what was consumed (fused + 5% handling loss), not
    // "fused plus 20% of the rest".
    const consumed = q.fusedGrams + q.loosePowderGrams * 0.05;
    expect(q.freshPowderGrams).toBeCloseTo(Math.max(0.2 * q.loadedPowderGrams, consumed), 3);
    expect(q.freshPowderGrams).toBeLessThan(q.fusedGrams + q.loosePowderGrams * 0.2);
    // Cooling follows bed height: a full build needs well over a day.
    expect(q.coolingHours).toBeCloseTo(380 * 0.11, 3);
    expect(buildQuantities(100_000, 30, machine, pa12).coolingHours).toBe(8);
    // A sparse build adds more fresh powder than it uses up.
    const sparse = buildQuantities(400_000, 380, machine, pa12);
    expect(sparse.freshPowderGrams).toBeCloseTo(0.2 * sparse.loadedPowderGrams, 3);
    expect(sparse.surplusUsedPowderGrams).toBeGreaterThan(0);
  });

  it("shows no money until every rate is filled", () => {
    const q = buildQuantities(4_000_000, 380, machine, pa12);
    const empty = buildCost(q, EMPTY_COST_RATES);
    expect(empty.cost).toBeNull();
    expect(empty.missingHe).toHaveLength(4);
    const full = buildCost(q, {
      powderPricePerKg: 200,
      agentsCostPerBuild: 300,
      machineHourRate: 100,
      laborCostPerBuild: 250,
      marginPct: 50,
      currencyHe: "₪",
    });
    expect(full.cost).toBeCloseTo((q.freshPowderGrams / 1000) * 200 + 300 + q.printHours * 100 + 250, 4);
    expect(full.price).toBeCloseTo((full.cost as number) * 1.5, 4);
  });

  it("splits a build between parts by volume and by room", () => {
    const totals = { volumeMm3: 1000, boxVolumeMm3: 4000 };
    const a = partShare({ volumeMm3: 500, boxVolumeMm3: 1000 }, totals);
    const b = partShare({ volumeMm3: 500, boxVolumeMm3: 3000 }, totals);
    expect(a + b).toBeCloseTo(1, 9);
    expect(b).toBeGreaterThan(a);
    const est = standalonePartEstimate({ volumeMm3: 50_000, boxVolumeMm3: 200_000 }, machine, pa12, EMPTY_COST_RATES, 10);
    expect(est.fusedGrams).toBeCloseTo(50.5, 3);
    expect(est.shareOfBuild).toBeGreaterThan(0);
    expect(est.cost.cost).toBeNull();
  });
});

describe("hollowing next to features thinner than a voxel", () => {
  it("does not pierce the wall of a narrow slot", async () => {
    const kernel = await getGeometryKernel();
    // A 40 mm block with a 0.4 mm wide, 20 mm deep slot cut into its top:
    // invisible to a 1 mm centre-sampled grid.
    const block = kernel.box(40, 40, 40, false);
    const slot = kernel.box(0.4, 30, 20, false).translate(19.8, 5, 20);
    const slotted = block.subtract(slot);
    const mesh = slotted.toMeshData();
    slotted.dispose();
    const out = lightenPart(kernel, mesh, { shellMm: 3, lattice: null, maxVoxels: 80_000 });
    const result = kernel.fromMeshData(out.mesh);
    // One body with one sealed void: genus 0 and exactly two shells.
    const { splitComponents } = await import("@/lib/geometry/repair/cleanup");
    expect(splitComponents(out.mesh)).toHaveLength(2);
    expect(result.status).toBe("NoError");
    result.solid.dispose();
    const { grid } = voxelizeMesh(out.mesh, 0.5, { padVoxels: 2 });
    const sealed = findTrappedCavities(grid).cavities.filter((c) => c.voxelCount >= 8);
    expect(sealed).toHaveLength(1);
    expect(out.savedFraction).toBeGreaterThan(0.3);
  });
});

describe("where automatic drain holes go", () => {
  /** A hollow box whose cavity sits under one half of a much taller block. */
  function steppedHollow(): MeshData {
    // Outer: 40×40×10 slab with a 20×40×30 tower on its right half.
    // Cavity: 34×34×4 inside the slab (3 mm walls below and at the sides).
    const tower = boxMesh(20, 40, 30);
    for (let i = 0; i < tower.positions.length; i += 3) {
      tower.positions[i] += 20;
      tower.positions[i + 2] += 10;
    }
    const cavity = boxMesh(34, 34, 4);
    for (let i = 0; i < cavity.positions.length; i += 3) {
      cavity.positions[i] += 3;
      cavity.positions[i + 1] += 3;
      cavity.positions[i + 2] += 3;
    }
    // Inward winding makes it a void.
    for (let t = 0; t < cavity.indices.length; t += 3) {
      const tmp = cavity.indices[t + 1];
      cavity.indices[t + 1] = cavity.indices[t + 2];
      cavity.indices[t + 2] = tmp;
    }
    return mergeMeshes([boxMesh(40, 40, 10), tower, cavity]);
  }

  it("drills the thin ceiling, not up through the solid tower", () => {
    const { grid } = voxelizeMesh(steppedHollow(), 1, { padVoxels: 2 });
    const plan = planDrainHolesDetailed(grid, ["z+"], 4);
    expect(plan.holes).toHaveLength(1);
    const hole = plan.holes[0];
    // Under the open half of the slab (x < 20), away from the step.
    expect(hole.fromMm.x).toBeLessThan(16);
    expect(hole.fromMm.x).toBeGreaterThan(6);
    // 3 mm of wall, not 33.
    expect(hole.lengthMm).toBeLessThan(4 * 2 + 6);
  });

  it("keeps the hole away from the cavity's side walls", () => {
    const { grid } = voxelizeMesh(steppedHollow(), 1, { padVoxels: 2 });
    const hole = planDrainHolesDetailed(grid, ["z-"], 4).holes[0];
    for (const v of [hole.fromMm.x, hole.fromMm.y]) {
      expect(v).toBeGreaterThan(3 + 4);
      expect(v).toBeLessThan(37 - 4);
    }
  });

  it("refuses a side with no sound place and says so", () => {
    // From the right (+X) the cavity is 4 mm tall: a 4 mm hole plus margin
    // does not fit, but the planner still finds the cavity a hole elsewhere.
    const { grid } = voxelizeMesh(steppedHollow(), 1, { padVoxels: 2 });
    const plan = planDrainHolesDetailed(grid, ["x+"], 6);
    expect(plan.notesHe.length).toBeGreaterThan(0);
    expect(plan.holes.every((h) => h.side !== "x+")).toBe(true);
  });
});
