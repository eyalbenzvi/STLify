/**
 * Surface textures (F-14), in the reduced scope of docs/ROADMAP-PLAN.md §8:
 * a pattern of small solids — dots, stripes or diamonds — raised from or
 * sunk into ONE flat face. Not a normal offset: every element is a prism
 * with straight walls, so the result is watertight by construction (the
 * face is re-triangulated around the elements, as for labels; no boolean).
 *
 * Limits are settings: depth ≥ 0.4 mm, pitch ≥ 1.5 mm, a clear border to the
 * edge of the face, and a cap on the number of elements. A sunk texture that
 * would leave less than the material's minimum wall is refused.
 */

import type { MeshBvh } from "@/lib/geometry/bvh";
import type { MeshData } from "@/lib/geometry/meshData";
import { analyzeTopology } from "@/lib/geometry/repair/topology";
import { planeBasis, type V3 } from "./features";
import { LabelError, distanceToLoop, pointInPolygon, prepareLabelField, reliefOnField, type LabelField } from "./labels";

export const TEXTURE_DEFAULTS = {
  depthMm: 0.4,
  minDepthMm: 0.4,
  maxDepthMm: 1.5,
  pitchMm: 2,
  minPitchMm: 1.5,
  /** Clear border between the pattern and the edge of the face, mm. */
  borderMm: 0.8,
  /** More elements than this make the file heavy and the preview slow. */
  maxElements: 1500,
};

export type TexturePattern = "dots" | "stripes" | "diamonds";

export interface TextureSettings {
  pattern: TexturePattern;
  raised: boolean;
  depthMm: number;
  pitchMm: number;
}

export interface TextureResult {
  mesh: MeshData | null;
  refusedHe: string | null;
  elements: number;
  faceAreaMm2: number;
  /** Thinnest wall behind the face before, and what a sunk texture leaves, mm. */
  wallBehindMm: number;
  wallLeftMm: number;
  volumeChangeMm3: number;
  trianglesAdded: number;
}

type Loop = [number, number][];

const loopArea = (c: Loop): number => {
  let a = 0;
  for (let i = 0; i < c.length; i++) a += c[i][0] * c[(i + 1) % c.length][1] - c[(i + 1) % c.length][0] * c[i][1];
  return a / 2;
};

/** The pattern's elements inside a face, as counter-clockwise loops. */
export function patternElements(field: LabelField, settings: TextureSettings, borderMm = TEXTURE_DEFAULTS.borderMm): Loop[] {
  const loops = [field.outer.pts, ...field.holes.map((h) => h.pts)];
  let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
  for (const [u, v] of field.outer.pts) {
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }
  const ok = (pt: [number, number]): boolean =>
    pointInPolygon(pt, field.outer.pts) && !field.holes.some((h) => pointInPolygon(pt, h.pts)) && Math.min(...loops.map((l) => distanceToLoop(pt, l))) >= borderMm;
  const p = settings.pitchMm, size = p / 2;
  const out: Loop[] = [];
  if (settings.pattern === "stripes") {
    const step = p / 4;
    for (let v = Math.ceil(minV / p) * p; v <= maxV; v += p) {
      let start: number | null = null;
      for (let u = minU; u <= maxU + step; u += step) {
        const free = u <= maxU && ok([u, v - size / 2]) && ok([u, v + size / 2]) && ok([u, v]);
        if (free && start === null) start = u;
        if (!free && start !== null) {
          const end = u - step;
          if (end - start >= p) out.push([[start, v - size / 2], [end, v - size / 2], [end, v + size / 2], [start, v + size / 2]]);
          start = null;
        }
      }
    }
    return out;
  }
  const sides = settings.pattern === "dots" ? 12 : 4;
  let row = 0;
  for (let v = Math.ceil(minV / p) * p; v <= maxV; v += p, row++) {
    // Every other row is shifted half a pitch: a closer, more even pattern.
    for (let u = Math.ceil(minU / p) * p + (row % 2 ? p / 2 : 0); u <= maxU; u += p) {
      const loop: Loop = [];
      for (let k = 0; k < sides; k++) {
        const a = (k * 2 * Math.PI) / sides;
        loop.push([u + (Math.cos(a) * size) / 2, v + (Math.sin(a) * size) / 2]);
      }
      if (ok([u, v]) && loop.every(ok)) out.push(loop);
    }
  }
  return out;
}

