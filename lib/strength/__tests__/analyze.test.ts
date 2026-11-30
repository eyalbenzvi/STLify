import { describe, expect, it } from "vitest";
import { MJF_MATERIALS, getMjfMaterial } from "@/lib/mjf/profiles";
import { boxMesh, mergeMeshes } from "@/lib/testing/meshFixtures";
import { voxelizeMesh } from "@/lib/voxel/voxelize";
import { previewRegions, runStrengthAnalysis } from "../analyze";
import { FeaCancelledError } from "../fea";
import {
  BOX_SIDES,
  SCENARIO_PRESETS,
  ScenarioError,
  buildBoundaryConditions,
  describeScenarioHe,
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

  it("describes each scenario as the opening of a sentence", () => {
    const say = (id: string, magnitude: number) => describeScenarioHe(getScenarioPreset(id).build(magnitude, { fixedSide: "x-" }));
    expect(say("tension", 100)).toBe("במתיחה של 100 ניוטון, קיבוע בצד שמאל");
    expect(say("compression", 80)).toBe("בלחיצה של 80 ניוטון, קיבוע בצד שמאל");
    expect(say("bending", 50)).toBe("בכפיפה של 50 ניוטון, קיבוע בצד שמאל");
    expect(say("torsion", 1000)).toContain("בפיתול של 1000 ניוטון·מ״מ");
    expect(say("pressure", 0.1)).toContain("בלחץ של 0.1 MPa");
    expect(describeScenarioHe({ kind: "gravity", fixedSide: "x-", directionSide: "z-", gMultiplier: 1 })).toBe(
      "במשקל עצמי לכיוון תחתית, קיבוע בצד שמאל"
    );
    expect(describeScenarioHe({ kind: "drop", impactSide: "z-", dropHeightM: 1.5 })).toBe("בנפילה מגובה 1.5 מ׳, פגיעה בתחתית");
    // The gravity preset takes its DIRECTION from `loadSide`.
    expect(getScenarioPreset("gravity").build(1, { fixedSide: "x-", loadSide: "y+" })).toMatchObject({ directionSide: "y+" });
    expect(getScenarioPreset("pressure").descriptionHe).toContain("לא על כל המשטח");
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

  it("does not let a flexible part pass at its tensile strength", () => {
    // Pure tension, so the stress is F/A whatever the modulus. TPU breaks
    // at 7 MPa. Load it to exactly that and the factor must be 1. The old
    // strain-only criterion (1.2 / (σ/85)) called that a factor of ~15.
    const pull = (n: number) =>
      runStrengthAnalysis(beam, TPU, { kind: "force", fixedSide: "x-", loadSide: "x+", forceN: { x: n, y: 0, z: 0 } }, SMALL);
    // The clamped end raises the stress above F/A, so find the force that
    // puts the reported peak exactly at the strength (the model is linear).
    const probe = pull(100);
    const atLimit = pull((100 * TPU.strengthMpa) / probe.maxVonMisesMpa);
    expect(atLimit.maxVonMisesMpa).toBeCloseTo(TPU.strengthMpa, 2);
    expect(atLimit.criterion).toBe("stress");
    expect(atLimit.safetyFactor).toBeGreaterThan(0.85);
    expect(atLimit.safetyFactor).toBeLessThan(1.15);
    expect(atLimit.passes).toBe(false);
    expect(atLimit.safetyFactor).toBeCloseTo(TPU.strengthMpa / atLimit.maxVonMisesMpa, 9);
    // The governing factor is never above either criterion.
    expect(atLimit.safetyFactor).toBeLessThanOrEqual(TPU.breakStrain / atLimit.maxStrain);
    // A lightly loaded flexible part leads with its deflection.
    const light = pull(20);
    expect(light.passes).toBe(true);
    expect(light.summaryHe).toContain("תזוזה מחושבת");
    expect(light.summaryHe).toContain("החומר מתרכך בעיוות");
  });

  it("grades reliability and withholds the verdict when the model does not apply", () => {
    const bend = (z: number, extra = {}) =>
      runStrengthAnalysis(beam, PA12, { kind: "force", fixedSide: "x-", loadSide: "x+", forceN: { x: 0, y: 0, z } }, { ...SMALL, ...extra });
    const ok = bend(-2);
    expect(ok.reliability).toBe("ok");
    expect(ok.reliabilityReasons).toEqual([]);
    expect(ok.summaryHe.startsWith("בכפיפה של 2 ניוטון, קיבוע בצד שמאל:")).toBe(true);
    expect(ok.allowableMpa).toBeCloseTo(PA12.strengthMpa / 2, 9);

    // Not converged: no verdict, and no pass, whatever the number says.
    const rough = bend(-2, { maxIterations: 2 });
    expect(rough.converged).toBe(false);
    expect(rough.reliability).toBe("invalid");
    expect(rough.reliabilityReasons).toContain("notConverged");
    expect(rough.passes).toBe(false);
    expect(rough.summaryHe).toContain("לא ניתן לקבוע");
    expect(rough.summaryHe).not.toContain("מקדם ביטחון");

    // Strain past the linear range with a factor still above 1: undecidable.
    // (PA12: 2% strain is 36 MPa, a factor of 1.25.)
    const marginal = bend((-2 * 38) / ok.maxVonMisesMpa);
    expect(marginal.safetyFactor).toBeGreaterThan(1);
    expect(marginal.maxStrain).toBeGreaterThan(PA12.linearStrainLimit);
    expect(marginal.reliability).toBe("invalid");
    expect(marginal.passes).toBe(false);

    // The same warning on a part that already fails does not hide the failure.
    const broken = bend(-200);
    expect(broken.safetyFactor).toBeLessThan(1);
    expect(broken.summaryHe).toContain("צפוי להיכשל");
    expect(broken.reliabilityReasons).toContain("beyondLinear");
    expect(broken.warningsHe.some((w) => w.includes("בכיוון Z החומר נשבר"))).toBe(true);

    // The standing assumption about build direction is a note, not a warning.
    expect(ok.notesHe.some((n) => n.includes("הכיוון החלש (Z)"))).toBe(true);
    expect(ok.warningsHe.some((w) => w.includes("הכיוון החלש"))).toBe(false);
  });

  it("counts elements through the critical wall and says when they are too few", () => {
    const plate = boxMesh(60, 30, 2);
    const scenario = { kind: "force", fixedSide: "x-", loadSide: "x+", forceN: { x: 0, y: 0, z: -0.2 } } as const;
    const coarse = runStrengthAnalysis(plate, PA12, scenario, { maxElements: 4000, minVoxelMm: 0.9 });
    expect(coarse.elementsThroughCriticalWall).toBeLessThanOrEqual(3);
    expect(coarse.reliabilityReasons).toContain("fewElements");
    expect(coarse.reliability).not.toBe("ok");
    expect(coarse.warningsHe.some((w) => w.includes("אלמנטים לעובי הדופן"))).toBe(true);
    if (coarse.reliability === "limited") expect(coarse.summaryHe).toContain("אמינות מוגבלת");
    const fine = runStrengthAnalysis(beam, PA12, scenario, SMALL);
    expect(fine.elementsThroughCriticalWall).toBeGreaterThanOrEqual(6);
    expect(fine.reliabilityReasons).not.toContain("fewElements");
  });

  it("flags structure finer than the mesh", () => {
    // Twelve 0.5 mm fins on a 2 mm pitch: at ~1.6 mm elements no element is
    // ever full, which is what a lattice looks like to this solver.
    const fins = mergeMeshes(Array.from({ length: 12 }, (_, i) => boxMesh(40, 0.5, 10, [0, i * 2, 0])));
    const result = runStrengthAnalysis(
      fins,
      PA12,
      { kind: "force", fixedSide: "x-", loadSide: "x+", forceN: { x: 1, y: 0, z: 0 } },
      { maxElements: 3000, minVoxelMm: 1.6 }
    );
    expect(result.reliabilityReasons).toContain("unresolved");
    expect(result.warningsHe.some((w) => w.includes("שריג או דפנות עדינים"))).toBe(true);
    expect(result.reliability).not.toBe("ok");
    // A solid bar does not trip it.
    const solid = runStrengthAnalysis(beam, PA12, { kind: "force", fixedSide: "x-", loadSide: "x+", forceN: { x: 1, y: 0, z: 0 } }, SMALL);
    expect(solid.reliabilityReasons).not.toContain("unresolved");
  });

  it("shows what is held and what is loaded, before and after solving", () => {
    const scenario = { kind: "pressure", fixedSide: "x-", loadSide: "x+", pressureMpa: 0.5 } as const;
    const preview = previewRegions(beam, scenario, SMALL);
    const solved = runStrengthAnalysis(beam, PA12, scenario, SMALL);
    expect(Array.from(preview.fixedTriangles)).toEqual(Array.from(solved.fixedTriangles));
    expect(Array.from(preview.loadTriangles)).toEqual(Array.from(solved.loadTriangles));
    expect(preview.fixedAreaMm2).toBeCloseTo(solved.fixedAreaMm2, 9);
    // The end caps of a 6×6 bar: about 36 mm² each (a voxel of slack).
    expect(solved.fixedAreaMm2).toBeGreaterThan(30);
    expect(solved.fixedAreaMm2).toBeLessThan(48);
    expect(solved.loadAreaMm2).toBeCloseTo(solved.fixedAreaMm2, 6);
    expect(solved.totalForceN.x).toBeCloseTo(-0.5 * solved.loadAreaMm2, 6);
    // boxMesh: triangles 8,9 are the +X cap and 10,11 the −X cap.
    expect(solved.loadTriangles[8] + solved.loadTriangles[9]).toBe(2);
    expect(solved.fixedTriangles[10] + solved.fixedTriangles[11]).toBe(2);
    expect(solved.fixedTriangles[8] + solved.loadTriangles[10]).toBe(0);
    expect(preview.warningsHe).toEqual([]);
  });

  it("warns when a band only catches a protruding tip", () => {
    // A 40 mm cube with a 6 mm stud on +X: the +X band is the stud's end.
    const studded = mergeMeshes([boxMesh(40, 40, 40), boxMesh(10, 6, 6, [40, 17, 17])]);
    const preview = previewRegions(studded, { kind: "force", fixedSide: "x-", loadSide: "x+", forceN: { x: 0, y: 0, z: -1 } }, SMALL);
    expect(preview.warningsHe.some((w) => w.includes("רק בחלק קטן מהצד"))).toBe(true);
    expect(preview.loadAreaMm2).toBeLessThan(100);
  });

  it("marks a drop as approximate and scales with the square root of the height", () => {
    const block = boxMesh(30, 20, 10);
    const one = runStrengthAnalysis(block, PA12, { kind: "drop", impactSide: "z-", dropHeightM: 1 }, SMALL);
    const two = runStrengthAnalysis(block, PA12, { kind: "drop", impactSide: "z-", dropHeightM: 2 }, SMALL);
    expect(one.dropEquivalentG).toBeGreaterThan(1);
    expect((two.dropEquivalentG as number) / (one.dropEquivalentG as number)).toBeCloseTo(Math.SQRT2, 6);
    expect(two.maxVonMisesMpa / one.maxVonMisesMpa).toBeCloseTo(Math.SQRT2, 4);
    expect(one.warningsHe.some((w) => w.includes("הערכה גסה"))).toBe(true);
    expect(one.warningsHe.some((w) => w.includes("שבירות בפינות חדות ובכיוון Z"))).toBe(true);
    // Never an ordinary verdict.
    expect(one.comparativeOnly).toBe(true);
    expect(one.reliability).not.toBe("ok");
    expect(one.summaryHe).toContain("מדד השוואתי לנפילה");
    expect(one.summaryHe).not.toContain("עומד בעומס");
    // The impact band is where the damage is: it is part of the headline.
    expect(one.maxVonMisesMpa).toBeCloseTo(one.rawMaxVonMisesMpa, 6);
    // A carried mass adds energy: m → 4m doubles the equivalent load.
    const partGrams = one.massGrams;
    const loaded = runStrengthAnalysis(
      block,
      PA12,
      { kind: "drop", impactSide: "z-", dropHeightM: 1, extraMassGrams: partGrams * 3 },
      SMALL
    );
    expect((loaded.dropEquivalentG as number) / (one.dropEquivalentG as number)).toBeCloseTo(2, 4);
    expect(loaded.summaryHe).toContain("נוספים");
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
