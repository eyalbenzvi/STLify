/**
 * Labels on parts (F-02): fixed text, or a reserved field that receives a
 * different identifier on every copy when the build is exported.
 *
 * ── For the nesting package ────────────────────────────────────────────────
 *
 *   applyLabel(mesh: MeshData, placementOnPart: LabelPlacement, text: string): MeshData
 *
 * Pure, synchronous, kernel-free. `placementOnPart` is produced once, in part
 * preparation (`makeLabelPlacement`), and travels with the part; it is in the
 * PART's coordinates, so apply the label before the instance transform.
 * `text` may use A–Z, 0–9, "-", "." and "/" (lower case is upper-cased; any
 * other character throws a LabelError), up to `placement.chars` characters.
 *
 * Many copies are cheap: there is no boolean per copy. The first call for a
 * (mesh, placement) pair lifts the label's flat face out of the mesh once and
 * caches it (`prepareLabelField`); every call after that only re-triangulates
 * that one face around ready-made glyph outlines and adds the glyph walls and
 * floors — a few hundred triangles — on top of a copy of the vertex arrays.
 * Call `prepareLabelField` yourself and then `applyPreparedLabel(field, text)`
 * to make the reuse explicit. The result is watertight when the input is.
 *
 * ── Process defaults (docs/ROADMAP-PLAN.md §8.2, all settings) ─────────────
 * Debossed by default (survives bead blasting), cap height 3 mm (minimum 2),
 * stroke ≥ 0.5 mm, depth 0.5 mm, a bold sans stroke font, Latin capitals and
 * digits only. The face is a SUGGESTION the operator confirms: flat, large
 * enough, enough wall left behind it, and not a few degrees off the bed.
 */

import { ShapeUtils, Vector2 } from "three";
import type { MeshBvh } from "@/lib/geometry/bvh";
import type { Contour, GeometryKernel } from "@/lib/geometry/kernel";
import type { MeshData } from "@/lib/geometry/meshData";
import { buildAdjacency, planarRegions, planeBasis, type MeshAdjacency, type PlanarRegion, type PlanarRegions, type V3 } from "./features";

export class LabelError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LabelError";
  }
}

export const LABEL_DEFAULTS = {
  capHeightMm: 3,
  minCapHeightMm: 2,
  depthMm: 0.5,
  /** Stroke width as a share of the cap height (bold). */
  strokeRatio: 0.2,
  minStrokeMm: 0.5,
  /** Clear border kept between the text and the edge of the face, mm. */
  marginMm: 1,
  /** Faces between these angles from the bed print as steps, degrees. */
  flatBelowDeg: 2,
  shallowBelowDeg: 20,
  maxChars: 24,
};

export interface LabelStyle {
  mode: "deboss" | "emboss";
  capHeightMm: number;
  /** Depth of a debossed label, or height of an embossed one, mm. */
  depthMm: number;
}

export interface LabelPlacement {
  /** Centre of the label on the face, part coordinates, mm. */
  origin: V3;
  /** Outward unit normal of the face. */
  normal: V3;
  /** Unit reading direction, in the face. */
  right: V3;
  /** Number of character cells reserved. */
  chars: number;
  style: LabelStyle;
  /**
   * Glyph outlines at final size, per character: closed contours in the
   * cell's own frame (x right from the cell's left edge, y up from the
   * baseline), outer loops counter-clockwise and counters clockwise.
   */
  glyphs: Record<string, Contour[]>;
}

export const LABEL_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-./";

