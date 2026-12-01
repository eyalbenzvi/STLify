import { describe, expect, it } from "vitest";
import { MeshBvh } from "@/lib/geometry/bvh";
import { getGeometryKernel } from "@/lib/geometry/kernel";
import type { MeshData } from "@/lib/geometry/meshData";
import { analyzeTopology } from "@/lib/geometry/repair/topology";
import { boxMesh } from "@/lib/testing/meshFixtures";
import {
  LABEL_ALPHABET,
  LabelError,
  applyLabel,
  applyPreparedLabel,
  buildGlyphs,
  checkLabelPlacement,
  labelMetrics,
  labelSizeMm,
  makeLabelPlacement,
  prepareLabelField,
  suggestLabelFaces,
  textAreaMm2,
  type LabelStyle,
} from "../labels";
import { massProperties } from "../massProperties";
import { samplePart } from "./sampleParts";

const deboss: LabelStyle = { mode: "deboss", capHeightMm: 3, depthMm: 0.5 };

function sound(kernel: Awaited<ReturnType<typeof getGeometryKernel>>, mesh: MeshData): boolean {
  const topo = analyzeTopology(mesh);
  const { solid, status } = kernel.fromMeshData(mesh);
  const ok = status === "NoError" && !solid.isEmpty();
  solid.dispose();
  return ok && topo.boundaryEdgeCount === 0 && topo.nonManifoldEdgeCount === 0 && topo.inconsistentEdgeCount === 0;
}

