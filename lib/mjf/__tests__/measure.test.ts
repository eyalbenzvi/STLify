import { describe, expect, it } from "vitest";
import { getGeometryKernel } from "@/lib/geometry/kernel";
import { boxMesh, hollowBoxMesh, mergeMeshes } from "@/lib/testing/meshFixtures";
import { massProperties, massWithTrappedPowder } from "../massProperties";
import { MeasureContext, angleBetweenFacesDeg, centerToCenter, faceToFace, freeDistance, pointToPlane } from "../measure";
import { circumscribedCylinder } from "../ruleFixes";
import { sliceMesh } from "../section";
import { samplePart } from "./sampleParts";

describe("measurement (F-16)", () => {
  it("measures a known box to 0.01 mm: faces, point to plane, angle, wall, free distance", () => {
    const ctx = new MeasureContext(boxMesh(40, 25, 10, [3, -2, 7]));
    const left = ctx.faceAt({ x: 3, y: 10, z: 12 }), right = ctx.faceAt({ x: 43, y: 5, z: 9 }), top = ctx.faceAt({ x: 20, y: 10, z: 17 });
    if (!left || !right || !top) throw new Error("faces not found");
    const d = faceToFace(left, right);
    expect(d.parallel).toBe(true);
    expect(d.distanceMm).toBeCloseTo(40, 2);
    expect(d.to.x).toBeCloseTo(43, 2);
    expect(angleBetweenFacesDeg(left, top)).toBeCloseTo(90, 3);
    expect(faceToFace(left, top).parallel).toBe(false);
    expect(faceToFace(left, top).distanceMm).toBeCloseTo(0, 6);
    expect(pointToPlane({ x: 15.5, y: 0, z: 9 }, left).distanceMm).toBeCloseTo(12.5, 6);
    expect(ctx.wallAt({ x: 20, y: 10, z: 17 }, { x: 0, y: 0, z: 1 })).toBeCloseTo(10, 3);
    const f = freeDistance({ x: 0, y: 0, z: 0 }, { x: 10, y: 10, z: 10 });
    expect(f.distanceMm).toBeCloseTo(17.3205, 3);
    expect(f.dx).toBe(10);
  });

  it("reports fitted and max-inscribed hole diameters within 0.05 mm, and centre to centre", async () => {
    const kernel = await getGeometryKernel();
    // Inscribed 24-gons of Ø5: the fitted circle is 5.00, the pin that passes is smaller.
    const s = kernel.box(60, 30, 6).subtract(kernel.cylinder(2.5, 8, 24).translate(15, 15, -1)).subtract(circumscribedCylinder(kernel, 5, 8, 24).translate(45, 15, -1));
    const mesh = s.toMeshData();
    s.dispose();
    const ctx = new MeasureContext(mesh);
    const a = ctx.holeAt({ x: 17.5, y: 15, z: 3 }), b = ctx.holeAt({ x: 45, y: 17.5, z: 6 });
    if (!a || !b) throw new Error("holes not found");
    expect(Math.abs(a.radiusMm * 2 - 5)).toBeLessThan(0.05);
    expect(a.inscribedRadiusMm * 2).toBeCloseTo(5 * Math.cos(Math.PI / 24), 3);
    // The circumscribing cutter: a 5.00 pin passes.
    expect(b.inscribedRadiusMm * 2).toBeCloseTo(5, 3);
    expect(centerToCenter(a, b).distanceMm).toBeCloseTo(30, 3);
    expect(centerToCenter(a, b).parallelAxes).toBe(true);
    // Away from any hole there is nothing to report.
    expect(ctx.holeAt({ x: 30, y: 5, z: 6 })).toBeNull();
  });

  it("measures a real part: the plate's thickness between its two large faces", () => {
    const mesh = samplePart("trimesh_plate_holes");
    const ctx = new MeasureContext(mesh);
    // Pick the two largest flat faces by probing the corners of the top and bottom.
    const probes = [0.5, 12.2].map((z) => ctx.faceAt({ x: 1, y: 1, z }));
    const faces = [ctx.faceAt({ x: 1, y: 1, z: 12.7 }), ctx.faceAt({ x: 1, y: 1, z: 0 })];
    expect(probes.every((f) => f !== null)).toBe(true);
    if (!faces[0] || !faces[1]) throw new Error("faces not found");
    const d = faceToFace(faces[0], faces[1]);
    expect(d.distanceMm).toBeGreaterThan(0);
    expect(d.distanceMm).toBeLessThanOrEqual(12.7 + 1e-3);
  });
});

describe("live section (F-16)", () => {
  it("gives the analytic section area, with cavities as holes", () => {
    expect(sliceMesh(boxMesh(40, 25, 10), "z", 5).areaMm2).toBeCloseTo(1000, 3);
    expect(sliceMesh(boxMesh(40, 25, 10), "x", 12).areaMm2).toBeCloseTo(250, 3);
    const hollow = sliceMesh(hollowBoxMesh(30, 20), "y", 15);
    expect(hollow.loops).toHaveLength(2);
    expect(hollow.loops.map((l) => l.depth).sort()).toEqual([0, 1]);
    expect(hollow.areaMm2).toBeCloseTo(900 - 400, 3);
    // Outside the part, and through a slot between two bodies.
    expect(sliceMesh(boxMesh(40, 25, 10), "z", 11).loops).toHaveLength(0);
    expect(sliceMesh(mergeMeshes([boxMesh(10, 10, 10), boxMesh(10, 10, 10, [12, 0, 0])]), "z", 5).areaMm2).toBeCloseTo(200, 3);
    expect(sliceMesh(samplePart("nasa_mars2020_sample_tube"), "z", 70).openSegments).toBe(0);
  });
});

describe("mass with trapped powder (F-30)", () => {
  it("adds the powder and moves the centre of gravity toward the cavity", () => {
    const outer = boxMesh(30, 30, 30);
    const cavity = boxMesh(10, 10, 10, [15, 10, 10], true);
    const m = massProperties(mergeMeshes([outer, cavity]));
    const r = massWithTrappedPowder(m, 1.01, 0.425, [{ volumeMm3: 1000, centroid: { x: 20, y: 15, z: 15 } }]);
    expect(r.fusedGrams).toBeCloseTo(26 * 1.01, 6);
    expect(r.powderGrams).toBeCloseTo(0.425, 6);
    // Fused centroid: (27000·15 − 1000·20) / 26000; then pulled back toward x = 20 by the powder.
    const fusedX = (27000 * 15 - 1000 * 20) / 26000;
    expect(m.centerMm.x).toBeCloseTo(fusedX, 4);
    expect(r.centerMm.x).toBeCloseTo((fusedX * 26.26 + 20 * 0.425) / 26.685, 4);
    expect(r.centerMm.y).toBeCloseTo(15, 4);
  });
});
