/**
 * Local surface offsets: thicken walls that are too thin, open gaps that
 * are too narrow.
 *
 * Both are the same operation. Every face measured below the target is
 * moved along its normal by half the shortfall — outward for a thin wall
 * (both of its faces are measured thin, so together they make up the whole
 * shortfall), inward for a narrow gap. Faces that are fine stay where they
 * are, so the part changes only where it has to and by no more than it has
 * to: the edge of a thin plate does not move, its two large faces do.
 *
 * A vertex is shared by faces that may want different offsets. Its move is
 * the smallest vector that puts every adjacent plane where it should be
 * (least squares over the distinct adjacent normals), which keeps flat faces
 * flat and corners sharp. Nothing here needs the geometry kernel, so it also
 * works on meshes the kernel refuses.
 */

import { MeshBvh } from "@/lib/geometry/bvh";
import type { MeshData } from "@/lib/geometry/meshData";
import { findSelfIntersections } from "@/lib/geometry/repair/selfIntersection";
import { measureGapWidth } from "./checks";
import { measureWallThickness } from "./wallThickness";

export interface ReshapeResult {
  mesh: MeshData;
  /** Surface area that was moved, mm². */
  changedAreaMm2: number;
  /** Largest distance any face was moved, mm. */
  maxOffsetMm: number;
  /** Smallest wall (or gap) before and after, mm. */
  beforeMm: number;
  afterMm: number;
  /** Area still below the target after the last round, mm². */
  remainingAreaMm2: number;
  /**
   * Set when the change was thrown away because it would have damaged the
   * part; `mesh` is then the input, untouched.
   */
  rejectedHe: string | null;
}

/** Faces closer than this are touching surfaces of a faulty mesh, not a wall or a gap. */
const DEFECT_MM = 0.1;

/** Map every vertex to the first vertex at the same position. */
function weldMap(positions: Float32Array): Int32Array {
  const count = positions.length / 3;
  const map = new Int32Array(count);
  const seen = new Map<string, number>();
  for (let v = 0; v < count; v++) {
    const key = `${Math.round(positions[v * 3] * 1e4)},${Math.round(positions[v * 3 + 1] * 1e4)},${Math.round(positions[v * 3 + 2] * 1e4)}`;
    const first = seen.get(key);
    if (first === undefined) {
      seen.set(key, v);
      map[v] = v;
    } else map[v] = first;
  }
  return map;
}

/** Move each triangle's plane along its normal by `offset[t]` mm. */
export function offsetTriangles(mesh: MeshData, offset: Float32Array): MeshData {
  const p = mesh.positions;
  const idx = mesh.indices;
  const triangles = idx.length / 3;
  const weld = weldMap(p);
  const normals = new Float32Array(triangles * 3);
  for (let t = 0; t < triangles; t++) {
    const a = idx[t * 3] * 3, b = idx[t * 3 + 1] * 3, c = idx[t * 3 + 2] * 3;
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    if (len > 1e-12) {
      normals[t * 3] = nx / len;
      normals[t * 3 + 1] = ny / len;
      normals[t * 3 + 2] = nz / len;
    }
  }
  // Triangles around each welded vertex.
  const around = new Map<number, number[]>();
  for (let t = 0; t < triangles; t++) {
    for (let c = 0; c < 3; c++) {
      const v = weld[idx[t * 3 + c]];
      const list = around.get(v);
      if (list) list.push(t);
      else around.set(v, [t]);
    }
  }
  const move = new Float32Array(p.length);
  for (const [v, list] of around) {
    if (!list.some((t) => offset[t] !== 0)) continue;
    // Distinct plane directions at this vertex, each with the offset of
    // largest magnitude asked for by its faces.
    const dirs: number[][] = [];
    for (const t of list) {
      const nx = normals[t * 3], ny = normals[t * 3 + 1], nz = normals[t * 3 + 2];
      if (nx === 0 && ny === 0 && nz === 0) continue;
      const hit = dirs.find((d) => d[0] * nx + d[1] * ny + d[2] * nz > 0.985);
      if (hit) {
        if (Math.abs(offset[t]) > Math.abs(hit[3])) hit[3] = offset[t];
      } else dirs.push([nx, ny, nz, offset[t]]);
    }
    // (Σ n nᵀ + εI) m = Σ d n — the damping picks the shortest move when the
    // planes do not pin the vertex in every direction.
    const e = 1e-4;
    let a00 = e, a01 = 0, a02 = 0, a11 = e, a12 = 0, a22 = e, b0 = 0, b1 = 0, b2 = 0, reach = 0;
    for (const [nx, ny, nz, d] of dirs) {
      a00 += nx * nx; a01 += nx * ny; a02 += nx * nz;
      a11 += ny * ny; a12 += ny * nz; a22 += nz * nz;
      b0 += d * nx; b1 += d * ny; b2 += d * nz;
      reach = Math.max(reach, Math.abs(d));
    }
    const c00 = a11 * a22 - a12 * a12, c01 = a02 * a12 - a01 * a22, c02 = a01 * a12 - a02 * a11;
    const det = a00 * c00 + a01 * c01 + a02 * c02;
    if (Math.abs(det) < 1e-18) continue;
    const c11 = a00 * a22 - a02 * a02, c12 = a01 * a02 - a00 * a12, c22 = a00 * a11 - a01 * a01;
    let mx = (c00 * b0 + c01 * b1 + c02 * b2) / det;
    let my = (c01 * b0 + c11 * b1 + c12 * b2) / det;
    let mz = (c02 * b0 + c12 * b1 + c22 * b2) / det;
    // Nearly parallel planes with different offsets ask for a spike.
    const len = Math.hypot(mx, my, mz);
    if (len > reach * 3) {
      const s = (reach * 3) / len;
      mx *= s; my *= s; mz *= s;
    }
    move[v * 3] = mx; move[v * 3 + 1] = my; move[v * 3 + 2] = mz;
  }
  const positions = new Float32Array(p.length);
  for (let v = 0; v < p.length / 3; v++) {
    const w = weld[v];
    positions[v * 3] = p[v * 3] + move[w * 3];
    positions[v * 3 + 1] = p[v * 3 + 1] + move[w * 3 + 1];
    positions[v * 3 + 2] = p[v * 3 + 2] + move[w * 3 + 2];
  }
  return { positions, indices: mesh.indices };
}