type Stroke = [number, number][];
const O_SHAPE: Stroke = [[1, 0], [0, 1], [0, 5], [1, 6], [3, 6], [4, 5], [4, 1], [3, 0], [1, 0]];
const P_SHAPE: Stroke = [[0, 0], [0, 6], [3, 6], [4, 5], [4, 4], [3, 3], [0, 3]];
/** Stroke skeletons on a 4 × 6 grid (x right, y up). */
const STROKES: Record<string, Stroke[]> = {
  A: [[[0, 0], [0, 4], [2, 6], [4, 4], [4, 0]], [[0, 2], [4, 2]]],
  B: [[[0, 0], [0, 6], [3, 6], [4, 5], [4, 4], [3, 3], [0, 3]], [[3, 3], [4, 2], [4, 1], [3, 0], [0, 0]]],
  C: [[[4, 5], [3, 6], [1, 6], [0, 5], [0, 1], [1, 0], [3, 0], [4, 1]]],
  D: [[[0, 0], [0, 6], [2.5, 6], [4, 4.5], [4, 1.5], [2.5, 0], [0, 0]]],
  E: [[[4, 6], [0, 6], [0, 0], [4, 0]], [[0, 3], [3, 3]]],
  F: [[[4, 6], [0, 6], [0, 0]], [[0, 3], [3, 3]]],
  G: [[[4, 5], [3, 6], [1, 6], [0, 5], [0, 1], [1, 0], [3, 0], [4, 1], [4, 3], [2, 3]]],
  H: [[[0, 0], [0, 6]], [[4, 0], [4, 6]], [[0, 3], [4, 3]]],
  I: [[[2, 0], [2, 6]], [[1, 0], [3, 0]], [[1, 6], [3, 6]]],
  J: [[[4, 6], [4, 1], [3, 0], [1, 0], [0, 1]]],
  K: [[[0, 0], [0, 6]], [[4, 6], [0, 2.5]], [[1.5, 3.8], [4, 0]]],
  L: [[[0, 6], [0, 0], [4, 0]]],
  M: [[[0, 0], [0, 6], [2, 3], [4, 6], [4, 0]]],
  N: [[[0, 0], [0, 6], [4, 0], [4, 6]]],
  O: [O_SHAPE],
  P: [P_SHAPE],
  Q: [O_SHAPE, [[2.5, 1.5], [4, 0]]],
  R: [P_SHAPE, [[2, 3], [4, 0]]],
  S: [[[4, 5], [3, 6], [1, 6], [0, 5], [0, 4], [1, 3], [3, 3], [4, 2], [4, 1], [3, 0], [1, 0], [0, 1]]],
  T: [[[0, 6], [4, 6]], [[2, 6], [2, 0]]],
  U: [[[0, 6], [0, 1], [1, 0], [3, 0], [4, 1], [4, 6]]],
  V: [[[0, 6], [2, 0], [4, 6]]],
  W: [[[0, 6], [1, 0], [2, 4], [3, 0], [4, 6]]],
  X: [[[0, 0], [4, 6]], [[0, 6], [4, 0]]],
  Y: [[[0, 6], [2, 3], [4, 6]], [[2, 3], [2, 0]]],
  Z: [[[0, 6], [4, 6], [0, 0], [4, 0]]],
  "0": [[[1.5, 0], [0.5, 1], [0.5, 5], [1.5, 6], [2.5, 6], [3.5, 5], [3.5, 1], [2.5, 0], [1.5, 0]]],
  "1": [[[1, 4.5], [2.5, 6], [2.5, 0]], [[1, 0], [4, 0]]],
  "2": [[[0, 5], [1, 6], [3, 6], [4, 5], [4, 3.5], [0, 0], [4, 0]]],
  "3": [[[0, 5], [1, 6], [3, 6], [4, 5], [4, 4], [3, 3], [1.5, 3]], [[3, 3], [4, 2], [4, 1], [3, 0], [1, 0], [0, 1]]],
  "4": [[[3, 0], [3, 6], [0, 2], [4, 2]]],
  "5": [[[4, 6], [0, 6], [0, 3.5], [3, 3.5], [4, 2.5], [4, 1], [3, 0], [1, 0], [0, 1]]],
  "6": [[[4, 5], [3, 6], [1, 6], [0, 5], [0, 1], [1, 0], [3, 0], [4, 1], [4, 2.5], [3, 3.5], [0, 3.5]]],
  "7": [[[0, 6], [4, 6], [1.5, 0]]],
  "8": [[[1, 3], [0, 4], [0, 5], [1, 6], [3, 6], [4, 5], [4, 4], [3, 3], [1, 3], [0, 2], [0, 1], [1, 0], [3, 0], [4, 1], [4, 2], [3, 3]]],
  "9": [[[0, 1], [1, 0], [3, 0], [4, 1], [4, 5], [3, 6], [1, 6], [0, 5], [0, 3.5], [1, 2.5], [4, 2.5]]],
  "-": [[[0.5, 3], [3.5, 3]]],
  ".": [[[2, 0], [2, 0.02]]],
  "/": [[[0.5, 0], [3.5, 6]]],
};

