/**
 * The 24 axis-aligned orientations of a part, and the subset each
 * orientation mode allows.
 *
 * Axis-aligned turns are the default candidate set because they keep the
 * part's own flat faces flat in the build — which is what the operator
 * expects and what MJF accuracy likes — and because a rotated voxel mask
 * stays exact (no resampling). Arbitrary angles can be added later as extra
 * matrices without touching the engine.
 */

import type { MeshData } from "@/lib/geometry/meshData";
import type { OrientationMode } from "./types";

/** Row-major 3×3 rotation matrices: all proper rotations of the cube. */
export const ORIENTATIONS: number[][] = (() => {
  const out: number[][] = [];
  const axes = [
    [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1],
  ];
  // Identity first so "locked" is index 0, then the three other turns about
  // Z, so "zOnly" is indices 0..3 — both by construction of the sort below.
  for (const x of axes) {
    for (const y of axes) {
      if (x[0] * y[0] + x[1] * y[1] + x[2] * y[2] !== 0) continue;
      const z = [
        x[1] * y[2] - x[2] * y[1],
        x[2] * y[0] - x[0] * y[2],
        x[0] * y[1] - x[1] * y[0],
      ];
      // Columns are the images of the part's X, Y, Z axes.
      out.push([x[0], y[0], z[0], x[1], y[1], z[1], x[2], y[2], z[2]]);
    }
  }
  const keepsZ = (m: number[]): boolean => m[8] === 1;
  const isIdentity = (m: number[]): boolean => m[0] === 1 && m[4] === 1 && m[8] === 1;
  out.sort((a, b) => {
    const ra = isIdentity(a) ? 0 : keepsZ(a) ? 1 : 2;
    const rb = isIdentity(b) ? 0 : keepsZ(b) ? 1 : 2;
    return ra - rb;
  });
  return out;
})();

/** Rotate a mesh by a row-major 3×3 matrix (indices are shared). */
export function rotateMesh(mesh: MeshData, m: number[]): MeshData {
  const src = mesh.positions;
  const out = new Float32Array(src.length);
  for (let i = 0; i < src.length; i += 3) {
    const x = src[i], y = src[i + 1], z = src[i + 2];
    out[i] = m[0] * x + m[1] * y + m[2] * z;
    out[i + 1] = m[3] * x + m[4] * y + m[5] * z;
    out[i + 2] = m[6] * x + m[7] * y + m[8] * z;
  }
  return { positions: out, indices: mesh.indices };
}

/** Size of the part's bounding box after rotation `m`. */
export function rotatedExtent(
  size: { x: number; y: number; z: number },
  m: number[]
): { x: number; y: number; z: number } {
  return {
    x: Math.abs(m[0]) * size.x + Math.abs(m[1]) * size.y + Math.abs(m[2]) * size.z,
    y: Math.abs(m[3]) * size.x + Math.abs(m[4]) * size.y + Math.abs(m[5]) * size.z,
    z: Math.abs(m[6]) * size.x + Math.abs(m[7]) * size.y + Math.abs(m[8]) * size.z,
  };
}

/**
 * Orientation indices a mode allows for a part of the given size.
 * "flat"/"upright" compare with a 1% tolerance so a cube is not rejected by
 * float noise in its own dimensions.
 */
export function allowedOrientations(
  mode: OrientationMode,
  size: { x: number; y: number; z: number }
): number[] {
  if (mode === "locked") return [0];
  if (mode === "zOnly") return [0, 1, 2, 3];
  const all = ORIENTATIONS.map((_, i) => i);
  if (mode === "free") return all;
  const smallest = Math.min(size.x, size.y, size.z);
  const largest = Math.max(size.x, size.y, size.z);
  const tol = largest * 0.01 + 1e-6;
  return all.filter((i) => {
    const z = rotatedExtent(size, ORIENTATIONS[i]).z;
    return mode === "flat" ? z <= smallest + tol : z >= largest - tol;
  });
}
