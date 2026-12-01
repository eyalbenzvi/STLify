import { describe, expect, it } from "vitest";
import { boxMesh, hollowBoxMesh, mergeMeshes } from "@/lib/testing/meshFixtures";
import { checkChamberFit } from "../chamberFit";
import { checkPart } from "../checks";
import { massGrams, massProperties } from "../massProperties";
import { DEFAULT_DESIGN_RULES, getMjfMachine, getMjfMaterial } from "../profiles";
import { detectUnits, scaleMesh } from "../units";
import { measureWallThickness } from "../wallThickness";

const machine = getMjfMachine("hpJetFusion5620");
const pa12 = getMjfMaterial("pa12");
const check = (mesh: Parameters<typeof checkPart>[0]) =>
  checkPart(mesh, machine, pa12, DEFAULT_DESIGN_RULES, { maxVoxels: 400_000 });
const ids = (r: ReturnType<typeof check>) => r.findings.map((f) => `${f.id}:${f.severity}`);

describe("massProperties", () => {
  it("is exact for a box away from the origin", () => {
    const m = massProperties(boxMesh(10, 20, 30, [5, -4, 100]));
    expect(m.volumeMm3).toBeCloseTo(6000, 3);
    expect(m.surfaceAreaMm2).toBeCloseTo(2 * (200 + 300 + 600), 3);
    expect(m.centerMm.x).toBeCloseTo(10, 4);
    expect(m.centerMm.y).toBeCloseTo(6, 4);
    expect(m.centerMm.z).toBeCloseTo(115, 3);
    // Box inertia about its centre: V/12 · (b² + c²).
    expect(m.inertiaUnitDensity[0]).toBeCloseTo((6000 / 12) * (400 + 900), 0);
    expect(m.inertiaUnitDensity[2]).toBeCloseTo((6000 / 12) * (100 + 400), 0);
  });

  it("subtracts an inward-wound cavity", () => {
    expect(massProperties(hollowBoxMesh(20, 10)).volumeMm3).toBeCloseTo(7000, 2);
  });

  it("converts volume to grams", () => {
    expect(massGrams(1000, 1.01)).toBeCloseTo(1.01, 6);
  });
});

describe("measureWallThickness", () => {
  it("measures a slab and reports thin area", () => {
    const w = measureWallThickness(boxMesh(40, 40, 0.8));
    expect(w.minMm).toBeCloseTo(0.8, 3);
    expect(w.areaBelow(1)).toBeCloseTo(3200, 0);
    expect(w.areaBelow(0.5)).toBe(0);
  });
});

describe("checkChamberFit", () => {
  const chamber = machine.buildVolumeMm;
  it("classifies straight, rotated, diagonal and too large", () => {
    expect(checkChamberFit(boxMesh(300, 200, 100), chamber).fit).toBe("fits");
    expect(checkChamberFit(boxMesh(100, 370, 100), chamber).fit).toBe("fitsRotated");
    expect(checkChamberFit(boxMesh(500, 10, 10), chamber).fit).toBe("fitsDiagonally");
    expect(checkChamberFit(boxMesh(700, 10, 10), chamber).fit).toBe("tooLarge");
  });
});

describe("detectUnits", () => {
  it("accepts millimetre-sized parts and questions tiny ones", () => {
    expect(detectUnits(boxMesh(80, 40, 20)).confident).toBe(true);
    const inch = detectUnits(boxMesh(5, 2.5, 1.4));
    expect(inch.suggested).toBe("inch");
    expect(inch.questionHe).toContain("אינצ");
    expect(detectUnits(boxMesh(0.04, 0.01, 0.05)).suggested).toBe("m");
    const scaled = scaleMesh(boxMesh(5, 2, 1), 25.4);
    expect(massProperties(scaled).sizeMm.x).toBeCloseTo(127, 3);
  });
});

