import { describe, expect, it } from "vitest";
import { getGeometryKernel } from "@/lib/geometry/kernel";
import type { MeshData } from "@/lib/geometry/meshData";
import { weldMesh } from "@/lib/geometry/repair/repair";
import { findSelfIntersections } from "@/lib/geometry/repair/selfIntersection";
import { analyzeTopology } from "@/lib/geometry/repair/topology";
import { checkPart } from "../checks";
import { defaultDesignRulesFor, getMjfMachine, getMjfMaterial } from "../profiles";
import { closeHoles, diagnoseForRepair, standardRepair } from "../repairWizard";
import { samplePart } from "./sampleParts";

/** A real part with triangles taken out, the way a damaged export arrives. */
function without(mesh: MeshData, drop: (t: number, z: [number, number, number]) => boolean): MeshData {
  const kept: number[] = [];
  for (let t = 0; t < mesh.indices.length / 3; t++) {
    const tri = [mesh.indices[t * 3], mesh.indices[t * 3 + 1], mesh.indices[t * 3 + 2]];
    const z = tri.map((v) => mesh.positions[v * 3 + 2]) as [number, number, number];
    if (!drop(t, z)) kept.push(...tri);
  }
  return { positions: mesh.positions, indices: new Uint32Array(kept) };
}

describe("repair wizard: closing holes on real parts", () => {
  it("does not close two holes that touch at a point with a fin of no thickness", async () => {
    const kernel = await getGeometryKernel();
    // Every 40th triangle of the bracket is missing; two pairs of the holes
    // share a corner. Their patches used to share a chord: four faces on one
    // edge, read by the check as a 0.08 mm wall and by any other program as
    // a non-manifold file, while the wizard said "closed and ready".
    const holed = without(samplePart("trimesh_idler_riser"), (t) => t % 40 === 7);
    const stage = closeHoles(standardRepair(holed).mesh);
    expect(stage.changed).toBe(true);
    expect(stage.filled).toBeGreaterThan(30);
    // Compared by position, no edge carries more than two faces.
    expect(analyzeTopology(weldMesh(stage.mesh, 1e-5)).nonManifoldEdgeCount).toBe(0);
    // The holes it could not close cleanly are still open and still counted.
    const d = diagnoseForRepair(stage.mesh, kernel);
    expect(d.holes).toBe(stage.remaining.length);
    expect(d.holes).toBeGreaterThan(0);
    expect(stage.notesHe.join(" ")).toContain("דופן כפולה");
    // And what was patched is not thinner than the bracket ever was.
    const report = checkPart(stage.mesh, getMjfMachine("hpJetFusion5620"), getMjfMaterial("pa12"), defaultDesignRulesFor("pa12"), { maxVoxels: 300_000 });
    expect(report.findings.find((f) => f.id === "thinWall")).toBeUndefined();
  });

  it("refuses to patch an opening when the patch would cut through the part", () => {
    // The whole top face of the machined part is gone: a flat patch across
    // it covers the pockets and crosses their walls.
    const mesh = samplePart("trimesh_featuretype");
    let top = -Infinity;
    for (let i = 2; i < mesh.positions.length; i += 3) top = Math.max(top, mesh.positions[i]);
    const open = without(mesh, (_t, z) => z.every((v) => v > top - 0.01));
    expect(analyzeTopology(open).boundaryLoops.length).toBeGreaterThan(0);
    const stage = closeHoles(open);
    expect(stage.changed).toBe(false);
    expect(stage.mesh).toBe(open);
    expect(stage.notesHe[0]).toContain("חוצים פאות");
    expect(findSelfIntersections(stage.mesh, 50).pairCount).toBe(0);
  });
});
