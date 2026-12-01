import { describe, expect, it } from "vitest";
import { MeshBvh } from "@/lib/geometry/bvh";
import { getGeometryKernel, liveSolidCount } from "@/lib/geometry/kernel";
import { boxMesh } from "@/lib/testing/meshFixtures";
import { CUT_DEFAULTS, cutWithConnectors, placePins, sectionIslands, suggestCut, type CutSettings } from "../cutConnect";
import { buildAdjacency, findCircularRims } from "../features";
import { massProperties } from "../massProperties";
import { samplePart } from "./sampleParts";

const base: CutSettings = { axis: "x", offsetMm: 30, connector: "pins", fitMm: 0.4, pinDiameterMm: 5, pinLengthMm: 6, pinCount: 0 };
const rims = (mesh: Parameters<typeof buildAdjacency>[0]) => findCircularRims(mesh, buildAdjacency(mesh), new MeshBvh(mesh));

describe("cut with connectors (F-12)", () => {
  it("cuts a block in two closed halves whose volumes add up, with pins and matching holes", async () => {
    const kernel = await getGeometryKernel();
    const live = liveSolidCount();
    const r = cutWithConnectors(kernel, boxMesh(60, 30, 20), base);
    expect(r.refusedHe).toBeNull();
    expect(liveSolidCount()).toBe(live);
    expect(r.islands).toBe(1);
    expect(r.pinCount).toBe(2);
    expect(Math.abs(r.volumeHalvesMm3 - 36000) / 36000).toBeLessThan(0.005);
    const [a, b] = r.pieces.map((p) => p.mesh);
    // A = x < 30 with pins sticking 6 mm past the plane; B keeps its outline.
    expect(massProperties(a).sizeMm.x).toBeCloseTo(36, 3);
    expect(massProperties(b).sizeMm.x).toBeCloseTo(30, 3);
    // Pins: nominal 5.00 mm. Holes: a 5.40 mm pin passes (circumscribed polygon).
    const pinRims = rims(a).filter((x) => x.kind === "boss" && Math.abs(x.radiusMm * 2 - 5) < 0.05);
    const holeRims = rims(b).filter((x) => x.kind === "hole" && x.depthMm > 5);
    expect(pinRims.length).toBe(2);
    expect(holeRims.length).toBe(2);
    for (const h of holeRims) {
      expect(h.inscribedRadiusMm * 2).toBeCloseTo(5.4, 2);
      // Diametral clearance, taken entirely from the hole.
      expect(h.inscribedRadiusMm * 2 - 5).toBeCloseTo(CUT_DEFAULTS.slipFitMm, 2);
      expect(h.blind).toBe(true);
    }
    // Volume bookkeeping: A gains two pins, B loses two holes.
    const pinVolume = massProperties(a).volumeMm3 - 30 * 30 * 20;
    expect(pinVolume).toBeGreaterThan(2 * Math.PI * 2.5 ** 2 * 6 * 0.9);
    expect(pinVolume).toBeLessThan(2 * Math.PI * 2.5 ** 2 * 6);
    expect(massProperties(b).volumeMm3).toBeLessThan(18000 - 2 * Math.PI * 2.7 ** 2 * 6);
  });

  it("keeps pins off the edge and off-centre, so the halves cannot go together turned around", () => {
    const island = sectionIslands([[[0, 0], [30, 0], [30, 20], [0, 20]]])[0];
    expect(island.areaMm2).toBeCloseTo(600, 6);
    const margin = 2.5 + CUT_DEFAULTS.edgeBeyondRadiusMm;
    const { points } = placePins(island, 2, margin, 8);
    expect(points).toHaveLength(2);
    for (const [x, y] of points) {
      expect(Math.min(x, 30 - x, y, 20 - y)).toBeGreaterThanOrEqual(margin - 1e-6);
    }
    expect(Math.hypot(points[0][0] - points[1][0], points[0][1] - points[1][1])).toBeGreaterThanOrEqual(8);
    // Not a mirror pair through the centre (15, 10).
    expect(Math.hypot((points[0][0] + points[1][0]) / 2 - 15, (points[0][1] + points[1][1]) / 2 - 10)).toBeGreaterThan(1);
    // A hole in the section is an edge too.
    const ring = sectionIslands([[[0, 0], [30, 0], [30, 30], [0, 30]], [[10, 10], [10, 20], [20, 20], [20, 10]]])[0];
    expect(ring.areaMm2).toBeCloseTo(800, 6);
    for (const [x, y] of placePins(ring, 2, margin, 8).points) expect(x > 10 - margin && x < 20 + margin && y > 10 - margin && y < 20 + margin).toBe(false);
  });

  it("makes holes in both halves and a loose dowel when asked", async () => {
    const kernel = await getGeometryKernel();
    const r = cutWithConnectors(kernel, boxMesh(60, 30, 20), { ...base, connector: "dowels", fitMm: 0.2 });
    expect(r.refusedHe).toBeNull();
    expect(r.pieces.map((p) => p.nameSuffix)).toEqual(["A", "B", "PIN"]);
    expect(r.pieces[2].quantity).toBe(2);
    // Both halves stay flat: neither is longer than its side of the cut.
    expect(massProperties(r.pieces[0].mesh).sizeMm.x).toBeCloseTo(30, 3);
    expect(massProperties(r.pieces[1].mesh).sizeMm.x).toBeCloseTo(30, 3);
    for (const piece of r.pieces.slice(0, 2)) {
      // (The chamfer at each mouth is a rim of its own, wider than the bore.)
      const holes = rims(piece.mesh).filter((x) => x.kind === "hole" && x.depthMm > 2.5 && Math.abs(x.inscribedRadiusMm * 2 - 5.2) < 0.05);
      expect(holes).toHaveLength(2);
      expect(holes[0].inscribedRadiusMm * 2).toBeCloseTo(5.2, 2);
    }
    const pin = massProperties(r.pieces[2].mesh);
    expect(pin.sizeMm.z).toBeCloseTo(6, 3);
    expect(pin.sizeMm.x).toBeCloseTo(5, 1);
  });

  it("refuses a pin that is too thin, too long, too near the edge, or deeper than the part", async () => {
    const kernel = await getGeometryKernel();
    const block = boxMesh(60, 30, 20);
    expect(cutWithConnectors(kernel, block, { ...base, pinDiameterMm: 3 }).refusedHe).toContain("מהמינימום (4");
    expect(cutWithConnectors(kernel, block, { ...base, pinLengthMm: 9 }).refusedHe).toContain("7.5");
    // A 60 × 30 × 6 plate cut across: the section is 30 × 6, a Ø5 pin needs 4 mm to each edge.
    const thin = cutWithConnectors(kernel, boxMesh(60, 30, 6), base);
    expect(thin.refusedHe).toContain("נדרשים 4.0 מ״מ");
    expect(thin.refusedHe).toMatch(/יש (2\.9|3\.0)/);
    expect(thin.pieces).toHaveLength(0);
    // Cut 4 mm from the end: no room behind a 6.5 mm hole.
    expect(cutWithConnectors(kernel, block, { ...base, offsetMm: 56 }).refusedHe).toContain("דק מדי");
    expect(cutWithConnectors(kernel, block, { ...base, offsetMm: 80 }).refusedHe).toContain("אינו חותך");
    // Without a connector the same thin plate cuts fine.
    expect(cutWithConnectors(kernel, boxMesh(60, 30, 6), { ...base, connector: "none" }).pieces).toHaveLength(2);
  });

  it("suggests a cut that makes both halves fit the chamber, and cuts real parts cleanly", async () => {
    const kernel = await getGeometryKernel();
    const long = boxMesh(500, 40, 30);
    const s = suggestCut(long, { x: 370, y: 274, z: 370 });
    expect(s.axis).toBe("x");
    expect(s.fits).toBe(true);
    expect(s.offsetMm).toBeGreaterThanOrEqual(130);
    expect(s.offsetMm).toBeLessThanOrEqual(370);
    for (const name of ["trimesh_featuretype", "trimesh_plate_holes", "nasa_fablab_artifact"]) {
      const mesh = samplePart(name);
      const cut = suggestCut(mesh, { x: 80, y: 80, z: 80 });
      const r = cutWithConnectors(kernel, mesh, { ...base, axis: cut.axis, offsetMm: cut.offsetMm });
      if (r.refusedHe) expect(r.pieces, name).toHaveLength(0);
      else {
        expect(Math.abs(r.volumeHalvesMm3 - r.volumeOriginalMm3) / r.volumeOriginalMm3, name).toBeLessThan(0.005);
        expect(r.pinCount, name).toBeGreaterThanOrEqual(r.islands);
      }
    }
  });
});
