import { describe, expect, it } from "vitest";
import { boxMesh, mergeMeshes } from "@/lib/testing/meshFixtures";
import { findTrappedCavities } from "../cavities";
import { distanceToSources, interiorDepthMm } from "../distance";
import { chooseVoxelSize, countSolid, createGrid, gridIndex, solidVolumeMm3, trilinearSampler } from "../grid";
import { voxelizeMesh } from "../voxelize";

describe("voxelizeMesh", () => {
  it("reproduces a box's volume to within a voxel layer", () => {
    const { grid, oddColumns } = voxelizeMesh(boxMesh(20, 10, 6), 0.5);
    expect(oddColumns).toBe(0);
    expect(solidVolumeMm3(grid)).toBeCloseTo(1200, -1);
  });

  it("survives vertices sitting exactly on voxel centres", () => {
    // A 10 mm box at 1 mm voxels with a half-voxel shift lands every vertex
    // on a sample line — the parity-flip case the jitter exists for.
    const { grid, oddColumns } = voxelizeMesh(boxMesh(10, 10, 10, [0.5, 0.5, 0.5]), 1);
    expect(oddColumns).toBe(0);
    const solid = countSolid(grid);
    expect(solid).toBeGreaterThanOrEqual(900);
    expect(solid).toBeLessThanOrEqual(1100);
  });

  it("leaves a sealed cavity empty", () => {
    const shell = mergeMeshes([boxMesh(20, 20, 20), boxMesh(10, 10, 10, [5, 5, 5], true)]);
    const { grid } = voxelizeMesh(shell, 1);
    expect(solidVolumeMm3(grid)).toBeCloseTo(8000 - 1000, -2);
  });

  it("reports leaky columns for an open mesh", () => {
    const box = boxMesh(10, 10, 10);
    // Drop the two top triangles (indices 6..11).
    const open = {
      positions: box.positions,
      indices: new Uint32Array([...box.indices.slice(0, 6), ...box.indices.slice(12)]),
    };
    const { oddColumns } = voxelizeMesh(open, 1);
    expect(oddColumns).toBeGreaterThan(0);
  });
});

describe("distance transform", () => {
  it("is exact for a single source", () => {
    const n = 9;
    const src = new Uint8Array(n * n * n);
    src[gridIndex({ nx: n, ny: n }, 4, 4, 4)] = 1;
    const d = distanceToSources(n, n, n, src);
    expect(d[gridIndex({ nx: n, ny: n }, 4, 4, 4)]).toBe(0);
    expect(d[gridIndex({ nx: n, ny: n }, 7, 4, 4)]).toBeCloseTo(3, 6);
    expect(d[gridIndex({ nx: n, ny: n }, 5, 6, 7)]).toBeCloseTo(Math.sqrt(1 + 4 + 9), 5);
  });

  it("returns Infinity when there is no source", () => {
    const d = distanceToSources(3, 3, 3, new Uint8Array(27));
    expect(d[0]).toBe(Infinity);
  });

  it("measures the half-thickness of a slab", () => {
    const { grid } = voxelizeMesh(boxMesh(30, 30, 8), 0.5);
    const depth = interiorDepthMm(grid);
    let max = 0;
    for (const v of depth) if (v > max) max = v;
    expect(max).toBeGreaterThan(3.4);
    expect(max).toBeLessThan(4.3);
  });
});

describe("findTrappedCavities", () => {
  it("finds a sealed void and its volume", () => {
    const shell = mergeMeshes([boxMesh(20, 20, 20), boxMesh(10, 10, 10, [5, 5, 5], true)]);
    const { grid } = voxelizeMesh(shell, 1);
    const report = findTrappedCavities(grid);
    expect(report.cavities).toHaveLength(1);
    expect(report.trappedVolumeMm3).toBeCloseTo(1000, -2);
    expect(report.cavities[0].centroid.x).toBeCloseTo(10, 0);
  });

  it("reports nothing for a solid block", () => {
    const { grid } = voxelizeMesh(boxMesh(10, 10, 10), 1);
    expect(findTrappedCavities(grid).cavities).toHaveLength(0);
  });

  it("treats a void behind a too-narrow channel as trapped", () => {
    // 20 mm block, 10 mm void, 1 mm square channel to the outside.
    const grid = createGrid(24, 24, 24, 1, { x: 0, y: 0, z: 0 });
    for (let k = 2; k < 22; k++)
      for (let j = 2; j < 22; j++)
        for (let i = 2; i < 22; i++) grid.data[gridIndex(grid, i, j, k)] = 1;
    for (let k = 7; k < 17; k++)
      for (let j = 7; j < 17; j++)
        for (let i = 7; i < 17; i++) grid.data[gridIndex(grid, i, j, k)] = 0;
    for (let k = 17; k < 22; k++) grid.data[gridIndex(grid, 12, 12, k)] = 0;

    expect(findTrappedCavities(grid, 0).cavities).toHaveLength(0);
    const narrow = findTrappedCavities(grid, 4);
    expect(narrow.cavities.length).toBeGreaterThan(0);
    expect(narrow.trappedVolumeMm3).toBeGreaterThan(700);
  });
});

describe("grid helpers", () => {
  it("chooses a voxel size inside the budget", () => {
    const size = chooseVoxelSize({ x: 100, y: 100, z: 100 }, 1_000_000, 0.2);
    expect(size).toBeCloseTo(1, 5);
    expect(chooseVoxelSize({ x: 1, y: 1, z: 1 }, 1_000_000, 0.2)).toBe(0.2);
  });

  it("interpolates a linear field exactly", () => {
    const grid = createGrid(4, 4, 4, 2, { x: 0, y: 0, z: 0 });
    const field = new Float32Array(64);
    for (let k = 0; k < 4; k++)
      for (let j = 0; j < 4; j++)
        for (let i = 0; i < 4; i++) field[gridIndex(grid, i, j, k)] = (i + 0.5) * 2;
    const sample = trilinearSampler(grid, field, -1);
    expect(sample(3.3, 4, 4)).toBeCloseTo(3.3, 5);
  });
});