describe("checkPart", () => {
  it("passes a well-proportioned block", () => {
    const r = check(boxMesh(40, 30, 6));
    expect(r.printable).toBe(true);
    expect(r.findings).toHaveLength(0);
    expect(r.weightGrams).toBeCloseTo(7.27, 1);
    expect(r.maxSectionMm).toBeGreaterThan(5);
    expect(r.maxSectionMm).toBeLessThan(7);
  });

  it("flags a thick block and offers hollowing", () => {
    const r = check(boxMesh(60, 60, 40));
    const thick = r.findings.find((f) => f.id === "thickSection");
    expect(thick?.fix).toBe("hollow");
    expect(r.maxSectionMm).toBeGreaterThan(36);
    expect(r.printable).toBe(true);
    // Triangles on the big faces see the thick section behind them.
    expect(Math.max(...r.sectionThickness)).toBeGreaterThan(30);
  });

  it("flags thin walls as an error below the hard limit", () => {
    expect(ids(check(boxMesh(50, 50, 0.4)))).toContain("thinWall:error");
    expect(ids(check(boxMesh(50, 50, 0.8)))).toContain("thinWall:warn");
  });

  it("finds sealed powder and adds its weight", () => {
    const r = check(hollowBoxMesh(30, 20));
    expect(ids(r)).toContain("trappedPowder:error");
    expect(r.printable).toBe(false);
    // 8 cm³ of loose powder at 0.425 g/cm³.
    expect(r.trappedPowderGrams).toBeGreaterThan(2.8);
    expect(r.trappedPowderGrams).toBeLessThan(4);
  });

  it("reports an open mesh", () => {
    const box = boxMesh(20, 20, 20);
    const open = { positions: box.positions, indices: box.indices.slice(6) };
    const r = check(open);
    expect(ids(r)).toContain("meshOpen:error");
  });

  it("judges the chamber fit against the usable volume, not the raw chamber", () => {
    // 376 mm fits the 380 mm chamber but not the 370 mm left after margins.
    expect(ids(check(boxMesh(376, 50, 50)))).toContain("chamber:warn");
    expect(check(boxMesh(376, 50, 50)).chamberFit).toBe("fitsDiagonally");
    expect(check(boxMesh(366, 50, 50)).chamberFit).toBe("fits");
    expect(check(boxMesh(40, 30, 6)).usableChamberMm).toEqual({ x: 370, y: 274, z: 370 });
  });

  it("finds a slot too narrow to stay open", () => {
    // Two 20 mm blocks joined by a thin bridge, 0.3 mm apart: a living gap.
    const slotted = mergeMeshes([boxMesh(20, 20, 20), boxMesh(20, 20, 20, [20.3, 0, 0])]);
    const r = check(slotted);
    expect(ids(r)).toContain("narrowGap:warn");
    const narrow = Array.from(r.gapWidth).filter((g) => g < 0.5).length;
    expect(narrow).toBeGreaterThanOrEqual(4);
    // A plain block has no gaps at all.
    const solid = check(boxMesh(40, 30, 6));
    expect(ids(solid)).not.toContain("narrowGap:warn");
    expect(Array.from(solid.gapWidth).every((g) => !Number.isFinite(g))).toBe(true);
  });

  it("flags warp from wall thickness, including a thin part with a tall rim", () => {
    expect(check(boxMesh(300, 200, 3)).warpRisk).toBe(true);
    // A 300 mm tray: 3 mm floor with 25 mm rims. Its bounding box is only
    // 12:1, which the old rule passed.
    const tray = mergeMeshes([
      boxMesh(300, 200, 3),
      boxMesh(300, 3, 22, [0, 0, 3]),
      boxMesh(300, 3, 22, [0, 197, 3]),
    ]);
    expect(check(tray).warpRisk).toBe(true);
    expect(check(boxMesh(300, 60, 40)).warpRisk).toBe(false);
    // The advice no longer tells the operator how to orient the part.
    const text = check(boxMesh(300, 200, 3)).findings.find((f) => f.id === "warp")?.detailHe ?? "";
    expect(text).not.toContain("בהטיה");
    expect(text).not.toContain("שוכב");
  });

  it("does not offer to thicken a wall that is already thick enough for the part's length", () => {
    // 300 × 200 × 12.7: slenderness 24, between half the limit and the limit.
    // The note stays, but "thicken the thin walls to 7.6 mm" on a 12.7 mm
    // plate is a fix that finds nothing to do.
    const near = check(boxMesh(300, 200, 12.7)).findings.find((f) => f.id === "warp");
    expect(near?.severity).toBe("info");
    expect(near?.fix).toBeNull();
    expect(near?.fixHintHe).toContain("אין מה לתקן");
    expect(near?.fixHintHe).not.toContain("לעבות");
    // At real risk the proposal is still there.
    const risky = check(boxMesh(160, 100, 3)).findings.find((f) => f.id === "warp");
    expect(risky?.severity).toBe("warn");
    expect(risky?.fix).toBe("thicken");
  });

  it("reports the chamber, warp and close bodies", () => {
    expect(ids(check(boxMesh(700, 20, 20)))).toContain("chamber:error");
    expect(ids(check(boxMesh(300, 200, 3)))).toContain("warp:warn");
    const near = mergeMeshes([boxMesh(20, 20, 20), boxMesh(20, 20, 20, [20.2, 0, 0])]);
    expect(ids(check(near))).toContain("bodyClearance:warn");
    const far = mergeMeshes([boxMesh(20, 20, 20), boxMesh(20, 20, 20, [30, 0, 0])]);
    const r = check(far);
    expect(ids(r)).toContain("multiBody:info");
    expect(r.bodyCount).toBe(2);
  });
});

describe("adviseOrientation", () => {
  it("prefers the low orientation and explains itself", async () => {
    const { adviseOrientation } = await import("../orientationAdvice");
    const options = adviseOrientation(boxMesh(100, 40, 10));
    expect(options).toHaveLength(6);
    expect(options[0].heightMm).toBeCloseTo(10, 5);
    expect(options[0].reasonsHe[0]).toContain("נמוך");
    // Standing on its end is the worst: ten times the height.
    expect(options[5].heightMm).toBeCloseTo(100, 5);
    expect(options.every((o) => o.orientationIndex >= 0)).toBe(true);
  });
});

describe("thumbnail projection", () => {
  it("keeps only the three faces of a box that face the camera", async () => {
    const { projectForThumbnail, middleEllipsis } = await import("../thumbnail");
    const g = projectForThumbnail(boxMesh(40, 20, 10));
    expect(g.count).toBe(6);
    for (const v of g.triangles) {
      expect(v).toBeGreaterThanOrEqual(-1e-6);
      expect(v).toBeLessThanOrEqual(1 + 1e-6);
    }
    for (const s of g.shade) {
      expect(s).toBeGreaterThan(0.3);
      expect(s).toBeLessThanOrEqual(1);
    }
    // Three faces, three different brightnesses: that is what reads as 3D.
    expect(new Set(Array.from(g.shade, (s) => s.toFixed(3))).size).toBe(3);
    expect(middleEllipsis("short.stl", 20)).toBe("short.stl");
    const cut = middleEllipsis("trimesh_adis16480_housing_rev12.stl", 22);
    expect(cut.length).toBeLessThanOrEqual(22);
    expect(cut.startsWith("trimesh_adis")).toBe(true);
    expect(cut.endsWith("rev12.stl")).toBe(true);
  });
});
