import { describe, expect, it } from "vitest";
import { MeshBvh } from "@/lib/geometry/bvh";
import { getGeometryKernel, type GeometryKernel, type Solid } from "@/lib/geometry/kernel";
import type { MeshData } from "@/lib/geometry/meshData";
import { analyzeTopology } from "@/lib/geometry/repair/topology";
import { boxMesh, hollowBoxMesh, mergeMeshes } from "@/lib/testing/meshFixtures";
import { analyzeBodies, voxelOverlapMm3 } from "../bodies";
import { checkPart } from "../checks";
import { buildAdjacency, findCircularRims, findSmallDetails, fitCircle2d, planarRegions } from "../features";
import { massProperties } from "../massProperties";
import { analyzeMeshQuality, cleanMeshQuality } from "../meshQuality";
import { DEFAULT_DESIGN_RULES, defaultDesignRulesFor, designRulesFor, getMjfMachine, getMjfMaterial } from "../profiles";
import { circumscribedCylinder, enlargeHoles, exactOverlapMm3, unionBodies } from "../ruleFixes";
import { splitComponents } from "@/lib/geometry/repair/cleanup";
import { SAMPLE_NAMES, samplePart } from "./sampleParts";

const machine = getMjfMachine("hpJetFusion5620");
const check = (mesh: MeshData, materialId = "pa12") =>
  checkPart(mesh, machine, getMjfMaterial(materialId), defaultDesignRulesFor(materialId), { maxVoxels: 300_000 });
const find = (r: ReturnType<typeof check>, id: string) => r.findings.find((f) => f.id === id);

function toMesh(s: Solid): MeshData {
  const m = s.toMeshData();
  s.dispose();
  return m;
}

/** A 40×30×T plate with holes drilled down from the top (z = T). */
function plateWithHoles(kernel: GeometryKernel, thick: number, holes: { x: number; y: number; d: number; depth?: number }[]): MeshData {
  let s = kernel.box(40, 30, thick);
  for (const h of holes) {
    const depth = h.depth ?? thick + 2;
    const z = h.depth ? thick - h.depth : -1;
    s = s.subtract(circumscribedCylinder(kernel, h.d, depth + (h.depth ? 1 : 0), 48).translate(h.x, h.y, z));
  }
  return toMesh(s);
}

