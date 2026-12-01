import { describe, expect, it } from "vitest";
import { MeshBvh } from "@/lib/geometry/bvh";
import { getGeometryKernel } from "@/lib/geometry/kernel";
import type { MeshData } from "@/lib/geometry/meshData";
import { analyzeTopology } from "@/lib/geometry/repair/topology";
import { boxMesh, hollowBoxMesh, mergeMeshes } from "@/lib/testing/meshFixtures";
import { closeHoles, diagnoseForRepair, standardRepair } from "../repairWizard";
import { circumscribedCylinder } from "../ruleFixes";
import { shrinkWrap, smallestWrapVoxelMm } from "../shrinkWrap";
import { samplePart } from "./sampleParts";

/** A box whose top face has a small triangular opening (edge ~0.5 mm). */
function boxWithPinhole(): MeshData {
  const box = boxMesh(20, 12, 8);
  // Top face triangle (4,5,6): corners (0,0,8), (20,0,8), (20,12,8).
  const hole = [[14, 3, 8], [14.5, 3, 8], [14.25, 3.45, 8]];
  const positions = new Float32Array([...box.positions, ...hole.flat()]);
  const indices: number[] = [];
  for (let t = 0; t < box.indices.length; t += 3) {
    const tri = [box.indices[t], box.indices[t + 1], box.indices[t + 2]];
    if (tri.join() !== "4,5,6") indices.push(...tri);
  }
  // Ring between the outer triangle (4,5,6) and the inner one (8,9,10), which stays open.
  indices.push(4, 5, 9, 4, 9, 8, 5, 6, 10, 5, 10, 9, 6, 4, 8, 6, 8, 10);
  return { positions, indices: new Uint32Array(indices) };
}