/** Apply a texture to the flat face under `origin`. */
export function textureFace(mesh: MeshData, bvh: MeshBvh, face: { origin: V3; normal: V3 }, settings: TextureSettings, minWallMm: number): TextureResult {
  const none = (refusedHe: string, extra: Partial<TextureResult> = {}): TextureResult => ({ mesh: null, refusedHe, elements: 0, faceAreaMm2: 0, wallBehindMm: Infinity, wallLeftMm: Infinity, volumeChangeMm3: 0, trianglesAdded: 0, ...extra });
  const D = TEXTURE_DEFAULTS;
  if (settings.depthMm < D.minDepthMm - 1e-9) return none(`עומק ${settings.depthMm} מ״מ קטן מהמינימום (${D.minDepthMm} מ״מ): דוגמה רדודה יותר נמחקת בניקוי.`);
  if (settings.pitchMm < D.minPitchMm - 1e-9) return none(`פסיעה של ${settings.pitchMm} מ״מ קטנה מהמינימום (${D.minPitchMm} מ״מ): האיברים מתאחים בהדפסה.`);
  let field: LabelField;
  try {
    field = prepareLabelField(mesh, { origin: face.origin, normal: face.normal, right: planeBasis(face.normal).u, chars: 1, style: { mode: "deboss", capHeightMm: 3, depthMm: settings.depthMm }, glyphs: {} }, undefined, { skipFit: true });
  } catch (err) {
    if (err instanceof LabelError) return none("טקסטורה אפשרית רק על פאה ישרה. " + err.message);
    throw err;
  }
  const faceArea = Math.abs(loopArea(field.outer.pts)) - field.holes.reduce((s, h) => s + Math.abs(loopArea(h.pts)), 0);
  const elements = patternElements(field, settings);
  if (elements.length === 0) return none("הפאה קטנה מדי לדוגמה בפסיעה הזאת. בחרו פאה גדולה יותר או פסיעה קטנה יותר.", { faceAreaMm2: faceArea });
  if (elements.length > D.maxElements) {
    const need = Math.ceil(settings.pitchMm * Math.sqrt(elements.length / D.maxElements) * 10) / 10;
    return none(`הדוגמה מוסיפה ${elements.length.toLocaleString("en-US")} איברים, יותר מ-${D.maxElements.toLocaleString("en-US")}. הגדילו את הפסיעה ל-${need} מ״מ לפחות.`, { faceAreaMm2: faceArea, elements: elements.length });
  }
  // Wall behind the textured area, from a spread of the elements' centres.
  const n = face.normal, basis = planeBasis(n);
  const u = basis.u, v: V3 = [n[1] * u[2] - n[2] * u[1], n[2] * u[0] - n[0] * u[2], n[0] * u[1] - n[1] * u[0]];
  let wall = Infinity;
  const stride = Math.max(1, Math.floor(elements.length / 80));
  for (let i = 0; i < elements.length; i += stride) {
    const [a, b] = elements[i][0];
    const hit = bvh.raycastClosest(
      { x: face.origin[0] + u[0] * a + v[0] * b - n[0] * 1e-3, y: face.origin[1] + u[1] * a + v[1] * b - n[1] * 1e-3, z: face.origin[2] + u[2] * a + v[2] * b - n[2] * 1e-3 },
      { x: -n[0], y: -n[1], z: -n[2] }
    );
    if (hit && hit.distance + 1e-3 < wall) wall = hit.distance + 1e-3;
  }
  const left = settings.raised ? wall : wall - settings.depthMm;
  if (left < minWallMm - 1e-9) {
    const fits = Math.floor((wall - minWallMm) * 10) / 10;
    return none(
      `דוגמה שקועה בעומק ${settings.depthMm} מ״מ משאירה דופן של ${Math.max(0, left).toFixed(2)} מ״מ; המינימום ${minWallMm}. בחרו ״בולט״${fits >= D.minDepthMm ? `, או עומק ${fits.toFixed(1)} מ״מ` : ""}.`,
      { faceAreaMm2: faceArea, elements: elements.length, wallBehindMm: wall, wallLeftMm: left }
    );
  }
  const out = reliefOnField(field, elements, [], settings.raised ? settings.depthMm : -settings.depthMm);
  const before = analyzeTopology(mesh), after = analyzeTopology(out);
  if (after.boundaryEdgeCount > before.boundaryEdgeCount || after.nonManifoldEdgeCount > before.nonManifoldEdgeCount || after.inconsistentEdgeCount > before.inconsistentEdgeCount) {
    return none("הדוגמה יוצרת רשת פגומה בפאה הזאת (מתאר הפאה מורכב מדי). בחרו פאה אחרת.", { faceAreaMm2: faceArea, elements: elements.length });
  }
  const ink = elements.reduce((s, e) => s + loopArea(e), 0);
  return {
    mesh: out,
    refusedHe: null,
    elements: elements.length,
    faceAreaMm2: faceArea,
    wallBehindMm: wall,
    wallLeftMm: left,
    volumeChangeMm3: (settings.raised ? 1 : -1) * ink * settings.depthMm,
    trianglesAdded: (out.indices.length - mesh.indices.length) / 3,
  };
}