function reshape(
  mesh: MeshData,
  targetMm: number,
  measure: (m: MeshData) => { value: Float32Array; area: Float32Array },
  /** The opposite measure, which the change must not make worse. */
  sideEffect: (m: MeshData) => { value: Float32Array; area: Float32Array; limitMm: number },
  sign: 1 | -1
): ReshapeResult {
  // A little past the target, so the re-check does not land on the limit.
  const margin = 0.02;
  const below = (m: { value: Float32Array; area: Float32Array }, limit: number): { area: number; min: number } => {
    let area = 0, min = Infinity;
    for (let t = 0; t < m.value.length; t++) {
      if (m.value[t] < DEFECT_MM) continue;
      if (m.value[t] < min) min = m.value[t];
      if (m.value[t] < limit - 0.005) area += m.area[t];
    }
    return { area, min };
  };
  const first = measure(mesh);
  const start = below(first, targetMm);
  const unchanged = (rejectedHe: string | null): ReshapeResult => ({
    mesh,
    changedAreaMm2: 0,
    maxOffsetMm: 0,
    beforeMm: start.min,
    afterMm: start.min,
    remainingAreaMm2: start.area,
    rejectedHe,
  });
  if (start.area === 0) return unchanged(null);
  const triangles = mesh.indices.length / 3;
  if (triangles <= 400_000 && findSelfIntersections(mesh, 1).pairCount > 0) {
    return unchanged("הרשת חותכת את עצמה, ואי אפשר להזיז בה משטחים בבטחה. הריצו קודם את התיקון האוטומטי של הרשת.");
  }

  let current = mesh;
  let changedAreaMm2 = 0;
  let maxOffsetMm = 0;
  const moved = new Uint8Array(mesh.indices.length / 3);
  for (let round = 0; round < 4; round++) {
    const { value, area } = round === 0 ? first : measure(current);
    // How far each face may move before it runs into something: a wall is
    // not thickened across a slot, a gap is not opened through its own wall.
    const side = sideEffect(current);
    const offset = new Float32Array(value.length);
    let any = false;
    for (let t = 0; t < value.length; t++) {
      if (value[t] >= DEFECT_MM && value[t] < targetMm - 0.005 && area[t] > 0) {
        const room = sign > 0 ? (side.value[t] - side.limitMm) * 0.45 : (side.value[t] - side.limitMm) / 2;
        const d = Math.min((targetMm - value[t]) / 2 + margin, Number.isFinite(room) ? room : Infinity);
        if (d < 0.01) continue;
        offset[t] = sign * d;
        any = true;
        if (!moved[t]) {
          moved[t] = 1;
          changedAreaMm2 += area[t];
        }
        // Rounds add up; this is a fair upper estimate per face.
        if (round === 0) maxOffsetMm = Math.max(maxOffsetMm, d);
      }
    }
    if (!any) break;
    current = offsetTriangles(current, offset);
  }

  // The change is kept only if it helped and broke nothing: moving faces of
  // a mesh that is already tangled, or closer together than the move, makes
  // surfaces pass through one another.
  const end = below(measure(current), targetMm);
  if (triangles <= 400_000 && findSelfIntersections(current, 1).pairCount > 0) {
    return unchanged("השינוי היה גורם למשטחים של החלק לחדור זה לזה.");
  }
  if (end.area >= start.area || end.min < start.min - 0.01) {
    return unchanged("השינוי לא שיפר את המדידה.");
  }
  const sideBefore = sideEffect(mesh);
  const sideAfter = sideEffect(current);
  if (below(sideAfter, sideBefore.limitMm).area > below(sideBefore, sideBefore.limitMm).area * 1.1 + 1) {
    return unchanged(sign > 0 ? "העיבוי היה סוגר מרווחים בחלק." : "ההרחבה הייתה מדללת דפנות אל מתחת למינימום.");
  }
  return { mesh: current, changedAreaMm2, maxOffsetMm, beforeMm: start.min, afterMm: end.min, remainingAreaMm2: end.area, rejectedHe: null };
}

const wallsOf = (m: MeshData): { value: Float32Array; area: Float32Array } => {
  const w = measureWallThickness(m);
  return { value: w.thickness, area: w.area };
};
const gapsOf = (m: MeshData): { value: Float32Array; area: Float32Array } => {
  const bvh = new MeshBvh(m);
  return { value: measureGapWidth(m, bvh), area: measureWallThickness(m, bvh).area };
};

/** Thicken every wall thinner than `targetMm` up to it, and nothing else. */
export function thickenWalls(mesh: MeshData, targetMm: number, minGapMm = 0.5): ReshapeResult {
  return reshape(mesh, targetMm, wallsOf, (m) => ({ ...gapsOf(m), limitMm: minGapMm }), 1);
}

/** Open every gap narrower than `targetMm` up to it, and nothing else. */
export function widenGaps(mesh: MeshData, targetMm: number, minWallMm = 0.5): ReshapeResult {
  return reshape(mesh, targetMm, gapsOf, (m) => ({ ...wallsOf(m), limitMm: minWallMm }), -1);
}