/** Geometry of the text line for a style, mm. */
export function labelMetrics(style: LabelStyle): { strokeMm: number; unitMm: number; cellMm: number; glyphWidthMm: number } {
  const strokeMm = style.capHeightMm * LABEL_DEFAULTS.strokeRatio;
  // The skeleton spans cap − stroke, so the inked height is the cap height.
  const unitMm = (style.capHeightMm - strokeMm) / 6;
  const glyphWidthMm = unitMm * 4 + strokeMm;
  return { strokeMm, unitMm, glyphWidthMm, cellMm: glyphWidthMm + Math.max(0.6, strokeMm) };
}

/** Width and height of the rectangle a label of `chars` cells occupies, mm. */
export function labelSizeMm(chars: number, style: LabelStyle): { widthMm: number; heightMm: number } {
  const m = labelMetrics(style);
  return { widthMm: chars * m.cellMm - (m.cellMm - m.glyphWidthMm), heightMm: style.capHeightMm };
}

/** Upper-case and validate; throws a LabelError naming the first bad character. */
export function normalizeLabelText(text: string, maxChars: number): string {
  const upper = text.trim().toUpperCase();
  for (const ch of upper) {
    if (ch !== " " && !LABEL_ALPHABET.includes(ch)) throw new LabelError(`התו ״${ch}״ אינו נתמך. תווית יכולה להכיל אותיות לטיניות, ספרות והתווים - . / בלבד.`);
  }
  if (upper.length > maxChars) throw new LabelError(`הטקסט ארוך מדי: ${upper.length} תווים, והמקום שהוקצה הוא ${maxChars}.`);
  return upper;
}