describe("design rules per material (F-32)", () => {
  it("ships the corrected defaults and stricter TPU values", () => {
    expect(DEFAULT_DESIGN_RULES.minBodyClearanceMm).toBe(0.7);
    expect(DEFAULT_DESIGN_RULES.minEmbossMm).toBe(1);
    expect(DEFAULT_DESIGN_RULES.minHoleClosedMm).toBe(0.5);
    expect(DEFAULT_DESIGN_RULES.blindHoleDepthRatio).toBe(3);
    expect(DEFAULT_DESIGN_RULES.shallowFaceAngleDeg).toBe(20);
    const tpu = defaultDesignRulesFor("tpu01");
    expect(tpu.minWallErrorMm).toBe(1);
    expect(tpu.minBodyClearanceMm).toBe(1);
    // A user's edit wins over the default; junk is ignored.
    expect(designRulesFor("tpu01", { minEmbossMm: 1.5, minHoleDiameterMm: Number.NaN }).minEmbossMm).toBe(1.5);
    expect(designRulesFor("tpu01", { minHoleDiameterMm: Number.NaN }).minHoleDiameterMm).toBe(1);
  });

  it("judges the same 0.8 mm wall as a warning in PA12 and an error in TPU", () => {
    const sheet = boxMesh(50, 50, 0.8);
    expect(find(check(sheet, "pa12"), "thinWall")?.severity).toBe("warn");
    expect(find(check(sheet, "tpu01"), "thinWall")?.severity).toBe("error");
  });

  it("fits a circle exactly", () => {
    const pts: [number, number][] = [];
    for (let i = 0; i < 12; i++) pts.push([3 + 2.5 * Math.cos(i * 0.5), -1 + 2.5 * Math.sin(i * 0.5)]);
    const c = fitCircle2d(pts);
    expect(c?.cx).toBeCloseTo(3, 9);
    expect(c?.cy).toBeCloseTo(-1, 9);
    expect(c?.r).toBeCloseTo(2.5, 9);
    expect(c?.maxResidual).toBeLessThan(1e-9);
  });

  it("recognises a through hole, a blind hole and a pin with their sizes", async () => {
    const kernel = await getGeometryKernel();
    const pin = kernel.cylinder(1.5, 12, 48).translate(30, 15, 6);
    const base = kernel.fromMeshData(plateWithHoles(kernel, 6, [{ x: 10, y: 10, d: 5 }, { x: 20, y: 20, d: 4, depth: 3 }])).solid;
    const mesh = toMesh(base.union(pin));
    const rims = findCircularRims(mesh, buildAdjacency(mesh), new MeshBvh(mesh));
    const through = rims.find((r) => r.kind === "hole" && !r.blind);
    const blind = rims.find((r) => r.kind === "hole" && r.blind);
    const boss = rims.find((r) => r.kind === "boss");
    expect(rims).toHaveLength(3);
    // The cutter circumscribes the nominal circle: a 5.00 mm pin passes.
    expect((through?.inscribedRadiusMm ?? 0) * 2).toBeCloseTo(5, 3);
    expect((through?.radiusMm ?? 0) * 2).toBeCloseTo(5 / Math.cos(Math.PI / 48), 3);
    expect(through?.depthMm).toBeCloseTo(6, 3);
    expect((blind?.inscribedRadiusMm ?? 0) * 2).toBeCloseTo(4, 3);
    expect(blind?.depthMm).toBeCloseTo(3, 3);
    expect((boss?.radiusMm ?? 0) * 2).toBeCloseTo(3, 3);
    expect(boss?.depthMm).toBeCloseTo(12, 3);
    // Six flat faces of the plate plus the hole floor and the pin tip.
    const planes = planarRegions(mesh, buildAdjacency(mesh)).regions.filter((r) => r.areaMm2 > 5);
    expect(planes.length).toBe(8);
  });

  it("flags small holes, deep blind holes and thin pins, each with a proposal", async () => {
    const kernel = await getGeometryKernel();
    const holes = check(plateWithHoles(kernel, 6, [{ x: 10, y: 10, d: 0.8 }, { x: 20, y: 10, d: 0.4 }, { x: 30, y: 20, d: 1 }]));
    const small = find(holes, "small-hole");
    expect(small?.holes).toHaveLength(2);
    expect(small?.fix).toBe("enlargeHoles");
    expect(small?.detailHe).toContain("2 חורים");
    expect(small?.markTriangles?.length).toBeGreaterThan(50);
    // A hole drawn at exactly 1.0 mm is not flagged.
    expect(small?.holes?.every((h) => h.diameterMm < 0.9)).toBe(true);

    const deep = check(plateWithHoles(kernel, 20, [{ x: 10, y: 10, d: 3, depth: 14 }, { x: 25, y: 15, d: 6, depth: 14 }]));
    expect(find(deep, "deep-blind-hole")?.detailHe).toContain("פי 4.7");
    expect(find(deep, "deep-blind-hole")?.fixHintHe).toContain("9.0");

    const pins = kernel.box(40, 30, 4)
      .union(kernel.cylinder(0.8, 14, 32).translate(10, 15, 4)) // Ø1.6 × 14: long and thin
      .union(kernel.cylinder(0.8, 6, 32).translate(20, 15, 4)) // Ø1.6 × 6: fine
      .union(kernel.cylinder(0.4, 3, 32).translate(30, 15, 4)); // Ø0.8: too thin at any length
    const pinReport = check(toMesh(pins));
    expect(find(pinReport, "thin-pin")?.instances).toHaveLength(2);
    expect(find(pinReport, "thin-pin")?.fixHintHe).toBeTruthy();
  });

  it("flags a 0.6 mm raised detail but not a 1.2 mm one", async () => {
    const kernel = await getGeometryKernel();
    const low = toMesh(kernel.box(40, 30, 5).union(kernel.box(6, 2, 0.6).translate(10, 10, 5)));
    const high = toMesh(kernel.box(40, 30, 5).union(kernel.box(6, 2, 1.2).translate(10, 10, 5)));
    expect(find(check(low), "small-emboss")?.detailHe).toContain("0.60");
    expect(find(check(high), "small-emboss")).toBeUndefined();
  });

  it("does not call a step, a shoulder or a groove facet a small detail", async () => {
    const kernel = await getGeometryKernel();
    // A 0.6 mm step along one edge, and a 0.5 mm shoulder across the plate:
    // both lie under 1 mm from a parallel face, neither is lettering.
    const edgeStep = toMesh(kernel.box(40, 30, 5).union(kernel.box(6, 2, 0.6).translate(0, 0, 5)));
    const shoulder = toMesh(kernel.box(40, 30, 5).union(kernel.box(3, 30, 0.5).translate(18, 0, 5)));
    expect(find(check(edgeStep), "small-emboss")).toBeUndefined();
    expect(find(check(shoulder), "small-emboss")).toBeUndefined();
    // A sunken pocket and a ring-shaped one (the middle of an "O") are details.
    const pocket = toMesh(kernel.box(40, 30, 5).subtract(kernel.box(6, 2, 0.6).translate(10, 10, 4.4)));
    const ring = toMesh(kernel.box(40, 30, 5).subtract(kernel.box(6, 6, 0.6).translate(10, 10, 4.4)).union(kernel.box(2, 2, 0.6).translate(12, 12, 4.4)));
    expect(find(check(pocket), "small-emboss")?.detailHe).toContain("0.60");
    expect(find(check(ring), "small-emboss")?.detailHe).toContain("0.60");
  });

  it("on the sample parts, only the engraved housing has small details", () => {
    const adjOf = (name: string) => {
      const mesh = samplePart(name);
      const adj = buildAdjacency(mesh);
      return findSmallDetails(mesh, adj, planarRegions(mesh, adj), DEFAULT_DESIGN_RULES.minEmbossMm);
    };
    // Machined steps, tyre treads and the turned grooves of the tube used to
    // be reported here (2, 23 and 97 "details").
    for (const name of SAMPLE_NAMES) {
      if (name === "trimesh_adis16480_housing") continue;
      expect(adjOf(name), name).toHaveLength(0);
    }
    // "ADIS16480" engraved 0.13 mm deep.
    const text = adjOf("trimesh_adis16480_housing");
    expect(text.length).toBeGreaterThanOrEqual(6);
    for (const d of text) expect(d.heightMm).toBeCloseTo(0.13, 1);
  });

  it("flags shallow faces and proposes the turn that removes them", async () => {
    const kernel = await getGeometryKernel();
    // A wedge: the sloped top is 10° off the bed.
    const rise = 40 * Math.tan((10 * Math.PI) / 180);
    const wedge = toMesh(kernel.extrude([[[0, 0], [40, 0], [40, 2 + rise], [0, 2]]], 30).rotate(90, 0, 0));
    const f = find(check(wedge), "shallow-face");
    expect(f?.detailHe).toContain("10°");
    expect(f?.fix).toBe("reorient");
    expect(f?.fixRotation).toHaveLength(9);
    // Nothing is flagged on a plain box, and a part under 5 mm is "tiny".
    expect(find(check(boxMesh(40, 30, 6)), "shallow-face")).toBeUndefined();
    expect(find(check(boxMesh(4, 3, 2)), "tiny-part")?.fixHintHe).toContain("כלוב");
  });

  it("drills small holes out so the nominal pin passes, and refuses when a wall would get too thin", async () => {
    const kernel = await getGeometryKernel();
    const mesh = plateWithHoles(kernel, 6, [{ x: 10, y: 10, d: 0.6 }]);
    const small = find(check(mesh), "small-hole");
    const out = enlargeHoles(kernel, mesh, small?.holes ?? [], 1, 0.5);
    expect(out.refusedHe).toBeNull();
    const rim = findCircularRims(out.mesh, buildAdjacency(out.mesh), new MeshBvh(out.mesh))[0];
    expect(rim.inscribedRadiusMm * 2).toBeGreaterThanOrEqual(1 - 1e-4);
    expect(rim.inscribedRadiusMm * 2).toBeLessThan(1.01);
    // π/4 · (1² − 0.6²) · 6 of material removed (polygon area is a little larger).
    expect(out.volumeBeforeMm3 - out.volumeAfterMm3).toBeGreaterThan(3.0);
    expect(out.volumeBeforeMm3 - out.volumeAfterMm3).toBeLessThan(3.1);
    expect(find(check(out.mesh), "small-hole")).toBeUndefined();

    // 0.6 mm hole whose edge is 0.55 mm from the side: at Ø1.0 the wall is 0.35 mm.
    const tight = plateWithHoles(kernel, 6, [{ x: 0.85, y: 15, d: 0.6 }]);
    const refused = enlargeHoles(kernel, tight, find(check(tight), "small-hole")?.holes ?? [], 1, 0.5);
    expect(refused.refusedHe).toContain("0.5");
    expect(refused.mesh).toBe(tight);
  });
});

