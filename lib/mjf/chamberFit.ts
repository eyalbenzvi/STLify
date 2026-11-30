/**
 * Does the part fit the build chamber — straight, turned, or only diagonally?
 *
 * Axis-aligned fit is a comparison of sorted dimensions. The diagonal test
 * samples rotations of a thinned vertex set: not a proof of the minimal
 * bounding box, but a part that only fits at some odd angle is found, and a
 * "does not fit" verdict means none of several thousand orientations worked.
 */

import type { MeshData } from "@/lib/geometry/meshData";

export type ChamberFit = "fits" | "fitsRotated" | "fitsDiagonally" | "tooLarge";

export interface ChamberFitResult {
  fit: ChamberFit;
  /** Rotation (row-major 3×3) that makes it fit, when diagonal. */
  rotation: number[] | null;
}

function extentUnder(points: Float32Array, m: number[]): [number, number, number] {
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < points.length; i += 3) {
    const x = points[i], y = points[i + 1], z = points[i + 2];
    for (let r = 0; r < 3; r++) {
      const v = m[r * 3] * x + m[r * 3 + 1] * y + m[r * 3 + 2] * z;
      if (v < lo[r]) lo[r] = v;
      if (v > hi[r]) hi[r] = v;
    }
  }
  return [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]];
}

function eulerMatrix(a: number, b: number, c: number): number[] {
  const ca = Math.cos(a), sa = Math.sin(a);
  const cb = Math.cos(b), sb = Math.sin(b);
  const cc = Math.cos(c), sc = Math.sin(c);
  return [
    cc * cb, cc * sb * sa - sc * ca, cc * sb * ca + sc * sa,
    sc * cb, sc * sb * sa + cc * ca, sc * sb * ca - cc * sa,
    -sb, cb * sa, cb * ca,
  ];
}

export function checkChamberFit(
  mesh: MeshData,
  chamberMm: { x: number; y: number; z: number }
): ChamberFitResult {
  const identity = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const size = extentUnder(mesh.positions, identity);
  const fitsAs = (s: number[]): boolean =>
    s[0] <= chamberMm.x + 1e-6 && s[1] <= chamberMm.y + 1e-6 && s[2] <= chamberMm.z + 1e-6;
  if (fitsAs(size)) return { fit: "fits", rotation: null };
  const perms = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
  if (perms.some((q) => fitsAs([size[q[0]], size[q[1]], size[q[2]]]))) {
    return { fit: "fitsRotated", rotation: null };
  }
  // Thin the vertices: the extent only needs the extreme points.
  const total = mesh.positions.length / 3;
  const stride = Math.max(1, Math.floor(total / 4000));
  const pts = new Float32Array(Math.ceil(total / stride) * 3);
  for (let i = 0, o = 0; i < total; i += stride, o += 3) {
    pts[o] = mesh.positions[i * 3];
    pts[o + 1] = mesh.positions[i * 3 + 1];
    pts[o + 2] = mesh.positions[i * 3 + 2];
  }
  const step = Math.PI / 18;
  for (let a = 0; a < Math.PI; a += step) {
    for (let b = 0; b < Math.PI; b += step) {
      for (let c = 0; c < Math.PI; c += step) {
        const m = eulerMatrix(a, b, c);
        if (fitsAs(extentUnder(pts, m))) {
          // Confirm on every vertex before promising a fit.
          if (stride === 1 || fitsAs(extentUnder(mesh.positions, m))) {
            return { fit: "fitsDiagonally", rotation: m };
          }
        }
      }
    }
  }
  return { fit: "tooLarge", rotation: null };
}
