import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { massProperties } from "@/lib/mjf/massProperties";
import { StlImportError } from "@/lib/import/stl";
import { STEP_IMPORT_DEFAULTS, stepFailure, type StepConversion } from "@/lib/import/step";
import { importErrorTextHe, isPartFileName, loadPartFile, loadStlBuffer, normalizePartName, parseQuantityCsv, stepUnitGuess, toMillimetres } from "../intake";

function sample(name: string): ArrayBuffer {
  const buf = readFileSync(join(process.cwd(), "test-assets/mjf-samples", name));
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
}

describe("intake", () => {
  it("guesses inches for the featuretype sample and converts it", () => {
    const part = loadStlBuffer("trimesh_featuretype.stl", sample("trimesh_featuretype.stl"));
    expect(part.guess.suggested).toBe("inch");
    const mm = toMillimetres(part.rawMesh, "inch");
    const m = massProperties(mm);
    expect(m.sizeMm.x).toBeCloseTo(127, 0);
    expect(m.boundsMm.min[0]).toBeCloseTo(0, 5);
    expect(m.boundsMm.min[2]).toBeCloseTo(0, 5);
  });

  it("guesses metres for the sensor housing and millimetres for the plate", () => {
    expect(loadStlBuffer("a", sample("trimesh_adis16480_housing.stl")).guess.suggested).toBe("m");
    expect(loadStlBuffer("b", sample("trimesh_plate_holes.stl")).guess.confident).toBe(true);
  });

  it("parses a quantities list with a header, Hebrew flags and semicolons", () => {
    const rows = parseQuantityCsv("﻿name,qty,priority,mandatory,order\nbracket.stl,12,5,כן,PO-7\n\"pin\";40\nbad,row,x\n");
    expect(rows).toEqual([
      { name: "bracket.stl", quantity: 12, priority: 5, mandatory: true, orderRef: "PO-7" },
      { name: "pin", quantity: 40 },
    ]);
    expect(normalizePartName(" Bracket.STL ")).toBe("bracket");
  });
});

/** A converted box of the given size, as the STEP worker would return it. */
function converted(sizeMm: [number, number, number]): StepConversion {
  const [x, y, z] = sizeMm;
  const positions = new Float32Array([0, 0, 0, x, 0, 0, 0, y, 0, x, y, 0, 0, 0, z, x, 0, z, 0, y, z, x, y, z]);
  const indices = new Uint32Array([0, 2, 3, 0, 3, 1, 4, 5, 7, 4, 7, 6, 0, 1, 5, 0, 5, 4, 2, 6, 7, 2, 7, 3, 0, 4, 6, 0, 6, 2, 1, 3, 7, 1, 7, 5]);
  return {
    mesh: { positions, indices },
    triangleCount: 12,
    bodyCount: 1,
    openEdgeCount: 0,
    fileUnit: "inch",
    unitDeclared: true,
    chordMm: STEP_IMPORT_DEFAULTS.chordMm,
    angleDeg: STEP_IMPORT_DEFAULTS.angleDeg,
    heavy: false,
    notices: [],
  };
}

describe("intake routing by file type", () => {
  const stlFile = (name: string): File => new File([new Uint8Array(sample("trimesh_plate_holes.stl"))], name);

  it("sends .step and .stp to the STEP converter and never asks about units", async () => {
    const seen: string[] = [];
    const convert = async (file: File): Promise<StepConversion> => {
      seen.push(file.name);
      return converted([20, 30, 10]);
    };
    for (const name of ["bracket.step", "BRACKET.STP"]) {
      const part = await loadPartFile(new File(["ISO-10303-21;"], name), convert);
      expect(part.name).toBe(name);
      expect(part.step?.fileUnit).toBe("inch");
      // Already millimetres: the unit is settled, whatever the file was written in.
      expect(part.guess).toMatchObject({ suggested: "mm", confident: true, questionHe: null, scaleToMm: 1 });
      expect(massProperties(toMillimetres(part.rawMesh, part.guess.suggested)).sizeMm).toMatchObject({ x: 20, y: 30, z: 10 });
    }
    expect(seen).toEqual(["bracket.step", "BRACKET.STP"]);
  });

  it("parses .stl itself and leaves the STEP converter alone", async () => {
    let called = 0;
    const part = await loadPartFile(stlFile("plate.stl"), async () => {
      called++;
      return converted([1, 1, 1]);
    });
    expect(called).toBe(0);
    expect(part.step).toBeUndefined();
    expect(part.guess.confident).toBe(true);
  });

  it("passes a conversion failure on with its own message, never an empty part", async () => {
    const failure = stepFailure("surfaceOnly", "skin.step");
    const err: unknown = await loadPartFile(new File(["x"], "skin.step"), () => Promise.reject(failure)).catch((e: unknown) => e);
    expect(err).toBe(failure);
    expect(importErrorTextHe(err, "skin.step", true)).toBe(failure.messageHe);
    expect(importErrorTextHe(err, "skin.step", true)).toContain("משטחים בלבד");
  });

  it("words the other failures per file type", () => {
    expect(importErrorTextHe(new StlImportError("קובץ ה-STL ריק או פגום"), "a.stl", true)).toBe("a.stl: קובץ ה-STL ריק או פגום");
    expect(importErrorTextHe(new Error("boom"), "a.stl")).toContain("STL תקין");
    expect(importErrorTextHe(new Error("boom"), "a.step")).toContain("STEP תקין");
  });

  it("does not trust implausible STEP dimensions", () => {
    expect(stepUnitGuess(converted([0.5, 0.2, 0.1]))).toMatchObject({ confident: false, suggested: "mm" });
    expect(stepUnitGuess(converted([2500, 10, 10])).questionHe).toContain("חשודות");
    expect(stepUnitGuess(converted([1999, 10, 10])).confident).toBe(true);
  });

  it("knows which files are parts, and matches quantity rows to STEP names", () => {
    expect(["a.stl", "a.STEP", "a.stp"].every(isPartFileName)).toBe(true);
    expect(["a.csv", "a.obj", "a.3mf"].some(isPartFileName)).toBe(false);
    expect(normalizePartName(" Bracket.STEP ")).toBe("bracket");
    expect(normalizePartName("pin.stp")).toBe("pin");
  });
});