const signedArea = (c: [number, number][]): number => {
  let a = 0;
  for (let i = 0; i < c.length; i++) {
    const p = c[i], q = c[(i + 1) % c.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
};

/** A stroke segment as a closed outline with rounded ends. */
function capsule(a: [number, number], b: [number, number], r: number): Contour {
  const ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
  const out: Contour = [];
  const steps = 5;
  for (let i = 0; i <= steps; i++) {
    const t = ang - Math.PI / 2 + (Math.PI * i) / steps;
    out.push([b[0] + Math.cos(t) * r, b[1] + Math.sin(t) * r]);
  }
  for (let i = 0; i <= steps; i++) {
    const t = ang + Math.PI / 2 + (Math.PI * i) / steps;
    out.push([a[0] + Math.cos(t) * r, a[1] + Math.sin(t) * r]);
  }
  return out;
}

/**
 * Outlines of every glyph at the size of `style` (needs the kernel's polygon
 * union once; the result is plain data that travels with the placement).
 */
export function buildGlyphs(kernel: GeometryKernel, style: LabelStyle): Record<string, Contour[]> {
  const { strokeMm, unitMm } = labelMetrics(style);
  const r = strokeMm / 2;
  const out: Record<string, Contour[]> = {};
  for (const ch of LABEL_ALPHABET) {
    const capsules: Contour[] = [];
    for (const stroke of STROKES[ch]) {
      for (let i = 0; i + 1 < stroke.length; i++) {
        capsules.push(capsule([stroke[i][0] * unitMm + r, stroke[i][1] * unitMm + r], [stroke[i + 1][0] * unitMm + r, stroke[i + 1][1] * unitMm + r], r));
      }
    }
    out[ch] = kernel.resolveContours(capsules).filter((c) => c.length >= 3 && Math.abs(signedArea(c)) > 1e-6);
  }
  return out;
}

/** Inked area of a text, mm² (outer loops minus counters). */
export function textAreaMm2(placement: LabelPlacement, text: string): number {
  let area = 0;
  for (const ch of normalizeLabelText(text, placement.chars)) for (const c of placement.glyphs[ch] ?? []) area += signedArea(c);
  return area;
}

interface Frame {
  u: V3;
  v: V3;
  n: V3;
  o: V3;
}

function frameOf(placement: Pick<LabelPlacement, "origin" | "normal" | "right">): Frame {
  const n = placement.normal, u = placement.right;
  // v = n × u, so (u, v, n) is right-handed and the text reads from outside.
  return { u, n, o: placement.origin, v: [n[1] * u[2] - n[2] * u[1], n[2] * u[0] - n[0] * u[2], n[0] * u[1] - n[1] * u[0]] };
}

const to2d = (f: Frame, x: number, y: number, z: number): [number, number] => {
  const dx = x - f.o[0], dy = y - f.o[1], dz = z - f.o[2];
  return [dx * f.u[0] + dy * f.u[1] + dz * f.u[2], dx * f.v[0] + dy * f.v[1] + dz * f.v[2]];
};

export function pointInPolygon(pt: [number, number], loop: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = loop.length - 1; i < loop.length; j = i++) {
    const a = loop[i], b = loop[j];
    if (a[1] > pt[1] !== b[1] > pt[1] && pt[0] < ((b[0] - a[0]) * (pt[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

export function distanceToLoop(pt: [number, number], loop: [number, number][]): number {
  let best = Infinity;
  for (let i = 0; i < loop.length; i++) {
    const a = loop[i], b = loop[(i + 1) % loop.length];
    const ex = b[0] - a[0], ey = b[1] - a[1];
    const t = Math.max(0, Math.min(1, ((pt[0] - a[0]) * ex + (pt[1] - a[1]) * ey) / Math.max(1e-18, ex * ex + ey * ey)));
    best = Math.min(best, Math.hypot(pt[0] - a[0] - ex * t, pt[1] - a[1] - ey * t));
  }
  return best;
}

/** Boundary loops of a set of triangles, as vertex indices in winding order. */
function boundaryLoops(mesh: MeshData, triangles: number[]): number[][] | null {
  const idx = mesh.indices;
  const vertexCount = mesh.positions.length / 3;
  const edges = new Set<number>();
  for (const t of triangles) for (let e = 0; e < 3; e++) edges.add(idx[t * 3 + e] * vertexCount + idx[t * 3 + ((e + 1) % 3)]);
  const next = new Map<number, number>();
  for (const key of edges) {
    const a = Math.floor(key / vertexCount), b = key % vertexCount;
    if (edges.has(b * vertexCount + a)) continue; // interior edge
    if (next.has(a)) return null; // the outline touches itself at a vertex
    next.set(a, b);
  }
  const loops: number[][] = [];
  const used = new Set<number>();
  for (const start of next.keys()) {
    if (used.has(start)) continue;
    const loop: number[] = [];
    let cur: number | undefined = start;
    while (cur !== undefined && !used.has(cur)) {
      used.add(cur);
      loop.push(cur);
      cur = next.get(cur);
    }
    if (cur !== start || loop.length < 3) return null;
    loops.push(loop);
  }
  return loops;
}

/** The flat face of a label, lifted out of the mesh once and reused per copy. */
export interface LabelField {
  placement: LabelPlacement;
  /** The mesh's triangles WITHOUT the label's face. */
  restIndices: Uint32Array;
  positions: Float32Array;
  /** Outline and holes of the face, as vertex indices and in the label's 2D frame. */
  outer: { ids: number[]; pts: [number, number][] };
  holes: { ids: number[]; pts: [number, number][] }[];
  /** Corners of the rectangle the text may occupy, in the label's 2D frame. */
  halfWidthMm: number;
  halfHeightMm: number;
}

/**
 * Find the flat face under the placement and separate it from the rest of
 * the mesh. Throws a LabelError when there is no such face or the label's
 * rectangle does not lie inside it.
 */
export function prepareLabelField(mesh: MeshData, placement: LabelPlacement, known?: { adj: MeshAdjacency; planes: PlanarRegions }, options: { skipFit?: boolean } = {}): LabelField {
  const adj = known?.adj ?? buildAdjacency(mesh);
  const planes = known?.planes ?? planarRegions(mesh, adj);
  const f = frameOf(placement);
  const offset = f.n[0] * f.o[0] + f.n[1] * f.o[1] + f.n[2] * f.o[2];
  const p = mesh.positions;
  let region: PlanarRegion | null = null;
  for (const r of planes.regions) {
    if (r.normal[0] * f.n[0] + r.normal[1] * f.n[1] + r.normal[2] * f.n[2] < 0.9995 || Math.abs(r.offset - offset) > 0.05) continue;
    // The origin must lie inside one of the region's triangles.
    const hit = r.triangles.some((t) => {
      const tri = [0, 1, 2].map((q) => to2d(f, p[mesh.indices[t * 3 + q] * 3], p[mesh.indices[t * 3 + q] * 3 + 1], p[mesh.indices[t * 3 + q] * 3 + 2]));
      return pointInPolygon([0, 0], tri);
    });
    if (hit) {
      region = r;
      break;
    }
  }
  if (!region) throw new LabelError("לא נמצאה פאה ישרה במקום שנבחר לתווית.");
  const loops = boundaryLoops(mesh, region.triangles);
  if (!loops) throw new LabelError("מתאר הפאה מורכב מדי לתווית (הוא נוגע בעצמו). בחרו פאה אחרת.");
  const shaped = loops.map((ids) => ({ ids, pts: ids.map((v) => to2d(f, p[v * 3], p[v * 3 + 1], p[v * 3 + 2])) }));
  shaped.sort((a, b) => Math.abs(signedArea(b.pts)) - Math.abs(signedArea(a.pts)));
  const [outer, ...holes] = shaped;
  const size = labelSizeMm(placement.chars, placement.style);
  const hw = size.widthMm / 2, hh = size.heightMm / 2;
  const margin = LABEL_DEFAULTS.marginMm;
  // Corners and edge points of the rectangle (with its margin) must be on the face.
  for (let i = 0; i <= 8 && !options.skipFit; i++) {
    for (const pt of [[-hw + (2 * hw * i) / 8, -hh], [-hw + (2 * hw * i) / 8, hh], [-hw, -hh + (2 * hh * i) / 8], [hw, -hh + (2 * hh * i) / 8]] as [number, number][]) {
      const ok = pointInPolygon(pt, outer.pts) && !holes.some((h) => pointInPolygon(pt, h.pts)) && Math.min(distanceToLoop(pt, outer.pts), ...holes.map((h) => distanceToLoop(pt, h.pts))) >= margin - 1e-6;
      if (!ok) throw new LabelError(`התווית (${size.widthMm.toFixed(1)}×${size.heightMm.toFixed(1)} מ״מ ועוד שוליים של ${margin} מ״מ) אינה נכנסת בפאה במקום הזה.`);
    }
  }
  const drop = new Uint8Array(mesh.indices.length / 3);
  for (const t of region.triangles) drop[t] = 1;
  const rest = new Uint32Array(mesh.indices.length - region.triangles.length * 3);
  let w = 0;
  for (let t = 0; t < drop.length; t++) {
    if (drop[t]) continue;
    rest[w++] = mesh.indices[t * 3];
    rest[w++] = mesh.indices[t * 3 + 1];
    rest[w++] = mesh.indices[t * 3 + 2];
  }
  return { placement, restIndices: rest, positions: mesh.positions, outer, holes, halfWidthMm: hw, halfHeightMm: hh };
}

/** Write `text` into a prepared field. No boolean: one face is re-triangulated. */
export function applyPreparedLabel(field: LabelField, text: string): MeshData {
  const { placement } = field;
  const chars = normalizeLabelText(text, placement.chars);
  const metrics = labelMetrics(placement.style);
  const lift = placement.style.mode === "deboss" ? -placement.style.depthMm : placement.style.depthMm;

  // Glyph loops in the label's 2D frame, the text centred in its rectangle.
  const outers: [number, number][][] = [];
  const counters: [number, number][][] = [];
  const used = chars.length * metrics.cellMm - (metrics.cellMm - metrics.glyphWidthMm);
  let x = -used / 2;
  for (const ch of chars) {
    if (ch !== " ") {
      for (const c of placement.glyphs[ch] ?? []) {
        const moved = c.map(([gx, gy]) => [gx + x, gy - field.halfHeightMm] as [number, number]);
        if (signedArea(moved) > 0) outers.push(moved);
        else counters.push(moved);
      }
    }
    x += metrics.cellMm;
  }

  return reliefOnField(field, outers, counters, lift);
}

/**
 * Raise or sink closed outlines on a prepared flat face, without a boolean:
 * the face is re-triangulated around the outlines, and each outline gets its
 * walls and its far face. `outers` are counter-clockwise loops in the
 * field's 2D frame, `counters` clockwise loops inside them; `liftMm` is
 * positive for raised and negative for sunk. Outlines must lie inside the
 * face and must not touch each other. Shared by labels and textures.
 */
export function reliefOnField(field: LabelField, outers: [number, number][][], counters: [number, number][][], liftMm: number): MeshData {
  const f = frameOf(field.placement);
  const lift = liftMm;
  const positions: number[] = Array.from(field.positions);
  const indices: number[] = [];
  const addRing = (loop: [number, number][], h: number): number[] =>
    loop.map(([a, b]) => {
      positions.push(f.o[0] + f.u[0] * a + f.v[0] * b + f.n[0] * h, f.o[1] + f.u[1] * a + f.v[1] * b + f.n[1] * h, f.o[2] + f.u[2] * a + f.v[2] * b + f.n[2] * h);
      return positions.length / 3 - 1;
    });
  /** Triangulate a polygon with holes; every triangle is emitted facing +n. */
  const fill = (outer: { ids: number[]; pts: [number, number][] }, holes: { ids: number[]; pts: [number, number][] }[]): void => {
    const all = [outer, ...holes];
    const ids = all.flatMap((l) => l.ids), pts = all.flatMap((l) => l.pts);
    const faces = ShapeUtils.triangulateShape(outer.pts.map(([a, b]) => new Vector2(a, b)), holes.map((h) => h.pts.map(([a, b]) => new Vector2(a, b))));
    for (const [i, j, k] of faces) {
      const area = (pts[j][0] - pts[i][0]) * (pts[k][1] - pts[i][1]) - (pts[k][0] - pts[i][0]) * (pts[j][1] - pts[i][1]);
      if (area >= 0) indices.push(ids[i], ids[j], ids[k]);
      else indices.push(ids[i], ids[k], ids[j]);
    }
  };

  const surfaceOuters = outers.map((pts) => ({ pts, ids: addRing(pts, 0) }));
  const surfaceCounters = counters.map((pts) => ({ pts, ids: addRing(pts, 0) }));
  const farOuters = outers.map((pts) => ({ pts, ids: addRing(pts, lift) }));
  const farCounters = counters.map((pts) => ({ pts, ids: addRing(pts, lift) }));

  // 1. The face itself, with a hole where every glyph stands.
  fill(field.outer, [...field.holes, ...surfaceOuters]);
  // 2. Glyph floors (deboss) or tops (emboss), each with its counters cut out.
  outers.forEach((pts, i) => {
    fill(farOuters[i], farCounters.filter((c) => pointInPolygon(c.pts[0], pts)));
  });
  // 3. The islands inside counters stay at the level of the face.
  for (const c of surfaceCounters) fill(c, []);
  // 4. Walls between the face and the far level, along every glyph loop.
  const wall = (near: number[], far: number[]): void => {
    for (let i = 0; i < near.length; i++) {
      const j = (i + 1) % near.length;
      // The same winding serves both modes: moving the far ring to the other
      // side of the face turns the wall's normal around by itself, from "into
      // the pocket" (deboss) to "out of the raised glyph" (emboss).
      indices.push(near[i], near[j], far[j], near[i], far[j], far[i]);
    }
  };
  surfaceOuters.forEach((s, i) => wall(s.ids, farOuters[i].ids));
  surfaceCounters.forEach((s, i) => wall(s.ids, farCounters[i].ids));

  const out = new Uint32Array(field.restIndices.length + indices.length);
  out.set(field.restIndices, 0);
  out.set(indices, field.restIndices.length);
  return { positions: new Float32Array(positions), indices: out };
}

const fieldCache = new WeakMap<MeshData, Map<LabelPlacement, LabelField>>();

/**
 * Write `text` on the part at `placementOnPart`. See the top of this file.
 * Repeated calls with the same mesh and placement objects reuse the prepared
 * field, so labelling N copies costs one face search and N small fills.
 */
export function applyLabel(mesh: MeshData, placementOnPart: LabelPlacement, text: string): MeshData {
  let perMesh = fieldCache.get(mesh);
  if (!perMesh) fieldCache.set(mesh, (perMesh = new Map()));
  let field = perMesh.get(placementOnPart);
  if (!field) perMesh.set(placementOnPart, (field = prepareLabelField(mesh, placementOnPart)));
  return applyPreparedLabel(field, text);
}

// ── Choosing the face (part preparation) ────────────────────────────────────

export interface LabelFaceCandidate {
  origin: V3;
  normal: V3;
  right: V3;
  /** Size of the face's bounding rectangle along and across the text, mm. */
  faceWidthMm: number;
  faceHeightMm: number;
  areaMm2: number;
  /** Thinnest material behind the label's rectangle, mm. */
  wallMm: number;
  /** Angle between the face and the bed (XY), degrees. */
  tiltDeg: number;
  /** Which way the face looks, in words. */
  sideHe: string;
  /** Stable key of the face, for "do not suggest this face". */
  key: string;
}

export const faceKey = (normal: V3, offset: number): string => `${normal.map((c) => Math.round(c * 100)).join(",")}|${Math.round(offset * 10)}`;

function sideName(n: V3): string {
  const ax = Math.abs(n[0]), ay = Math.abs(n[1]), az = Math.abs(n[2]);
  if (az >= ax && az >= ay) return n[2] > 0 ? "צד עליון" : "צד תחתון";
  if (ax >= ay) return n[0] > 0 ? "צד ‎+X" : "צד ‎−X";
  return n[1] > 0 ? "צד ‎+Y" : "צד ‎−Y";
}

/** Thinnest wall behind a label rectangle, by rays from a grid of its points. */
export function wallBehind(bvh: MeshBvh, placement: Pick<LabelPlacement, "origin" | "normal" | "right" | "chars" | "style">): number {
  const f = frameOf(placement);
  const size = labelSizeMm(placement.chars, placement.style);
  let best = Infinity;
  for (let i = 0; i <= 8; i++) {
    for (let j = 0; j <= 2; j++) {
      const a = -size.widthMm / 2 + (size.widthMm * i) / 8, b = -size.heightMm / 2 + (size.heightMm * j) / 2;
      const hit = bvh.raycastClosest(
        { x: f.o[0] + f.u[0] * a + f.v[0] * b - f.n[0] * 1e-3, y: f.o[1] + f.u[1] * a + f.v[1] * b - f.n[1] * 1e-3, z: f.o[2] + f.u[2] * a + f.v[2] * b - f.n[2] * 1e-3 },
        { x: -f.n[0], y: -f.n[1], z: -f.n[2] }
      );
      if (hit && hit.distance + 1e-3 < best) best = hit.distance + 1e-3;
    }
  }
  return best;
}

/**
 * Faces a label of this size could go on, best first: flat, large enough for
 * the rectangle with its margin, with the most wall behind. `banned` faces
 * (marked "no label") are left out. These are suggestions for a person to
 * confirm — a face can be the part's show side, which no rule here can know.
 */
export function suggestLabelFaces(mesh: MeshData, bvh: MeshBvh, chars: number, style: LabelStyle, banned: string[] = [], limit = 5): LabelFaceCandidate[] {
  const adj = buildAdjacency(mesh);
  const planes = planarRegions(mesh, adj);
  const size = labelSizeMm(chars, style);
  const need = (size.widthMm + 2 * LABEL_DEFAULTS.marginMm) * (size.heightMm + 2 * LABEL_DEFAULTS.marginMm);
  const p = mesh.positions;
  const out: LabelFaceCandidate[] = [];
  const regions = planes.regions.filter((r) => r.areaMm2 >= need).sort((a, b) => b.areaMm2 - a.areaMm2).slice(0, 40);
  for (const r of regions) {
    const key = faceKey(r.normal, r.offset);
    if (banned.includes(key)) continue;
    // Read along the face's longest direction: try the horizontal in-plane
    // axis first (text that reads level), then the other one.
    const basis = planeBasis(r.normal);
    const flat = Math.abs(r.normal[2]) > 0.999;
    const candidates: V3[] = flat ? [[1, 0, 0], [0, 1, 0]] : [basis.u, basis.v];
    let found: LabelFaceCandidate | null = null;
    for (const right of candidates) {
      const f = frameOf({ origin: r.centroid, normal: r.normal, right });
      let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
      for (const t of r.triangles) {
        for (let q = 0; q < 3; q++) {
          const vi = mesh.indices[t * 3 + q] * 3;
          const [a, b] = to2d(f, p[vi], p[vi + 1], p[vi + 2]);
          if (a < minU) minU = a;
          if (a > maxU) maxU = a;
          if (b < minV) minV = b;
          if (b > maxV) maxV = b;
        }
      }
      // Try the centroid, then a grid of spots across the face.
      const spots: [number, number][] = [[0, 0]];
      for (let i = 1; i < 6; i++) for (let j = 1; j < 6; j++) spots.push([minU + ((maxU - minU) * i) / 6, minV + ((maxV - minV) * j) / 6]);
      for (const [a, b] of spots) {
        const origin: V3 = [f.o[0] + f.u[0] * a + f.v[0] * b, f.o[1] + f.u[1] * a + f.v[1] * b, f.o[2] + f.u[2] * a + f.v[2] * b];
        const trial = { origin, normal: r.normal, right, chars, style, glyphs: {} };
        try {
          prepareLabelField(mesh, trial, { adj, planes });
        } catch {
          continue;
        }
        found = {
          origin,
          normal: r.normal,
          right,
          faceWidthMm: maxU - minU,
          faceHeightMm: maxV - minV,
          areaMm2: r.areaMm2,
          wallMm: wallBehind(bvh, trial),
          tiltDeg: (Math.acos(Math.min(1, Math.abs(r.normal[2]))) * 180) / Math.PI,
          sideHe: sideName(r.normal),
          key,
        };
        break;
      }
      if (found) break;
    }
    if (found) out.push(found);
  }
  // Faces that would print stepped go last; among the rest, more wall first.
  const stepped = (c: LabelFaceCandidate): number => (c.tiltDeg > LABEL_DEFAULTS.flatBelowDeg && c.tiltDeg < LABEL_DEFAULTS.shallowBelowDeg ? 1 : 0);
  out.sort((a, b) => stepped(a) - stepped(b) || Math.min(b.wallMm, 10) - Math.min(a.wallMm, 10) || b.areaMm2 - a.areaMm2);
  return out.slice(0, limit);
}

export interface LabelCheck {
  /** Null when the label may be applied; otherwise why not, with numbers. */
  refusedHe: string | null;
  strokeMm: number;
  wallBehindMm: number;
  /** Wall left behind a debossed label, mm. */
  wallLeftMm: number;
  tiltDeg: number;
}

/** The acceptance rules of §8.2 for one placement. */
export function checkLabelPlacement(bvh: MeshBvh, placement: Omit<LabelPlacement, "glyphs">, minWallMm: number): LabelCheck {
  const { strokeMm } = labelMetrics(placement.style);
  const wall = wallBehind(bvh, placement);
  const left = placement.style.mode === "deboss" ? wall - placement.style.depthMm : wall;
  const tiltDeg = (Math.acos(Math.min(1, Math.abs(placement.normal[2]))) * 180) / Math.PI;
  let refusedHe: string | null = null;
  if (placement.style.capHeightMm < LABEL_DEFAULTS.minCapHeightMm) refusedHe = `גובה האות ${placement.style.capHeightMm} מ״מ קטן מהמינימום (${LABEL_DEFAULTS.minCapHeightMm} מ״מ).`;
  else if (strokeMm < LABEL_DEFAULTS.minStrokeMm - 1e-9)
    refusedHe = `בגובה אות ${placement.style.capHeightMm} מ״מ עובי הקו הוא ${strokeMm.toFixed(2)} מ״מ, מתחת ל-${LABEL_DEFAULTS.minStrokeMm}. הגדילו את גובה האות ל-${(LABEL_DEFAULTS.minStrokeMm / LABEL_DEFAULTS.strokeRatio).toFixed(1)} מ״מ לפחות.`;
  else if (left < minWallMm - 1e-9)
    refusedHe = `אחרי ההטבעה הדופן שמאחוריה יורדת ל-${Math.max(0, left).toFixed(2)} מ״מ; המינימום לחומר הוא ${minWallMm} מ״מ. בחרו פאה אחרת, הקטינו את העומק, או בחרו הבלטה.`;
  else if (tiltDeg > LABEL_DEFAULTS.flatBelowDeg && tiltDeg < LABEL_DEFAULTS.shallowBelowDeg)
    refusedHe = `הפאה נוטה ${tiltDeg.toFixed(0)}° מהמצע, והאותיות ייצאו מדורגות (מתחת ל-${LABEL_DEFAULTS.shallowBelowDeg}°). בחרו פאה אחרת.`;
  return { refusedHe, strokeMm, wallBehindMm: wall, wallLeftMm: left, tiltDeg };
}

/** A complete placement: the chosen face plus glyph outlines at the style's size. */
export function makeLabelPlacement(kernel: GeometryKernel, face: Pick<LabelFaceCandidate, "origin" | "normal" | "right">, chars: number, style: LabelStyle): LabelPlacement {
  return { origin: face.origin, normal: face.normal, right: face.right, chars, style, glyphs: buildGlyphs(kernel, style) };
}
