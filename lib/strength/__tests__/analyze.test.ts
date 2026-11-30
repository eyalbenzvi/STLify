import { describe, expect, it } from "vitest";
import { MJF_MATERIALS, getMjfMaterial } from "@/lib/mjf/profiles";
import { boxMesh, mergeMeshes } from "@/lib/testing/meshFixtures";
import { voxelizeMesh } from "@/lib/voxel/voxelize";
import { runStrengthAnalysis } from "../analyze";
import { FeaCancelledError } from "../fea";
import {
  BOX_SIDES,
  SCENARIO_PRESETS,
  ScenarioError,
  buildBoundaryConditions,
  getScenarioPreset,
  oppositeSide,
  sideOutward,
  sideRegion,
} from "../scenarios";

const PA12 = getMjfMaterial("pa12");
const TPU = getMjfMaterial("tpu01");
const SMALL = { maxElements: 6000 };

describe("sideRegion", () => {
  const { grid } = voxelizeMesh(boxMesh(40, 10, 10), 1);

  it("selects a band on the requested side with the right projected area", () => {
    const left = sideRegion(grid, "x-");
    expect(left.bandVoxels).toBe(2); // max(1, round(4% of 40))
    expect(left.voxelCount).toBe(2 * 10 * 10);
    expect(left.projectedAreaMm2).toBeCloseTo(100, 6);
    expect(left.nodeCount).toBe(3 * 11 * 11);
    const top = sideRegion(grid, "z+");
    expect(top.bandVoxels).toBe(1);
    expect(top.projectedAreaMm2).toBeCloseTo(400, 6);
    expect(top.centroid.x).toBeCloseTo(20, 6);
  });

  it("honours a custom band fraction", () => {
    expect(sideRegion(grid, "x+", { bandFraction: 0.25 }).bandVoxels).toBe(10);
  });

  it("has consistent side helpers", () => {
    for (const side of BOX_SIDES) {
      const out = sideOutward(side);
      const back = sideOutward(oppositeSide(side));
      expect(out.x + back.x).toBe(0);
      expect(out.y + back.y).toBe(0);
      expect(out.z + back.z).toBe(0);
    }
  });
});

describe("buildBoundaryConditions", () => {
  const { grid } = voxelizeMesh(boxMesh(40, 10, 10), 1);

  it("turns pressure into area × pressure pushing inward", () => {
    const bc = buildBoundaryConditions(grid, { kind: "pressure", fixedSide: "z-", loadSide: "z+", pressureMpa: 0.5 });
    expect(bc.totalForceN.z).toBeCloseTo(-0.5 * 400, 6);
    expect(bc.totalForceN.x).toBeCloseTo(0, 12);
  });

  it("refuses identical fixed and loaded sides", () => {
    expect(() =>
      buildBoundaryConditions(grid, { kind: "force", fixedSide: "x-", loadSide: "x-", forceN: { x: 1, y: 0, z: 0 } })
    ).toThrow(ScenarioError);
  });

  it("refuses a part too short to separate fixture from load", () => {
    const thin = voxelizeMesh(boxMesh(10, 10, 1), 1).grid;
    expect(() =>
      buildBoundaryConditions(thin, { kind: "force", fixedSide: "z-", loadSide: "z+", forceN: { x: 0, y: 0, z: -1 } })
    ).toThrow(/חופף/);
  });
});

describe("scenario presets", () => {
  it("offers the seven scenarios the plan promises", () => {
    expect(SCENARIO_PRESETS.map((p) => p.nameHe)).toEqual([
      "מתיחה", "לחיצה", "כפיפה", "פיתול", "לחץ", "משקל עצמי", "נפילה",
    ]);
  });

  it("every preset runs end to end on both materials", () => {
    const mesh = boxMesh(40, 10, 10);
    for (const preset of SCENARIO_PRESETS) {
      for (const material of MJF_MATERIALS) {
        const result = runStrengthAnalysis(mesh, material, preset.build(preset.defaultMagnitude), { maxElements: 2500 });
        expect(result.converged, `${preset.id}/${material.id}`).toBe(true);
        expect(result.maxVonMisesMpa, `${preset.id}/${material.id}`).toBeGreaterThan(0);
        expect(result.summaryHe.length).toBeGreaterThan(10);
        expect(result.triangleStressMpa.length).toBe(mesh.indices.length / 3);
      }
    }
  });

  it("builds opposite-direction forces for tension and compression", () => {
    const pull = getScenarioPreset("tension").build(10, { fixedSide: "y-" });
    const push = getScenarioPreset("compression").build(10, { fixedSide: "y-" });
    expect(pull).toMatchObject({ kind: "force", loadSide: "y+", forceN: { x: 0, y: 10, z: 0 } });
    expect(push).toMatchObject({ kind: "force", loadSide: "y+", forceN: { x: 0, y: -10, z: 0 } });
  });
});