describe("label library (F-02)", () => {
  it("has a glyph for every allowed character, with a stroke of at least 0.5 mm at 3 mm", async () => {
    const kernel = await getGeometryKernel();
    const glyphs = buildGlyphs(kernel, deboss);
    for (const ch of LABEL_ALPHABET) expect(glyphs[ch]?.length, ch).toBeGreaterThan(0);
    const m = labelMetrics(deboss);
    expect(m.strokeMm).toBeCloseTo(0.6, 9);
    // "I" is three bars; its inked height is the cap height.
    const ys = glyphs.I.flat().map((p) => p[1]);
    expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(3, 2);
    // "-" is one capsule: stroke × length + the round ends.
    const dash = glyphs["-"][0];
    let area = 0;
    for (let i = 0; i < dash.length; i++) area += dash[i][0] * dash[(i + 1) % dash.length][1] - dash[(i + 1) % dash.length][0] * dash[i][1];
    expect(area / 2).toBeGreaterThan(0.6 * 3 * m.unitMm);
    expect(area / 2).toBeLessThan(0.6 * 3 * m.unitMm + Math.PI * 0.09);
    expect(labelSizeMm(8, deboss).heightMm).toBe(3);
  });

  it("debosses and embosses text without a boolean: watertight, with the exact volume change", async () => {
    const kernel = await getGeometryKernel();
    const box = boxMesh(40, 20, 10);
    const placement = makeLabelPlacement(kernel, { origin: [20, 10, 10], normal: [0, 0, 1], right: [1, 0, 0] }, 8, deboss);
    const out = applyLabel(box, placement, "A-1042");
    expect(sound(kernel, out)).toBe(true);
    const area = textAreaMm2(placement, "A-1042");
    expect(area).toBeGreaterThan(8);
    expect(massProperties(out).volumeMm3).toBeCloseTo(8000 - area * 0.5, 2);
    // The outline of the part is untouched.
    expect(massProperties(out).sizeMm).toEqual({ x: 40, y: 20, z: 10 });

    const raised = makeLabelPlacement(kernel, { origin: [20, 10, 10], normal: [0, 0, 1], right: [1, 0, 0] }, 8, { mode: "emboss", capHeightMm: 4, depthMm: 0.8 });
    const up = applyLabel(box, raised, "B8/Q");
    expect(sound(kernel, up)).toBe(true);
    expect(massProperties(up).volumeMm3).toBeCloseTo(8000 + textAreaMm2(raised, "B8/Q") * 0.8, 2);
    expect(massProperties(up).sizeMm.z).toBeCloseTo(10.8, 5);

    // On a side face the text reads from outside: its first glyph is at the low-u end.
    const side = makeLabelPlacement(kernel, { origin: [20, 0, 5], normal: [0, -1, 0], right: [1, 0, 0] }, 4, deboss);
    const sideOut = applyLabel(box, side, "L");
    expect(sound(kernel, sideOut)).toBe(true);
    expect(massProperties(sideOut).volumeMm3).toBeCloseTo(8000 - textAreaMm2(side, "L") * 0.5, 2);
  });

  it("labels many copies cheaply: one prepared field, a different text each", async () => {
    const kernel = await getGeometryKernel();
    const part = samplePart("trimesh_featuretype");
    const faces = suggestLabelFaces(part, new MeshBvh(part), 8, deboss);
    expect(faces.length).toBeGreaterThan(0);
    const placement = makeLabelPlacement(kernel, faces[0], 8, deboss);
    const field = prepareLabelField(part, placement);
    const t0 = performance.now();
    const volumes = new Set<string>();
    for (let i = 0; i < 100; i++) volumes.add(massProperties(applyPreparedLabel(field, `P-${1000 + i}`)).volumeMm3.toFixed(3));
    const perCopy = (performance.now() - t0) / 100;
    expect(perCopy).toBeLessThan(60);
    expect(volumes.size).toBeGreaterThan(5);
    // applyLabel reuses the field for the same mesh and placement objects.
    const a = applyLabel(part, placement, "P-1000"), b = applyLabel(part, placement, "P-1001");
    expect(sound(kernel, a)).toBe(true);
    expect(sound(kernel, b)).toBe(true);
    expect(massProperties(a).volumeMm3).toBeCloseTo(massProperties(part).volumeMm3 - textAreaMm2(placement, "P-1000") * 0.5, 1);
  });

  it("refuses unsupported characters, text that is too long, and a face that is too small", async () => {
    const kernel = await getGeometryKernel();
    const box = boxMesh(40, 20, 10);
    const placement = makeLabelPlacement(kernel, { origin: [20, 10, 10], normal: [0, 0, 1], right: [1, 0, 0] }, 4, deboss);
    expect(() => applyLabel(box, placement, "אב")).toThrow(LabelError);
    expect(() => applyLabel(box, placement, "ABCDE")).toThrow(/ארוך מדי/);
    expect(massProperties(applyLabel(box, placement, "ab")).volumeMm3).toBeLessThan(8000);
    const wide = makeLabelPlacement(kernel, { origin: [20, 10, 10], normal: [0, 0, 1], right: [1, 0, 0] }, 20, deboss);
    expect(() => applyLabel(box, wide, "X")).toThrow(/אינה נכנסת/);
  });

  it("checks stroke, remaining wall and tilt, and suggests only faces that pass the size test", async () => {
    const thin = boxMesh(40, 20, 0.9);
    const bvh = new MeshBvh(thin);
    const top = { origin: [20, 10, 0.9] as [number, number, number], normal: [0, 0, 1] as [number, number, number], right: [1, 0, 0] as [number, number, number], chars: 6 };
    // 0.9 − 0.5 = 0.4 mm left: under the 0.5 mm minimum.
    const wall = checkLabelPlacement(bvh, { ...top, style: deboss }, 0.5);
    expect(wall.wallLeftMm).toBeCloseTo(0.4, 3);
    expect(wall.refusedHe).toContain("0.40");
    expect(checkLabelPlacement(bvh, { ...top, style: { ...deboss, mode: "emboss" } }, 0.5).refusedHe).toBeNull();
    expect(checkLabelPlacement(bvh, { ...top, style: { ...deboss, capHeightMm: 2 } }, 0.2).refusedHe).toContain("0.40 מ״מ, מתחת ל-0.5");
    const tilt = Math.sin((12 * Math.PI) / 180);
    expect(checkLabelPlacement(new MeshBvh(boxMesh(40, 20, 10)), { ...top, origin: [20, 10, 10], normal: [tilt, 0, Math.cos((12 * Math.PI) / 180)], style: deboss }, 0.5).refusedHe).toContain("12°");

    const box = boxMesh(40, 20, 10);
    const faces = suggestLabelFaces(box, new MeshBvh(box), 8, deboss);
    // 8 cells are 20.4 mm wide: only the 40 mm faces can take them, not the 20 × 10 ends.
    expect(faces).toHaveLength(4);
    expect(faces.every((f) => f.faceWidthMm >= 22.4)).toBe(true);
    expect(suggestLabelFaces(box, new MeshBvh(box), 8, deboss, [faces[0].key])).toHaveLength(3);
    expect(suggestLabelFaces(box, new MeshBvh(box), 24, deboss)).toHaveLength(0);
  });
});
