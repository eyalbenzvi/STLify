import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { meshDataBounds, signedMeshVolume } from "@/lib/geometry/meshData";
import {
  buildStepConversion,
  clampStepQuality,
  coarserChordMm,
  isStepFileName,
  occtParams,
  readStepFacts,
  STEP_COMPONENT,
  STEP_IMPORT_DEFAULTS,
  StepImportError,
  stepFailure,
  stepSummaryHe,
  type OcctResult,
  type StepConversion,
  type StepFailureKind,
  type StepImportSettings,
} from "../step";

const fixture = (name: string): Buffer => readFileSync(join(process.cwd(), "test-assets/step", name));
const text = (name: string): string => fixture(name).toString("latin1");

/** A unit cube scaled to `size`, 12 triangles, vertices not shared between faces (as the kernel returns them). */
function boxResult(size: [number, number, number], offset: [number, number, number] = [0, 0, 0], skipFaces = 0): OcctResult["meshes"] {
  const quads = [
    [0, 2, 3, 1],
    [4, 5, 7, 6],
    [0, 1, 5, 4],
    [2, 6, 7, 3],
    [0, 4, 6, 2],
    [1, 3, 7, 5],
  ].slice(skipFaces);
  const position: number[] = [];
  const index: number[] = [];
  for (const quad of quads) {
    const base = position.length / 3;
    for (const v of quad) position.push(offset[0] + (v & 1 ? size[0] : 0), offset[1] + (v & 2 ? size[1] : 0), offset[2] + (v & 4 ? size[2] : 0));
    index.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  return [{ name: "box", attributes: { position: { array: position } }, index: { array: index } }];
}

function failureOf(run: () => unknown): StepImportError {
  try {
    run();
  } catch (err) {
    if (err instanceof StepImportError) return err;
    throw err;
  }
  throw new Error("expected a StepImportError");
}

const size = (c: StepConversion): number[] => {
  const b = meshDataBounds(c.mesh);
  return [b.max.x - b.min.x, b.max.y - b.min.y, b.max.z - b.min.z];
};

describe("STEP import: settings and file facts", () => {
  it("defaults to 0.02 mm chord and 10 degrees, passed to the kernel as absolute millimetres and radians", () => {
    expect(STEP_IMPORT_DEFAULTS.chordMm).toBe(0.02);
    expect(STEP_IMPORT_DEFAULTS.angleDeg).toBe(10);
    const p = occtParams(STEP_IMPORT_DEFAULTS);
    expect(p).toMatchObject({ linearUnit: "millimeter", linearDeflectionType: "absolute_value", linearDeflection: 0.02 });
    expect(p.angularDeflection).toBeCloseTo(Math.PI / 18, 12);
  });

  it("keeps the two tessellation settings inside their ranges", () => {
    expect(clampStepQuality(0.0001, 90)).toEqual({ chordMm: 0.005, angleDeg: 30 });
    expect(clampStepQuality(5, 0)).toEqual({ chordMm: 0.2, angleDeg: 2 });
    expect(clampStepQuality(Number.NaN, Number.NaN)).toEqual({ chordMm: 0.02, angleDeg: 10 });
    expect(coarserChordMm(0.02)).toBe(0.05);
    expect(coarserChordMm(0.05)).toBe(0.125);
    expect(coarserChordMm(0.15)).toBe(0.2);
  });

  it("recognises .step and .stp in any case, and nothing else", () => {
    expect(["a.step", "B.STP", "c.Step"].every(isStepFileName)).toBe(true);
    expect(["a.stl", "step", "a.step.stl", "a.stpx"].some(isStepFileName)).toBe(false);
  });

  it("reads the length unit the representation context assigns", () => {
    expect(readStepFacts(text("box-20x30x10.step"))).toEqual({ unit: "mm", hasSolid: true });
    // The inch file also defines the millimetre (the inch is defined through it).
    expect(readStepFacts(text("box-inch.stp"))).toEqual({ unit: "inch", hasSolid: true });
    expect(readStepFacts(text("surface-only.step"))).toEqual({ unit: "mm", hasSolid: false });
    expect(readStepFacts("#1=(LENGTH_UNIT()\n NAMED_UNIT(*) SI_UNIT($,.METRE.));").unit).toBe("m");
    expect(readStepFacts("#1=(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.CENTI.,.METRE.));").unit).toBe("cm");
    expect(readStepFacts("#1=(CONVERSION_BASED_UNIT('FOOT',#2)LENGTH_UNIT()NAMED_UNIT(#3));").unit).toBe("foot");
    expect(readStepFacts("#1=(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MICRO.,.METRE.));").unit).toBe("other");
    expect(readStepFacts("ISO-10303-21; DATA; ENDSEC;")).toEqual({ unit: null, hasSolid: false });
  });

  it("states the real size of the converter files", () => {
    const dist = join(process.cwd(), "node_modules/occt-import-js/dist");
    expect(readFileSync(join(dist, STEP_COMPONENT.wasm)).length).toBe(STEP_COMPONENT.wasmBytes);
    expect(readFileSync(join(dist, STEP_COMPONENT.script)).length).toBe(STEP_COMPONENT.scriptBytes);
  });
});

describe("STEP import: from the kernel's answer to a part (stubbed kernel)", () => {
  const solid = { unit: "mm" as const, hasSolid: true };

  it("welds the faces of a box into one closed body with the right dimensions", () => {
    const c = buildStepConversion({ success: true, meshes: boxResult([20, 30, 10]) }, solid, "box.step");
    expect(c.triangleCount).toBe(12);
    expect(c.mesh.positions.length / 3).toBe(8);
    expect(c.openEdgeCount).toBe(0);
    expect(c.bodyCount).toBe(1);
    expect(size(c)).toEqual([20, 30, 10]);
    expect(signedMeshVolume(c.mesh)).toBeCloseTo(6000, 6);
    expect(c.notices).toEqual([]);
    expect(c).toMatchObject({ fileUnit: "mm", unitDeclared: true, chordMm: 0.02, angleDeg: 10, heavy: false });
    expect(stepSummaryHe("box.step", c)).toContain("STEP · 0.02 מ״מ / 10°");
  });

  it("loads several solids as one part with several bodies, and says so", () => {
    const meshes = [...boxResult([20, 30, 10])!, ...boxResult([10, 10, 10], [40, 0, 0])!];
    const c = buildStepConversion({ success: true, meshes }, solid, "pair.step");
    expect(c.bodyCount).toBe(2);
    expect(c.triangleCount).toBe(24);
    expect(c.notices).toHaveLength(1);
    expect(c.notices[0]).toMatchObject({ tone: "info" });
    expect(c.notices[0].text).toContain("2 גופים");
    expect(c.notices[0].text).toContain("הכנת חלק");
  });

  const cases: { kind: StepFailureKind; run: () => unknown; says: string[] }[] = [
    {
      kind: "unreadable",
      run: () => buildStepConversion({ success: false }, { unit: null, hasSolid: false }, "bad.step", STEP_IMPORT_DEFAULTS, "Line 82: unexpected end of file"),
      says: ["bad.step", "לא נקרא כ-STEP תקין", "Line 82", "AP214", "שלחו STL"],
    },
    {
      kind: "empty",
      run: () => buildStepConversion({ success: true, meshes: [] }, { unit: "mm", hasSolid: false }, "drawing.stp"),
      says: ["drawing.stp", "לא נמצאה גאומטריה", "Solid", "שלחו STL"],
    },
    {
      kind: "surfaceOnly",
      run: () => buildStepConversion({ success: true, meshes: boxResult([20, 30, 10], [0, 0, 0], 1) }, { unit: "mm", hasSolid: false }, "skin.step"),
      says: ["skin.step", "משטחים בלבד", "גוף מוצק (Solid)", "שלחו STL"],
    },
    {
      // The file declares a solid but no face could be meshed: never an empty part.
      kind: "unreadable",
      run: () => buildStepConversion({ success: true, meshes: [] }, solid, "broken-faces.step"),
      says: ["broken-faces.step", "AP214"],
    },
  ];
  for (const c of cases) {
    it(`refuses with a specific message: ${c.kind} (${c.says[0]})`, () => {
      const failure = failureOf(c.run);
      expect(failure.kind).toBe(c.kind);
      for (const part of c.says) expect(failure.messageHe).toContain(part);
    });
  }

  it("has a distinct message, with an action, for every kind of failure", () => {
    const kinds: StepFailureKind[] = ["component", "unreadable", "empty", "surfaceOnly", "tooLarge", "crashed", "cancelled"];
    const messages = kinds.map((k) => stepFailure(k, "part.step").messageHe);
    expect(new Set(messages).size).toBe(kinds.length);
    expect(stepFailure("component", "part.step").messageHe).toContain("קובצי STL עובדים כרגיל");
    expect(stepFailure("crashed", "part.step").messageHe).toContain("0.05");
    expect(stepFailure("tooLarge", "part.step").messageHe).toContain("100MB");
  });

  it("lets a solid with an open mesh through, with a warning that counts the open edges", () => {
    const c = buildStepConversion({ success: true, meshes: boxResult([20, 30, 10], [0, 0, 0], 1) }, solid, "holed.step");
    expect(c.openEdgeCount).toBe(4);
    expect(c.notices.map((n) => n.tone)).toEqual(["warn"]);
    expect(c.notices[0].text).toContain("4 קצוות פתוחים");
  });

  it("accepts a closed shell even when the file calls it a surface model", () => {
    const c = buildStepConversion({ success: true, meshes: boxResult([5, 5, 5]) }, { unit: "mm", hasSolid: false }, "shell.step");
    expect(c.openEdgeCount).toBe(0);
  });

  it("warns when the file declares no unit", () => {
    const c = buildStepConversion({ success: true, meshes: boxResult([5, 5, 5]) }, { unit: null, hasSolid: true }, "nounit.step");
    expect(c.unitDeclared).toBe(false);
    expect(c.notices[0].text).toContain("הונחו מילימטרים");
  });

  it("warns above the triangle setting and names the coarser chord to use", () => {
    const settings: StepImportSettings = { ...STEP_IMPORT_DEFAULTS, warnTriangles: 10 };
    const c = buildStepConversion({ success: true, meshes: boxResult([20, 30, 10]) }, solid, "heavy.step", settings);
    expect(c.heavy).toBe(true);
    expect(c.notices[0]).toMatchObject({ tone: "warn" });
    expect(c.notices[0].text).toContain("12 משולשים");
    expect(c.notices[0].text).toContain("0.05 מ״מ");
    expect(buildStepConversion({ success: true, meshes: boxResult([20, 30, 10]) }, solid, "light.step", { ...settings, warnTriangles: 12 }).heavy).toBe(false);
  });
});

describe("STEP import: the real kernel on the fixtures", () => {
  let readStep: (bytes: Uint8Array, params: unknown) => OcctResult;
  const log: string[] = [];
  beforeAll(async () => {
    const factory = createRequire(import.meta.url)("occt-import-js") as (o: unknown) => Promise<{ ReadStepFile: typeof readStep }>;
    const kernel = await factory({ print: (t: string) => log.push(t), printErr: (t: string) => log.push(t) });
    readStep = (bytes, params) => kernel.ReadStepFile(bytes, params);
  });
  const convert = (name: string, settings: StepImportSettings = STEP_IMPORT_DEFAULTS): StepConversion => {
    const bytes = new Uint8Array(fixture(name));
    return buildStepConversion(readStep(bytes, occtParams(settings)), readStepFacts(text(name)), name, settings, log[log.length - 1]);
  };

  it("converts the 20 x 30 x 10 mm box to a closed 6000 mm3 body", () => {
    const c = convert("box-20x30x10.step");
    expect(size(c).map((v) => Math.round(v * 1e4) / 1e4)).toEqual([20, 30, 10]);
    expect(c.triangleCount).toBe(12);
    expect(c.openEdgeCount).toBe(0);
    // Positive volume: the triangles face outward.
    expect(signedMeshVolume(c.mesh)).toBeCloseTo(6000, 3);
    expect(c.notices).toEqual([]);
  });

  it("converts an inch file to millimetres without asking", () => {
    const c = convert("box-inch.stp");
    expect(c.fileUnit).toBe("inch");
    expect(size(c).map((v) => Math.round(v * 1e3) / 1e3)).toEqual([25.4, 50.8, 12.7]);
  });

  it("loads two solids as one part with two bodies", () => {
    const c = convert("two-boxes.step");
    expect(c.bodyCount).toBe(2);
    expect(signedMeshVolume(c.mesh)).toBeCloseTo(7000, 3);
  });

  it("refuses the surface-only file and the truncated file", () => {
    expect(failureOf(() => convert("surface-only.step")).kind).toBe("surfaceOnly");
    const truncated = failureOf(() => convert("truncated.step"));
    expect(truncated.kind).toBe("unreadable");
    expect(failureOf(() => buildStepConversion(readStep(new TextEncoder().encode("solid not-step"), null), readStepFacts("solid not-step"), "fake.step")).kind).toBe("unreadable");
  });

  it("makes fewer triangles on a rounded part when the tolerances are coarser", () => {
    const rounded = join(process.cwd(), "node_modules/occt-import-js/test/testfiles/rounded-cube/rounded-cube.step");
    const bytes = new Uint8Array(readFileSync(rounded));
    const facts = readStepFacts(readFileSync(rounded, "latin1"));
    const at = (chordMm: number, angleDeg: number): StepConversion =>
      buildStepConversion(readStep(bytes, occtParams({ chordMm, angleDeg })), facts, "rounded-cube.step", { ...STEP_IMPORT_DEFAULTS, chordMm, angleDeg });
    const fine = at(0.02, 10);
    const coarse = at(0.2, 30);
    expect(fine.openEdgeCount).toBe(0);
    expect(coarse.openEdgeCount).toBe(0);
    expect(fine.triangleCount).toBeGreaterThan(coarse.triangleCount);
    expect(size(fine).map((v) => Math.round(v * 100) / 100)).toEqual([10, 10, 10]);
  });
});