describe("mesh quality (F-31)", () => {
  /** A box whose top face carries a zero-area "cap" triangle on its diagonal. */
  function boxWithCap(): MeshData {
    const box = boxMesh(10, 10, 10);
    // Top face is [4,5,6,7] → triangles (4,5,6) and (4,6,7); m sits on 4–6.
    const positions = new Float32Array([...box.positions, 5, 5, 10]);
    const m = 8;
    const indices: number[] = [];
    for (let t = 0; t < box.indices.length; t += 3) {
      const tri = [box.indices[t], box.indices[t + 1], box.indices[t + 2]];
      if (tri.join() === "4,5,6") indices.push(4, 5, m, 5, 6, m, 4, m, 6);
      else indices.push(...tri);
    }
    return { positions, indices: new Uint32Array(indices) };
  }

  it("counts degenerate triangles and removes them without opening the mesh", () => {
    const mesh = boxWithCap();
    expect(analyzeTopology(mesh).boundaryEdgeCount).toBe(0);
    const q = analyzeMeshQuality(mesh, 0.01, 1000);
    expect(q.degenerate).toHaveLength(1);
    expect(find(check(mesh), "degenerate-tris")?.fix).toBe("cleanMesh");
    const out = cleanMeshQuality(mesh, 0.01, 1000);
    expect(out.refusedHe).toBeNull();
    expect(out.flippedCaps).toBe(1);
    expect(out.after.degenerate).toHaveLength(0);
    expect(analyzeTopology(out.mesh).boundaryEdgeCount).toBe(0);
    expect(massProperties(out.mesh).volumeMm3).toBeCloseTo(1000, 6);
  });

  it("welds a vertex pair 0.002 mm apart and reports the short edge", () => {
    const box = boxMesh(10, 10, 10);
    // Split corner 6 into two vertices 0.002 mm apart, joined by two needle triangles.
    const positions = new Float32Array([...box.positions, 10, 10 - 0.002, 10]);
    const indices = Array.from(box.indices);
    // Face [2,3,7,6] → (2,3,7),(2,7,6): move the second to the twin vertex and stitch.
    for (let t = 0; t < indices.length; t += 3) {
      if (indices.slice(t, t + 3).join() === "2,7,6") indices.splice(t, 3, 2, 7, 8, 7, 6, 8);
    }
    for (let t = 0; t < indices.length; t += 3) {
      if (indices.slice(t, t + 3).join() === "1,2,6") indices.splice(t, 3, 1, 2, 8, 1, 8, 6);
    }
    const mesh = { positions, indices: new Uint32Array(indices) };
    expect(analyzeTopology(mesh).boundaryEdgeCount).toBe(0);
    const q = analyzeMeshQuality(mesh, 0.01, 1000);
    expect(q.shortEdgeCount).toBe(1);
    expect(q.shortestEdgeMm).toBeCloseTo(0.002, 5);
    const out = cleanMeshQuality(mesh, 0.01, 1000);
    expect(out.refusedHe).toBeNull();
    expect(out.after.shortEdgeCount).toBe(0);
    expect(out.weldedVertices).toBe(1);
    expect(analyzeTopology(out.mesh).boundaryEdgeCount).toBe(0);
  });

  it("never makes a real sample part worse", () => {
    for (const name of SAMPLE_NAMES) {
      const mesh = samplePart(name);
      const before = analyzeTopology(mesh);
      const out = cleanMeshQuality(mesh, 0.01, 1000);
      const after = analyzeTopology(out.mesh);
      expect(after.boundaryEdgeCount, name).toBeLessThanOrEqual(before.boundaryEdgeCount);
      expect(after.nonManifoldEdgeCount, name).toBeLessThanOrEqual(before.nonManifoldEdgeCount);
      const v0 = massProperties(mesh).volumeMm3, v1 = massProperties(out.mesh).volumeMm3;
      expect(Math.abs(v1 - v0), name).toBeLessThanOrEqual(Math.max(1e-3, v0 * 1e-4));
      if (out.refusedHe) expect(out.mesh, name).toBe(mesh);
    }
  });
});

