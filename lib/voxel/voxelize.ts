/**
 * Mesh → solid voxel grid by column parity.
 *
 * For every (x, y) column of voxel centres, collect the heights where the
 * column's vertical line crosses the surface, sort them, and fill between
 * alternate pairs. This is exact for a closed mesh, needs no kernel (so it
 * also runs on meshes Manifold rejects) and costs O(triangle footprint), not
 * O(grid).
 *
 * Two details keep it honest:
 *  - Sample lines are nudged by a tiny irrational fraction of a voxel. CAD
 *    exports put vertices and edges on round coordinates, exactly where an
 *    unjittered voxel centre lands; a line through a shared edge would count
 *    the crossing twice (or not at all) and flip the parity of the column.
 *  - A column with an odd number of crossings (an open or self-intersecting
 *    mesh) drops its last crossing and is counted in `oddColumns`, so the
 *    caller can tell the user the result is approximate instead of shipping
 *    a silently wrong solid.
 */

import type { MeshData } from "@/lib/geometry/meshData";
import { meshDataBounds } from "@/lib/geometry/meshData";
import { createGrid, type VoxelGrid } from "./grid";

export interface VoxelizeOptions {
  /** Empty voxels added on every side (flood fills need at least 1). */
  padVoxels?: number;
}

export interface VoxelizeResult {
  grid: VoxelGrid;
  /** Columns whose crossing count was odd — non-zero means a leaky mesh. */
  oddColumns: number;
}

const JITTER_X = 0.000123;
const JITTER_Y = 0.000271;

export function voxelizeMesh(
  mesh: MeshData,
  voxelMm: number,
  options: VoxelizeOptions = {}
): VoxelizeResult {
  const pad = Math.max(0, Math.floor(options.padVoxels ?? 1));
  const bounds = meshDataBounds(mesh);
  const h = voxelMm;
  const nx = Math.max(1, Math.ceil((bounds.max.x - bounds.min.x) / h)) + pad * 2;
  const ny = Math.max(1, Math.ceil((bounds.max.y - bounds.min.y) / h)) + pad * 2;
  const nz = Math.max(1, Math.ceil((bounds.max.z - bounds.min.z) / h)) + pad * 2;
  // Centre the mesh in its grid so the rounding slack is split evenly.
  const origin = {
    x: (bounds.min.x + bounds.max.x) / 2 - (nx * h) / 2,
    y: (bounds.min.y + bounds.max.y) / 2 - (ny * h) / 2,
    z: (bounds.min.z + bounds.max.z) / 2 - (nz * h) / 2,
  };
  const grid = createGrid(nx, ny, nz, h, origin);
  const oddColumns = fillGridFromMesh(grid, mesh);
  return { grid, oddColumns };
}

/**
 * Fill an existing (zeroed) grid from a mesh. Exposed separately so callers
 * that need a specific grid frame — the nesting engine snaps every part to
 * the build chamber's lattice — are not forced through the auto-fit above.
 * Returns the number of odd (leaky) columns.
 */
