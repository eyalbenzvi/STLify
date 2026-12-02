/**
 * Off-axis orientations (F-10): 45° about the vertical, and the orientation
 * of the smallest bounding box.
 *
 * They are EXTRA candidates, offered only to parts that do not fit the
 * chamber on the axes or that are long and thin: a diagonal part prints with
 * stair-stepped flat faces, so it is never the default.
 *
 * The 24 axis-aligned orientations permute a part's bounding box, so their
 * extents follow from the box alone. That is false off the axes — a box
 * turned 45° is wider than `|R|·size` only for a box; for anything else the
 * rotated box of the BOX overstates the part. Extents here always come from
 * the part's own vertices.
 */

import type { MeshData } from "@/lib/geometry/meshData";

export type Matrix3 = number[];

const S = Math.SQRT1_2;
/** Row-major rotation by +45° about Z. */
export const RZ45: Matrix3 = [S, -S, 0, S, S, 0, 0, 0, 1];
/** …about X and about Y: a long part leaning across the chamber's height. */
export const RX45: Matrix3 = [1, 0, 0, 0, S, -S, 0, S, S];
export const RY45: Matrix3 = [S, 0, S, 0, 1, 0, -S, 0, S];

export function multiply3(a: Matrix3, b: Matrix3): Matrix3 {
  const out = new Array<number>(9);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      out[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c];
    }
  }
  return out;
}

export function sameMatrix(a: Matrix3, b: Matrix3, tol = 1e-6): boolean {
  for (let i = 0; i < 9; i++) if (Math.abs(a[i] - b[i]) > tol) return false;
  return true;
}

/** True when every entry is 0 or ±1: one of the 24 cube rotations. */
/**
 * A lean of less than 30° out of an axis-aligned pose about a horizontal
 * axis: what the quality orientation gives a flat part. (45° about the
 * vertical, or a 45° lean, are the "diagonal" poses and are not this.)
 */
export function isQualityLean(m: Matrix3): boolean {
  if (isAxisAligned(m)) return false;
  const up = Math.max(Math.abs(m[6]), Math.abs(m[7]), Math.abs(m[8]));
  return up > 0.866 && up < 1 - 1e-9;
}

export function isAxisAligned(m: Matrix3): boolean {
  return m.every((v) => Math.abs(v) < 1e-6 || Math.abs(Math.abs(v) - 1) < 1e-6);
}

/** Bounding-box size of the mesh after rotation `m`, from its vertices. */
export function meshExtent(mesh: MeshData, m: Matrix3): { x: number; y: number; z: number } {
  const p = mesh.positions;
  let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
  for (let i = 0; i < p.length; i += 3) {
    const x = m[0] * p[i] + m[1] * p[i + 1] + m[2] * p[i + 2];
    const y = m[3] * p[i] + m[4] * p[i + 1] + m[5] * p[i + 2];
    const z = m[6] * p[i] + m[7] * p[i + 1] + m[8] * p[i + 2];
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
    if (z < z0) z0 = z;
    if (z > z1) z1 = z;
  }
  if (p.length === 0) return { x: 0, y: 0, z: 0 };
  return { x: x1 - x0, y: y1 - y0, z: z1 - z0 };
}

/** 2D convex hull (monotone chain), counter-clockwise, as flat [x, y, …]. */
export function convexHull2d(points: Float64Array): number[] {
  const n = points.length / 2;
  const order = Array.from({ length: n }, (_, i) => i).sort(
    (a, b) => points[a * 2] - points[b * 2] || points[a * 2 + 1] - points[b * 2 + 1]
  );
  const cross = (o: number, a: number, b: number): number =>
    (points[a * 2] - points[o * 2]) * (points[b * 2 + 1] - points[o * 2 + 1]) -
    (points[a * 2 + 1] - points[o * 2 + 1]) * (points[b * 2] - points[o * 2]);
  const hull: number[] = [];
  for (const i of order) {
    while (hull.length >= 2 && cross(hull[hull.length - 2], hull[hull.length - 1], i) <= 0) hull.pop();
    hull.push(i);
  }
  const lower = hull.length + 1;
  for (let k = order.length - 2; k >= 0; k--) {
    const i = order[k];
    while (hull.length >= lower && cross(hull[hull.length - 2], hull[hull.length - 1], i) <= 0) hull.pop();
    hull.push(i);
  }
  hull.pop();
  const out: number[] = [];
  for (const i of hull) out.push(points[i * 2], points[i * 2 + 1]);
  return out;
}

/** How many face directions and vertices the bounding-box search looks at. */
const MAX_NORMALS = 16;
const MAX_VERTICES = 4000;

