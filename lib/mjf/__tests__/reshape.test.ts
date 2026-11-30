import { describe, expect, it } from "vitest";
import { getGeometryKernel } from "@/lib/geometry/kernel";
import { meshDataBounds } from "@/lib/geometry/meshData";
import { boxMesh, mergeMeshes } from "@/lib/testing/meshFixtures";
import { thickenWalls, widenGaps } from "../reshape";

const size = (m: Parameters<typeof meshDataBounds>[0]): number[] => {
  const b = meshDataBounds(m);
  return [b.max.x - b.min.x, b.max.y - b.min.y, b.max.z - b.min.z];
};

describe("thickenWalls", () => {
  it("thickens a thin plate to the target and leaves its outline alone", () => {
    const r = thickenWalls(boxMesh(50, 30, 0.4), 1);
    const s = size(r.mesh);
    expect(s[0]).toBeCloseTo(50, 3);
    expect(s[1]).toBeCloseTo(30, 3);
    expect(s[2]).toBeGreaterThanOrEqual(1);
    expect(s[2]).toBeLessThan(1.1);
    expect(r.beforeMm).toBeCloseTo(0.4, 3);
    expect(r.afterMm).toBeGreaterThanOrEqual(1);
    expect(r.remainingAreaMm2).toBe(0);
    expect(r.maxOffsetMm).toBeCloseTo(0.32, 2);
  });

  it("does not touch a part that is thick enough", () => {
    const mesh = boxMesh(20, 20, 5);
    const r = thickenWalls(mesh, 1);
    expect(Array.from(r.mesh.positions)).toEqual(Array.from(mesh.positions));
    expect(r.changedAreaMm2).toBe(0);
  });

  it("thickens only the thin wall of a part with a thick body", async () => {
    // A 20 mm block with a 0.5 mm fin standing on it, as one clean solid.
    const kernel = await getGeometryKernel();
    const block = kernel.box(20, 20, 20, false);
    const fin = kernel.box(10, 0.5, 11, false).translate(5, 10, 19);
    const both = block.union(fin);
    const mesh = both.toMeshData();
    for (const s of [block, fin, both]) s.dispose();
    const r = thickenWalls(mesh, 1);
    expect(r.rejectedHe).toBeNull();
    const s = size(r.mesh);
    // The block keeps its footprint; the fin got thicker.
    expect(s[0]).toBeCloseTo(20, 3);
    expect(s[1]).toBeCloseTo(20, 3);
    expect(r.beforeMm).toBeCloseTo(0.5, 2);
    expect(r.afterMm).toBeGreaterThanOrEqual(1);
  });

  it("leaves a tangled mesh alone and says why", () => {
    // Two overlapping boxes merged without a boolean: the shell passes
    // through itself, and moving its faces would make that worse.
    const plate = boxMesh(30, 30, 0.4);
    const other = boxMesh(10, 10, 10);
    for (let i = 0; i < other.positions.length; i += 3) other.positions[i + 2] -= 5;
    const mesh = mergeMeshes([plate, other]);
    const r = thickenWalls(mesh, 1);
    expect(r.rejectedHe).toMatch(/חותכת את עצמה/);
    expect(r.mesh).toBe(mesh);
  });
});

describe("widenGaps", () => {
  it("opens a narrow slot between two blocks to the target", () => {
    const right = boxMesh(10, 10, 10);
    for (let i = 0; i < right.positions.length; i += 3) right.positions[i] += 10.2;
    const r = widenGaps(mergeMeshes([boxMesh(10, 10, 10), right]), 0.5);
    expect(r.beforeMm).toBeCloseTo(0.2, 2);
    expect(r.afterMm).toBeGreaterThanOrEqual(0.5);
    // The outer faces did not move: the pair is still 20.2 mm wide.
    expect(size(r.mesh)[0]).toBeCloseTo(20.2, 3);
  });
});