export function fillGridFromMesh(grid: VoxelGrid, mesh: MeshData): number {
  const { nx, ny, nz, voxelMm: h, origin, data } = grid;
  const p = mesh.positions;
  const idx = mesh.indices;
  const triCount = idx.length / 3;
  const x0 = origin.x + (0.5 + JITTER_X) * h;
  const y0 = origin.y + (0.5 + JITTER_Y) * h;

  // Pass 1 counts crossings per column, pass 2 stores them: two passes over
  // the triangles instead of one growable array per column.
  const counts = new Uint32Array(nx * ny + 1);
  let heights: Float32Array | null = null;
  let cursor: Uint32Array | null = null;

  for (let pass = 0; pass < 2; pass++) {
    for (let t = 0; t < triCount; t++) {
      const a = idx[t * 3] * 3;
      const b = idx[t * 3 + 1] * 3;
      const c = idx[t * 3 + 2] * 3;
      const ax = p[a], ay = p[a + 1], az = p[a + 2];
      const bx = p[b], by = p[b + 1], bz = p[b + 2];
      const cx = p[c], cy = p[c + 1], cz = p[c + 2];
      // Twice the signed XY area; zero means the triangle is vertical and
      // contributes no crossing to any vertical line.
      const det = (bx - ax) * (cy - ay) - (cx - ax) * (by - ay);
      if (det === 0) continue;
      const minX = Math.min(ax, bx, cx);
      const maxX = Math.max(ax, bx, cx);
      const minY = Math.min(ay, by, cy);
      const maxY = Math.max(ay, by, cy);
      const i0 = Math.max(0, Math.ceil((minX - x0) / h));
      const i1 = Math.min(nx - 1, Math.floor((maxX - x0) / h));
      const j0 = Math.max(0, Math.ceil((minY - y0) / h));
      const j1 = Math.min(ny - 1, Math.floor((maxY - y0) / h));
      if (i0 > i1 || j0 > j1) continue;
      const invDet = 1 / det;
      for (let j = j0; j <= j1; j++) {
        const py = y0 + j * h;
        for (let i = i0; i <= i1; i++) {
          const px = x0 + i * h;
          // Barycentric coordinates of (px, py) in the projected triangle.
          const w1 = ((px - ax) * (cy - ay) - (cx - ax) * (py - ay)) * invDet;
          const w2 = ((bx - ax) * (py - ay) - (px - ax) * (by - ay)) * invDet;
          const w0 = 1 - w1 - w2;
          if (w0 < 0 || w1 < 0 || w2 < 0) continue;
          const col = i + nx * j;
          if (pass === 0) {
            counts[col + 1]++;
          } else {
            (heights as Float32Array)[(cursor as Uint32Array)[col]++] = w0 * az + w1 * bz + w2 * cz;
          }
        }
      }
    }
    if (pass === 0) {
      for (let col = 0; col < nx * ny; col++) counts[col + 1] += counts[col];
      heights = new Float32Array(counts[nx * ny]);
      cursor = counts.slice(0, nx * ny);
    }
  }

  const z0 = origin.z;
  let oddColumns = 0;
  const hs = heights as Float32Array;
  for (let col = 0; col < nx * ny; col++) {
    const start = counts[col];
    const end = counts[col + 1];
    let n = end - start;
    if (n === 0) continue;
    const slice = hs.subarray(start, end);
    slice.sort();
    if (n % 2 === 1) {
      oddColumns++;
      n--;
    }
    for (let q = 0; q < n; q += 2) {
      // Voxel k is solid when its centre lies between the two crossings.
      const k0 = Math.max(0, Math.ceil((slice[q] - z0) / h - 0.5));
      const k1 = Math.min(nz - 1, Math.floor((slice[q + 1] - z0) / h - 0.5));
      for (let k = k0; k <= k1; k++) data[col + nx * ny * k] = 1;
    }
  }
  return oddColumns;
}

/**
 * Mark every voxel a triangle passes through, by sampling it densely.
 *
 * Centre sampling cannot see what is thinner than a voxel: a 0.5 mm slot cut
 * into a block vanishes, and so does a 1 mm sheet. Consumers that must not
 * miss the real surface — collision masks, the hollowing shell — add this
 * conservative layer on top of the parity fill. `target` may be the grid's
 * own data or a separate mask of the same size.
 */
export function markSurfaceVoxels(grid: VoxelGrid, mesh: MeshData, target: Uint8Array): void {
  const { nx, ny, nz, voxelMm: h, origin } = grid;
  const data = target;
  const p = mesh.positions;
  const idx = mesh.indices;
  const step = h * 0.5;
  const mark = (x: number, y: number, z: number): void => {
    const i = Math.min(nx - 1, Math.max(0, Math.floor((x - origin.x) / h)));
    const j = Math.min(ny - 1, Math.max(0, Math.floor((y - origin.y) / h)));
    const k = Math.min(nz - 1, Math.max(0, Math.floor((z - origin.z) / h)));
    data[i + nx * (j + ny * k)] = 1;
  };
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3;
    const ax = p[a], ay = p[a + 1], az = p[a + 2];
    const ux = p[b] - ax, uy = p[b + 1] - ay, uz = p[b + 2] - az;
    const vx = p[c] - ax, vy = p[c + 1] - ay, vz = p[c + 2] - az;
    const lu = Math.hypot(ux, uy, uz);
    const lv = Math.hypot(vx, vy, vz);
    const lw = Math.hypot(ux - vx, uy - vy, uz - vz);
    const n = Math.max(1, Math.ceil(Math.max(lu, lv, lw) / step));
    for (let s = 0; s <= n; s++) {
      for (let q = 0; q <= n - s; q++) {
        const fu = s / n;
        const fv = q / n;
        mark(ax + ux * fu + vx * fv, ay + uy * fu + vy * fv, az + uz * fu + vz * fv);
      }
    }
  }
}