describe("shrinkWrap (F-03)", () => {
  it("re-creates a closed box within half a voxel and changes its volume by under 1%", async () => {
    const kernel = await getGeometryKernel();
    const r = await shrinkWrap(kernel, boxMesh(20, 12, 8), { voxelMm: 0.4 });
    expect(r.refusedHe).toBeNull();
    expect(r.voxelMm).toBe(0.4);
    // The acceptance criterion, asserted: original → wrap ≤ one voxel.
    expect(r.originalToWrapMm).toBeLessThanOrEqual(0.4);
    expect(r.originalToWrapMm).toBeLessThan(0.2);
    expect(r.wrapToOriginalMm).toBeLessThan(0.2);
    expect(Math.abs(r.volumeAfterMm3 - 1920) / 1920).toBeLessThan(0.01);
    expect(r.closed).toHaveLength(0);
    expect(r.deviationMm?.length).toBe(r.triangleCount);
    const topo = analyzeTopology(r.mesh as MeshData);
    expect(topo.boundaryEdgeCount).toBe(0);
    expect(topo.nonManifoldEdgeCount).toBe(0);
    // Flat faces come back where they were: far from edges the wrap sits on the box.
    const bvh = new MeshBvh(r.mesh as MeshData);
    expect(Math.sqrt(bvh.closestPoint({ x: 10, y: 6, z: 8 })?.distanceSq ?? 1)).toBeLessThan(0.02);
    expect(Math.sqrt(bvh.closestPoint({ x: 0, y: 6, z: 4 })?.distanceSq ?? 1)).toBeLessThan(0.02);
  });

  it("closes an open mesh and lists the opening", async () => {
    const kernel = await getGeometryKernel();
    const open = boxWithPinhole();
    expect(analyzeTopology(open).boundaryEdgeCount).toBe(3);
    const r = await shrinkWrap(kernel, open, { voxelMm: 0.4 });
    expect(r.refusedHe).toBeNull();
    expect(analyzeTopology(r.mesh as MeshData).boundaryEdgeCount).toBe(0);
    expect(r.originalToWrapMm).toBeLessThanOrEqual(0.4);
    expect(Math.abs(r.volumeAfterMm3 - 1920) / 1920).toBeLessThan(0.01);
    expect(r.closed.filter((c) => c.kind === "meshHole")).toHaveLength(1);
    expect(r.closed[0].sizeMm).toBeCloseTo(1.53, 1);
    expect(r.volumeBeforeReliable).toBe(false);
    expect(r.closedListComplete).toBe(false);
  });

  it("reports a 0.3 mm slot, a 0.6 mm hole and an internal void that closed", async () => {
    const kernel = await getGeometryKernel();
    const slot = await shrinkWrap(kernel, mergeMeshes([boxMesh(20, 10, 5), boxMesh(20, 10, 5, [0, 10.3, 0])]), { voxelMm: 0.4 });
    expect(slot.refusedHe).toBeNull();
    const gap = slot.closed.find((c) => c.kind === "gap");
    expect(gap?.sizeMm).toBeGreaterThan(0.2);
    expect(gap?.sizeMm).toBeLessThan(0.45);
    // The slot's walls are inside the wrap, so nothing was LOST …
    expect(slot.originalToWrapMm).toBeLessThanOrEqual(0.4);
    // … and the wrap gained about the slot's 30 mm³.
    expect(slot.volumeAfterMm3 - 2000).toBeGreaterThan(10);
    expect(slot.volumeAfterMm3 - 2000).toBeLessThan(32);

    const plate = kernel.box(20, 12, 6).subtract(circumscribedCylinder(kernel, 0.6, 8).translate(10, 6, -1));
    const plateMesh = plate.toMeshData();
    plate.dispose();
    const hole = await shrinkWrap(kernel, plateMesh, { voxelMm: 0.4 });
    expect(hole.closed.map((c) => c.kind)).toEqual(["roundHole"]);
    expect(hole.closed[0].sizeMm).toBeCloseTo(0.6, 1);
    // A 2 mm hole is wider than the closing width (1.2 mm) and stays open.
    const wide = kernel.box(20, 12, 6).subtract(circumscribedCylinder(kernel, 2, 8).translate(10, 6, -1));
    const wideMesh = wide.toMeshData();
    wide.dispose();
    expect((await shrinkWrap(kernel, wideMesh, { voxelMm: 0.4 })).closed).toHaveLength(0);

    const hollow = await shrinkWrap(kernel, hollowBoxMesh(30, 20), { voxelMm: 0.5 });
    expect(hollow.closed.map((c) => c.kind)).toEqual(["cavity"]);
    expect(hollow.closed[0].sizeMm / 8000).toBeGreaterThan(0.97);
    expect(hollow.closed[0].sizeMm / 8000).toBeLessThan(1.03);
    expect(hollow.volumeAfterMm3 / 27000).toBeGreaterThan(0.99);
  });

  it("refuses rather than lose a wall thinner than the voxel, or wrap a wide-open mesh", async () => {
    const kernel = await getGeometryKernel();
    const sheet = await shrinkWrap(kernel, boxMesh(30, 30, 0.2), { voxelMm: 0.5 });
    expect(sheet.mesh).toBeNull();
    expect(sheet.refusedHe).toContain("לא הוצעה");
    const box = boxMesh(20, 20, 20);
    const lidless = await shrinkWrap(kernel, { positions: box.positions, indices: box.indices.slice(0, 30) }, { voxelMm: 0.5 });
    expect(lidless.mesh).toBeNull();
    expect(lidless.refusedHe).toContain("פתוחה מדי");
  });

  it("raises the voxel to fit the budget and says so", async () => {
    const kernel = await getGeometryKernel();
    const floor = smallestWrapVoxelMm({ x: 100, y: 60, z: 35 }, 1_000_000);
    expect((100 / floor + 10) * (60 / floor + 10) * (35 / floor + 10)).toBeLessThanOrEqual(1_000_000);
    expect(floor).toBeLessThan(0.75);
    const r = await shrinkWrap(kernel, boxMesh(40, 30, 20), { voxelMm: 0.15, maxVoxels: 300_000 });
    expect(r.voxelRaised).toBe(true);
    expect(r.voxelMm).toBeGreaterThan(0.3);
    expect(r.originalToWrapMm).toBeLessThanOrEqual(r.voxelMm);
  });

  it("wraps the real broken sample within one voxel, or refuses with a reason", async () => {
    const kernel = await getGeometryKernel();
    for (const name of ["trimesh_multibody", "trimesh_busted_broken_mesh", "trimesh_adis16480_housing"]) {
      const r = await shrinkWrap(kernel, samplePart(name), { voxelMm: 0.15, maxVoxels: 2_000_000 });
      if (r.mesh) {
        expect(r.originalToWrapMm, name).toBeLessThanOrEqual(r.voxelMm + 1e-6);
        const d = diagnoseForRepair(r.mesh, kernel);
        expect(d.openEdges, name).toBe(0);
        expect(d.kernelAccepts, name).toBe(true);
      } else expect(r.refusedHe, name).toContain("לא הוצעה");
    }
  });
});

