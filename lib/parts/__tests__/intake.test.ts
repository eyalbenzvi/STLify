import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { massProperties } from "@/lib/mjf/massProperties";
import { loadStlBuffer, normalizePartName, parseQuantityCsv, toMillimetres } from "../intake";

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