describe("runStrengthAnalysis", () => {
  const beam = boxMesh(60, 6, 6);

  it("reports bending stress close to M·c/I at the root", () => {
    const P = 10;
    const result = runStrengthAnalysis(
      beam,
      PA12,
      { kind: "force", fixedSide: "x-", loadSide: "x+", forceN: { x: 0, y: 0, z: -P } },
      SMALL
    );
    expect(result.converged).toBe(true);
    // Headline peak is taken just outside the 2-voxel fixture band; the
    // outer-fibre stress there is M·c/I with a lever arm of ~55 mm, and the
    // element-centre sample sits half a voxel inside the surface.
    const analytic = (P * 55 * 3) / (6 ** 4 / 12);
    expect(result.maxVonMisesMpa / analytic).toBeGreaterThan(0.7);
    expect(result.maxVonMisesMpa / analytic).toBeLessThan(1.15);
    expect(result.rawMaxVonMisesMpa).toBeGreaterThanOrEqual(result.maxVonMisesMpa);
    expect(result.criterion).toBe("stress");
    expect(result.safetyFactor).toBeCloseTo(PA12.strengthMpa / result.maxVonMisesMpa, 9);
    expect(result.criticalPoint).not.toBeNull();
    // The critical point is at the fixed end, not the loaded end.
    expect((result.criticalPoint as { x: number }).x).toBeLessThan(10);
    expect(result.massGrams).toBeCloseTo(60 * 6 * 6 * 1.01e-3, 1);
  });

  it("says pass or fail in Hebrew against the required safety factor", () => {
    const scenario = (z: number) =>
      ({ kind: "force", fixedSide: "x-", loadSide: "x+", forceN: { x: 0, y: 0, z } }) as const;
    const light = runStrengthAnalysis(beam, PA12, scenario(-2), SMALL);
    expect(light.passes).toBe(true);
    expect(light.summaryHe).toContain("עומד בעומס עם מקדם ביטחון");
    const heavy = runStrengthAnalysis(beam, PA12, scenario(-200), SMALL);
    expect(heavy.passes).toBe(false);
    expect(heavy.safetyFactor).toBeLessThan(1);
    expect(heavy.summaryHe).toContain("צפוי להיכשל");
    // Linear: 100× the load, 100× the stress.
    expect(heavy.maxVonMisesMpa / light.maxVonMisesMpa).toBeCloseTo(100, 3);
  });

  it("judges a flexible material on strain and warns past the linear range", () => {
    const result = runStrengthAnalysis(
      beam,
      TPU,
      { kind: "force", fixedSide: "x-", loadSide: "x+", forceN: { x: 0, y: 0, z: -10 } },
      SMALL
    );
    expect(result.criterion).toBe("strain");
    expect(result.safetyFactor).toBeCloseTo(TPU.breakStrain / result.maxStrain, 9);
    expect(result.maxStrain).toBeGreaterThan(TPU.linearStrainLimit);
    expect(result.warningsHe.some((w) => w.includes("החישוב ליניארי"))).toBe(true);
  });

  it("marks a drop as approximate and scales with the square root of the height", () => {
    const block = boxMesh(30, 20, 10);
    const one = runStrengthAnalysis(block, PA12, { kind: "drop", impactSide: "z-", dropHeightM: 1 }, SMALL);
    const two = runStrengthAnalysis(block, PA12, { kind: "drop", impactSide: "z-", dropHeightM: 2 }, SMALL);
    expect(one.dropEquivalentG).toBeGreaterThan(1);
    expect((two.dropEquivalentG as number) / (one.dropEquivalentG as number)).toBeCloseTo(Math.SQRT2, 6);
    expect(two.maxVonMisesMpa / one.maxVonMisesMpa).toBeCloseTo(Math.SQRT2, 4);
    expect(one.warningsHe.some((w) => w.includes("הערכה גסה"))).toBe(true);
  });

  it("warns when walls are thinner than the grid can resolve", () => {
    // 1 mm shell of a 40 mm box at ~1.3 mm voxels: every wall is one voxel.
    const shell = mergeMeshes([boxMesh(40, 40, 40), boxMesh(38, 38, 38, [1, 1, 1], true)]);
    const result = runStrengthAnalysis(
      shell,
      PA12,
      { kind: "pressure", fixedSide: "z-", loadSide: "z+", pressureMpa: 0.01 },
      { maxElements: 30000, minVoxelMm: 1.3 }
    );
    expect(result.warningsHe.some((w) => w.includes("רזולוציית החישוב"))).toBe(true);
  });

  it("reports loose bodies it had to leave out", () => {
    const two = mergeMeshes([boxMesh(30, 6, 6), boxMesh(10, 6, 6, [40, 0, 0])]);
    const result = runStrengthAnalysis(
      two,
      PA12,
      { kind: "gravity", fixedSide: "x-", directionSide: "z-", gMultiplier: 1 },
      SMALL
    );
    expect(result.excludedVoxelCount).toBeGreaterThan(0);
    expect(result.warningsHe.some((w) => w.includes("אינם מחוברים"))).toBe(true);
  });

  it("propagates cancellation and progress", () => {
    const scenario = { kind: "force", fixedSide: "x-", loadSide: "x+", forceN: { x: 0, y: 0, z: -1 } } as const;
    expect(() => runStrengthAnalysis(beam, PA12, scenario, { ...SMALL, shouldCancel: () => true })).toThrow(
      FeaCancelledError
    );
    const seen: number[] = [];
    runStrengthAnalysis(beam, PA12, scenario, { ...SMALL, onProgress: (f) => seen.push(f) });
    expect(seen.length).toBeGreaterThan(2);
    expect(seen[seen.length - 1]).toBe(1);
    expect(Math.min(...seen)).toBeGreaterThanOrEqual(0);
  });

  it("is deterministic", () => {
    const scenario = { kind: "torque", fixedSide: "x-", loadSide: "x+", torqueNmm: 300 } as const;
    const a = runStrengthAnalysis(beam, PA12, scenario, SMALL);
    const b = runStrengthAnalysis(beam, PA12, scenario, SMALL);
    expect(b.maxVonMisesMpa).toBe(a.maxVonMisesMpa);
    expect(Array.from(b.triangleStressMpa)).toEqual(Array.from(a.triangleStressMpa));
  });
});