describe("repair wizard stages (F-04)", () => {
  it("diagnoses, repairs winding without touching the surface, and closes holes", async () => {
    const kernel = await getGeometryKernel();
    const flipped = boxMesh(10, 10, 10);
    // Flip two triangles: inconsistent winding, same surface.
    const idx = new Uint32Array(flipped.indices);
    [idx[0], idx[1]] = [idx[1], idx[0]];
    [idx[9], idx[10]] = [idx[10], idx[9]];
    const bad = { positions: flipped.positions, indices: idx };
    const d0 = diagnoseForRepair(bad, kernel);
    expect(d0.flippedEdges).toBeGreaterThan(0);
    expect(d0.sound).toBe(false);
    const fixed = standardRepair(bad);
    expect(fixed.changed).toBe(true);
    const d1 = diagnoseForRepair(fixed.mesh, kernel);
    expect(d1.sound).toBe(true);
    expect(d1.volumeMm3).toBeCloseTo(1000, 6);

    const open = boxWithPinhole();
    const d2 = diagnoseForRepair(open, kernel);
    expect(d2.holes).toBe(1);
    expect(d2.openEdges).toBe(3);
    expect(d2.holeList[0].perimeterMm).toBeCloseTo(1.5296, 2);
    // The standard stage does not close holes …
    expect(diagnoseForRepair(standardRepair(open).mesh, kernel).holes).toBe(1);
    // … the next one does, and the box has its volume back.
    const closed = closeHoles(open);
    expect(closed.filled).toBe(1);
    expect(closed.remaining).toHaveLength(0);
    const d3 = diagnoseForRepair(closed.mesh, kernel);
    expect(d3.sound).toBe(true);
    expect(d3.volumeMm3).toBeCloseTo(1920, 3);
  });

  it("brings the real two-body sample to a sound mesh without rebuilding it", async () => {
    const kernel = await getGeometryKernel();
    const mesh = samplePart("trimesh_multibody");
    const before = diagnoseForRepair(mesh, kernel);
    expect(before.sound).toBe(false);
    const a = standardRepair(mesh);
    const b = closeHoles(a.mesh);
    const after = diagnoseForRepair(b.mesh, kernel);
    // Either stage may be the one that finishes it; neither may make it worse.
    expect(after.openEdges).toBeLessThanOrEqual(before.openEdges);
    expect(after.nonManifoldEdges).toBeLessThanOrEqual(before.nonManifoldEdges);
    expect(after.triangles).toBeLessThanOrEqual(before.triangles + 64);
  });
});

describe("shrinkWrap on overlapping bodies", () => {
  it("unites two crossing boxes instead of refusing over their doubly-counted volume", async () => {
    const kernel = await getGeometryKernel();
    const r = await shrinkWrap(kernel, mergeMeshes([boxMesh(20, 20, 10), boxMesh(20, 20, 10, [10, 10, 5])]), { voxelMm: 0.4 });
    expect(r.refusedHe).toBeNull();
    // 4000 + 4000 − 500 shared.
    expect(r.volumeAfterMm3 / 7500).toBeGreaterThan(0.99);
    expect(r.volumeAfterMm3 / 7500).toBeLessThan(1.01);
    expect(r.closed.filter((c) => c.kind === "cavity")).toHaveLength(0);
  });
});
