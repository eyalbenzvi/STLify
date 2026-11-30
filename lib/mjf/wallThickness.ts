/**
 * Wall thickness by inward ray casting.
 *
 * For every triangle a ray leaves the centroid along the inward normal; the
 * distance to the first surface it meets is the local wall thickness. This
 * measures at MESH resolution, which is what thin-wall detection needs: a
 * 0.4 mm wall on a 200 mm part would need a quarter-billion voxels to see.
 * Thick sections are the opposite problem and are measured on the voxel
 * grid instead (see checks.ts).
 *
 * Unlike the editor's sampled check (analysis/thickness.ts) this visits
 * every triangle and needs no kernel solid, so it also works on meshes the
 * kernel refuses.
 */

import { MeshBvh } from "@/lib/geometry/bvh";
import type { MeshData } from "@/lib/geometry/meshData";

export interface WallThicknessResult {
  /** Per-triangle thickness, mm (Infinity when the ray leaves the mesh). */
  thickness: Float32Array;
  /** Per-triangle area, mm². */
  area: Float32Array;
  minMm: number;
  /** Surface area thinner than a threshold, mm². */
  areaBelow: (thresholdMm: number) => number;
}

export function measureWallThickness(mesh: MeshData, bvh = new MeshBvh(mesh)): WallThicknessResult {
  const p = mesh.positions;
  const idx = mesh.indices;
  const n = idx.length / 3;
  const thickness = new Float32Array(n).fill(Infinity);
  const area = new Float32Array(n);
  const b = bvh.bounds();
  const diagonal = Math.hypot(b.max.x - b.min.x, b.max.y - b.min.y, b.max.z - b.min.z);
  const backoff = Math.max(1e-4, diagonal * 1e-6);
  let minMm = Infinity;
  for (let t = 0; t < n; t++) {
    const a = idx[t * 3] * 3, bb = idx[t * 3 + 1] * 3, c = idx[t * 3 + 2] * 3;
    const ux = p[bb] - p[a], uy = p[bb + 1] - p[a + 1], uz = p[bb + 2] - p[a + 2];
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    area[t] = len / 2;
    if (len < 1e-12) continue;
    nx /= len; ny /= len; nz /= len;
    const origin = {
      x: (p[a] + p[bb] + p[c]) / 3 - nx * backoff,
      y: (p[a + 1] + p[bb + 1] + p[c + 1]) / 3 - ny * backoff,
      z: (p[a + 2] + p[bb + 2] + p[c + 2]) / 3 - nz * backoff,
    };
    const hit = bvh.raycastClosest(origin, { x: -nx, y: -ny, z: -nz });
    if (hit && hit.triangleIndex !== t) {
      thickness[t] = hit.distance + backoff;
      if (thickness[t] < minMm) minMm = thickness[t];
    }
  }
  return {
    thickness,
    area,
    minMm,
    areaBelow: (thresholdMm) => {
      let sum = 0;
      for (let t = 0; t < n; t++) if (thickness[t] < thresholdMm) sum += area[t];
      return sum;
    },
  };
}