describe("bodies (F-33)", () => {
  it("measures the overlap of two boxes within 2% on voxels and exactly with the kernel", async () => {
    const kernel = await getGeometryKernel();
    // Two 20 mm cubes sharing a 10×10×10 corner: 1000 mm³.
    const a = boxMesh(20, 20, 20), b = boxMesh(20, 20, 20, [10, 10, 10]);
    const [ca, cb] = splitComponents(mergeMeshes([a, b]));
    expect(voxelOverlapMm3(ca, cb, 200_000).volumeMm3 / 1000).toBeGreaterThan(0.98);
    expect(voxelOverlapMm3(ca, cb, 200_000).volumeMm3 / 1000).toBeLessThan(1.02);
    expect(exactOverlapMm3(kernel, a, b)).toBeCloseTo(1000, 3);
    const r = checkPart(mergeMeshes([a, b]), machine, getMjfMaterial("pa12"), DEFAULT_DESIGN_RULES, {
      maxVoxels: 300_000,
      exactOverlap: (x, y) => exactOverlapMm3(kernel, x, y),
    });
    const f = r.findings.find((x) => x.id === "bodies-overlap");
    expect(f?.detailHe).toContain("1.00 סמ״ק");
    expect(f?.fix).toBe("unionBodies");

    const merged = unionBodies(kernel, mergeMeshes([a, b]));
    expect(merged.refusedHe).toBeNull();
    expect(merged.volumeAfterMm3).toBeCloseTo(15000, 2);
    expect(splitComponents(merged.mesh)).toHaveLength(1);
  });

  it("reports the smallest gap between bodies against the 0.7 mm clearance", () => {
    const pairs = (gap: number) => analyzeBodies(mergeMeshes([boxMesh(20, 20, 20), boxMesh(10, 10, 10, [20 + gap, 5, 5])]), { nearMm: 0.7 }).pairs;
    expect(pairs(0.6)[0].gapMm).toBeCloseTo(0.6, 4);
    expect(pairs(0.6)[0].overlapMm3).toBe(0);
    expect(pairs(0.8)).toHaveLength(0);
    // 0.6 mm was fine under the old 0.5 mm rule; it is a finding now.
    const r = check(mergeMeshes([boxMesh(20, 20, 20), boxMesh(10, 10, 10, [20.6, 5, 5])]));
    expect(find(r, "bodyClearance")?.detailHe).toContain("0.60");
    expect(find(r, "bodyClearance")?.detailHe).toContain("מינימום 0.7");
  });
});

describe("every finding proposes something", () => {
  it("on all ten sample parts", () => {
    for (const name of SAMPLE_NAMES) {
      for (const f of check(samplePart(name)).findings) {
        expect(f.fix !== null || !!f.fixHintHe || f.id === "meshNonManifold" || f.id === "meshOpen", `${name}: ${f.id}`).toBe(true);
      }
    }
  });
});

describe("overlapping bodies and the powder check", () => {
  it("does not read the shared region of two overlapping bodies as trapped powder", () => {
    const r = check(mergeMeshes([boxMesh(20, 20, 20), boxMesh(20, 20, 20, [10, 10, 10])]));
    expect(find(r, "trappedPowder")).toBeUndefined();
    expect(r.trappedPowderGrams).toBe(0);
    expect(r.printable).toBe(true);
  });
});

describe("cavities are not bodies", () => {
  it("counts a hollow box as one body with trapped powder, not as two overlapping bodies", () => {
    const r = check(hollowBoxMesh(30, 20));
    expect(r.bodyCount).toBe(1);
    expect(find(r, "bodies-overlap")).toBeUndefined();
    expect(find(r, "multiBody")).toBeUndefined();
    expect(find(r, "trappedPowder")?.severity).toBe("error");
  });
});
