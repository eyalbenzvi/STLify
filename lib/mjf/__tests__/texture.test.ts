import { describe, expect, it } from "vitest";
import { MeshBvh } from "@/lib/geometry/bvh";
import { getGeometryKernel } from "@/lib/geometry/kernel";
import { analyzeTopology } from "@/lib/geometry/repair/topology";
import { boxMesh } from "@/lib/testing/meshFixtures";
import { massProperties } from "../massProperties";
import { textureFace, type TextureSettings } from "../texture";
import { samplePart } from "./sampleParts";
import { suggestLabelFaces } from "../labels";

const top = { origin: [20, 10, 10] as [number, number, number], normal: [0, 0, 1] as [number, number, number] };
const dots: TextureSettings = { pattern: "dots", raised: true, depthMm: 0.4, pitchMm: 2 };

describe("textures (F-14, reduced scope)", () => {
  it("raises dots, sinks stripes and diamonds: watertight, with the analytic volume change", async () => {
    const kernel = await getGeometryKernel();
    const box = boxMesh(40, 20, 10);
    const bvh = new MeshBvh(box);
    for (const settings of [dots, { ...dots, pattern: "stripes", raised: false, depthMm: 0.6 }, { ...dots, pattern: "diamonds", raised: false, pitchMm: 3 }] as TextureSettings[]) {
      const r = textureFace(box, bvh, top, settings, 0.5);
      expect(r.refusedHe, settings.pattern).toBeNull();
      const mesh = r.mesh as NonNullable<typeof r.mesh>;
      const topo = analyzeTopology(mesh);
      expect(topo.boundaryEdgeCount + topo.nonManifoldEdgeCount + topo.inconsistentEdgeCount, settings.pattern).toBe(0);
      const s = kernel.fromMeshData(mesh);
      expect(s.status, settings.pattern).toBe("NoError");
      s.solid.dispose();
      expect(massProperties(mesh).volumeMm3, settings.pattern).toBeCloseTo(8000 + r.volumeChangeMm3, 2);
      expect(Math.sign(r.volumeChangeMm3)).toBe(settings.raised ? 1 : -1);
      expect(r.elements).toBeGreaterThan(5);
    }
    // Dots at a 2 mm pitch on 40 × 20 mm, staggered, with a 0.8 mm border: about 190.
    const r = textureFace(box, bvh, top, dots, 0.5);
    expect(r.elements).toBeGreaterThan(150);
    expect(r.elements).toBeLessThan(200);
    // Each dot is a 12-gon of Ø1: area 3·r²·… = 12 · ½ · 0.25 · sin(30°).
    expect(r.volumeChangeMm3 / r.elements).toBeCloseTo(0.75 * 0.4, 6);
    expect(massProperties(r.mesh as NonNullable<typeof r.mesh>).sizeMm.z).toBeCloseTo(10.4, 5);
  });

  it("refuses depth under 0.4 mm, pitch under 1.5 mm, a wall left too thin, and too many elements", () => {
    const sheet = boxMesh(40, 20, 1);
    const bvh = new MeshBvh(sheet);
    const onSheet = { origin: [20, 10, 1] as [number, number, number], normal: [0, 0, 1] as [number, number, number] };
    expect(textureFace(sheet, bvh, onSheet, { ...dots, depthMm: 0.3 }, 0.5).refusedHe).toContain("מהמינימום (0.4");
    expect(textureFace(sheet, bvh, onSheet, { ...dots, pitchMm: 1 }, 0.5).refusedHe).toContain("מהמינימום (1.5");
    // 1 mm sheet, sunk 0.6: 0.4 left, under 0.5.
    const thin = textureFace(sheet, bvh, onSheet, { ...dots, raised: false, depthMm: 0.6 }, 0.5);
    expect(thin.mesh).toBeNull();
    expect(thin.refusedHe).toContain("0.40 מ״מ");
    expect(thin.refusedHe).toContain("עומק 0.5");
    // Raised is fine on the same sheet.
    expect(textureFace(sheet, bvh, onSheet, { ...dots, depthMm: 0.6 }, 0.5).refusedHe).toBeNull();
    const big = boxMesh(200, 150, 10);
    const many = textureFace(big, new MeshBvh(big), { origin: [100, 75, 10], normal: [0, 0, 1] }, { ...dots, pitchMm: 1.5 }, 0.5);
    expect(many.refusedHe).toContain("הגדילו את הפסיעה");
  });

  it("textures a face of a real part without damaging the mesh, or refuses", () => {
    const part = samplePart("trimesh_featuretype");
    const bvh = new MeshBvh(part);
    const faces = suggestLabelFaces(part, bvh, 4, { mode: "deboss", capHeightMm: 3, depthMm: 0.5 });
    const before = analyzeTopology(part);
    for (const face of faces.slice(0, 3)) {
      const r = textureFace(part, bvh, face, { ...dots, pitchMm: 3 }, 0.5);
      if (!r.mesh) {
        expect(r.refusedHe).toBeTruthy();
        continue;
      }
      const after = analyzeTopology(r.mesh);
      expect(after.boundaryEdgeCount).toBe(before.boundaryEdgeCount);
      expect(after.nonManifoldEdgeCount).toBe(before.nonManifoldEdgeCount);
      expect(massProperties(r.mesh).volumeMm3).toBeCloseTo(massProperties(part).volumeMm3 + r.volumeChangeMm3, 0);
    }
  });
});
