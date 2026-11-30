import { describe, expect, it } from "vitest";
import { getGeometryKernel, liveSolidCount } from "@/lib/geometry/kernel";
import { findTrappedCavities } from "@/lib/voxel/cavities";
import { voxelizeMesh } from "@/lib/voxel/voxelize";
import { boxMesh } from "@/lib/testing/meshFixtures";
import { buildCost, buildQuantities, partShare, standalonePartEstimate } from "../cost";
import { LightenError, drillDrainHoles, lightenPart, planDrainHoles, solveShellForVolume } from "../lighten";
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
    expect(fraction).toBeGreaterThan(0.2);
    expect(fraction).toBeLessThan(0.42);
    expect(filled.latticeGapMm).toBeCloseTo(4, 5);
  });

  it("refuses a part too thin to hollow, in Hebrew", async () => {
    const kernel = await getGeometryKernel();
    expect(() => lightenPart(kernel, boxMesh(40, 40, 4), { shellMm: 3, lattice: null })).toThrow(LightenError);
    expect(() => lightenPart(kernel, boxMesh(40, 40, 4), { shellMm: 3, lattice: null })).toThrow(/דק מדי/);
  });
});

describe("drain holes", () => {
  it("drills until nothing is sealed", async () => {
    const kernel = await getGeometryKernel();
    const hollow = lightenPart(kernel, boxMesh(40, 40, 40), { shellMm: 3, lattice: null, maxVoxels: 300_000 });
    const { grid } = voxelizeMesh(hollow.mesh, 1, { padVoxels: 2 });
    expect(findTrappedCavities(grid).cavities.length).toBe(1);
    const holes = planDrainHoles(grid, 2, 5);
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
    expect(q.freshPowderGrams).toBeCloseTo(q.fusedGrams + q.loosePowderGrams * 0.2, 3);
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