/**
 * Rotation that lays the part's smallest bounding box along the axes.
 *
 * A minimum-volume box of a convex body is flush with one of its faces, so
 * the candidates for the box's "floor" are the hull's face normals. The
 * mesh's own dominant face directions (by area) stand in for the hull's:
 * for the prismatic parts this is meant for they are the same set, and a
 * part with no dominant flat face gains nothing from a diagonal anyway.
 * For each direction the best in-plane turn is found on the 2D hull of the
 * projected vertices (the smallest rectangle is flush with a hull edge).
 *
 * Returns null when the best box is no smaller than the axis-aligned one.
 */
export function minBoxOrientation(mesh: MeshData): Matrix3 | null {
  const p = mesh.positions;
  const idx = mesh.indices;
  if (idx.length < 12) return null;
  // Accumulate triangle area per quantised normal direction.
  const bins = new Map<string, { n: [number, number, number]; area: number }>();
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3;
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-12) continue;
    nx /= len;
    ny /= len;
    nz /= len;
    // A face and its opposite define the same box direction.
    if (nz < -1e-9 || (Math.abs(nz) <= 1e-9 && (ny < -1e-9 || (Math.abs(ny) <= 1e-9 && nx < 0)))) {
      nx = -nx;
      ny = -ny;
      nz = -nz;
    }
    const key = `${Math.round(nx * 50)},${Math.round(ny * 50)},${Math.round(nz * 50)}`;
    const bin = bins.get(key);
    if (bin) bin.area += len;
    else bins.set(key, { n: [nx, ny, nz], area: len });
  }
  const normals = [...bins.values()].sort((a, b) => b.area - a.area).slice(0, MAX_NORMALS);

  const vertexCount = p.length / 3;
  const stride = Math.max(1, Math.ceil(vertexCount / MAX_VERTICES));
  const used = Math.ceil(vertexCount / stride);
  const flat = new Float64Array(used * 2);

  const identity = meshExtent(mesh, [1, 0, 0, 0, 1, 0, 0, 0, 1]);
  let bestVolume = identity.x * identity.y * identity.z;
  let best: Matrix3 | null = null;
  for (const { n } of normals) {
    // Any unit vector across n, then the third axis.
    const ref = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    let ux = ref[1] * n[2] - ref[2] * n[1], uy = ref[2] * n[0] - ref[0] * n[2], uz = ref[0] * n[1] - ref[1] * n[0];
    const ul = Math.hypot(ux, uy, uz);
    ux /= ul;
    uy /= ul;
    uz /= ul;
    const vx = n[1] * uz - n[2] * uy, vy = n[2] * ux - n[0] * uz, vz = n[0] * uy - n[1] * ux;
    let h0 = Infinity, h1 = -Infinity;
    for (let i = 0, o = 0; i < vertexCount; i += stride, o += 2) {
      const x = p[i * 3], y = p[i * 3 + 1], z = p[i * 3 + 2];
      flat[o] = x * ux + y * uy + z * uz;
      flat[o + 1] = x * vx + y * vy + z * vz;
      const h = x * n[0] + y * n[1] + z * n[2];
      if (h < h0) h0 = h;
      if (h > h1) h1 = h;
    }
    const hull = convexHull2d(flat);
    const m = hull.length / 2;
    for (let e = 0; e < m; e++) {
      const f = (e + 1) % m;
      let dx = hull[f * 2] - hull[e * 2], dy = hull[f * 2 + 1] - hull[e * 2 + 1];
      const dl = Math.hypot(dx, dy);
      if (dl < 1e-9) continue;
      dx /= dl;
      dy /= dl;
      let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
      for (let k = 0; k < m; k++) {
        const a = hull[k * 2] * dx + hull[k * 2 + 1] * dy;
        const b = -hull[k * 2] * dy + hull[k * 2 + 1] * dx;
        if (a < a0) a0 = a;
        if (a > a1) a1 = a;
        if (b < b0) b0 = b;
        if (b > b1) b1 = b;
      }
      const volume = (a1 - a0) * (b1 - b0) * (h1 - h0);
      if (volume < bestVolume * 0.98) {
        bestVolume = volume;
        // Rows are the box axes in part coordinates: R·p gives box coordinates.
        const ax = [ux * dx + vx * dy, uy * dx + vy * dy, uz * dx + vz * dy];
        const bx = [-ux * dy + vx * dx, -uy * dy + vy * dx, -uz * dy + vz * dx];
        best = [...ax, ...bx, n[0], n[1], n[2]];
      }
    }
  }
  return best;
}

/** The same rotation with each of its three axes turned to vertical. */
export function axisPermutations(m: Matrix3): Matrix3[] {
  const r = [m.slice(0, 3), m.slice(3, 6), m.slice(6, 9)];
  // Cyclic permutations of the rows keep the determinant +1.
  return [
    [...r[0], ...r[1], ...r[2]],
    [...r[1], ...r[2], ...r[0]],
    [...r[2], ...r[0], ...r[1]],
  ];
}
