/**
 * Empty-space connectivity: which voids can powder leave through?
 *
 * In powder-bed fusion every void is full of unfused powder when the build
 * ends. A void sealed inside the part keeps its powder forever — the part
 * weighs more than the model says and rattles. A void that reaches the
 * outside only through a passage narrower than the powder can flow through
 * is, in practice, just as sealed.
 *
 * Both questions are one flood fill from the grid boundary through the empty
 * voxels; the second restricts the flood to voxels at least a passage radius
 * away from any wall, then grows the reached set back by that radius.
 */

import { distanceToSources } from "./distance";
import type { VoxelGrid } from "./grid";

export interface Cavity {
  voxelCount: number;
  volumeMm3: number;
  /** Centroid in mm. */
  centroid: { x: number; y: number; z: number };
  /** Lowest voxel of the cavity (smallest z), as a world-space point, mm. */
  lowestPoint: { x: number; y: number; z: number };
  /** Voxel bounds, inclusive. */
  min: { i: number; j: number; k: number };
  max: { i: number; j: number; k: number };
}

export interface CavityReport {
  /** 1 where an empty voxel cannot be reached from outside. */
  trappedMask: Uint8Array;
  trappedVolumeMm3: number;
  cavities: Cavity[];
}

/** 6-connected flood through `passable` voxels starting from the grid faces. */
function floodFromBoundary(nx: number, ny: number, nz: number, passable: Uint8Array): Uint8Array {
  const reached = new Uint8Array(nx * ny * nz);
  const stack = new Int32Array(nx * ny * nz);
  let top = 0;
  const slab = nx * ny;
  const push = (idx: number): void => {
    if (passable[idx] && !reached[idx]) {
      reached[idx] = 1;
      stack[top++] = idx;
    }
  };
  for (let k = 0; k < nz; k++) {
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        if (i === 0 || j === 0 || k === 0 || i === nx - 1 || j === ny - 1 || k === nz - 1) {
          push(i + nx * (j + ny * k));
        }
      }
    }
  }
  while (top > 0) {
    const idx = stack[--top];
    const i = idx % nx;
    const j = Math.floor(idx / nx) % ny;
    const k = Math.floor(idx / slab);
    if (i > 0) push(idx - 1);
    if (i < nx - 1) push(idx + 1);
    if (j > 0) push(idx - nx);
    if (j < ny - 1) push(idx + nx);
    if (k > 0) push(idx - slab);
    if (k < nz - 1) push(idx + slab);
  }
  return reached;
}

/**
 * Find voids powder cannot leave.
 *
 * @param minPassageMm narrowest passage powder is assumed to flow through.
 *   0 treats any opening, however small, as an exit. The grid must be padded
 *   by at least one empty voxel on every side.
 */
export function findTrappedCavities(grid: VoxelGrid, minPassageMm = 0): CavityReport {
  const { nx, ny, nz, voxelMm, origin, data } = grid;
  const total = data.length;
  const empty = new Uint8Array(total);
  for (let i = 0; i < total; i++) empty[i] = data[i] ? 0 : 1;

  let reachable: Uint8Array;
  const radiusVox = minPassageMm / 2 / voxelMm;
  if (radiusVox <= 0.5) {
    reachable = floodFromBoundary(nx, ny, nz, empty);
  } else {
    // Centres of a ball of the passage radius: empty voxels far enough from
    // every wall. The half voxel accounts for the wall sitting between
    // centres.
    const wallDistance = distanceToSources(nx, ny, nz, data);
    const roomy = new Uint8Array(total);
    for (let i = 0; i < total; i++) {
      roomy[i] = empty[i] && wallDistance[i] - 0.5 >= radiusVox ? 1 : 0;
    }
    // Boundary voxels are always entry points, even next to a wall.
    for (let k = 0; k < nz; k++) {
      for (let j = 0; j < ny; j++) {
        for (let i = 0; i < nx; i++) {
          if (i === 0 || j === 0 || k === 0 || i === nx - 1 || j === ny - 1 || k === nz - 1) {
            const idx = i + nx * (j + ny * k);
            if (empty[idx]) roomy[idx] = 1;
          }
        }
      }
    }
    const ballCentres = floodFromBoundary(nx, ny, nz, roomy);
    const toCentre = distanceToSources(nx, ny, nz, ballCentres);
    reachable = new Uint8Array(total);
    for (let i = 0; i < total; i++) {
      reachable[i] = empty[i] && toCentre[i] <= radiusVox + 1 ? 1 : 0;
    }
  }

  const trappedMask = new Uint8Array(total);
  let trappedCount = 0;
  for (let i = 0; i < total; i++) {
    if (empty[i] && !reachable[i]) {
      trappedMask[i] = 1;
      trappedCount++;
    }
  }

  // Label the trapped voxels into separate cavities.
  const cavities: Cavity[] = [];
  if (trappedCount > 0) {
    const seen = new Uint8Array(total);
    const stack = new Int32Array(trappedCount);
    const slab = nx * ny;
    for (let seed = 0; seed < total; seed++) {
      if (!trappedMask[seed] || seen[seed]) continue;
      let top = 0;
      stack[top++] = seed;
      seen[seed] = 1;
      let count = 0;
      let sx = 0, sy = 0, sz = 0;
      const min = { i: nx, j: ny, k: nz };
      const max = { i: -1, j: -1, k: -1 };
      let lowest = { i: 0, j: 0, k: nz };
      while (top > 0) {
        const idx = stack[--top];
        const i = idx % nx;
        const j = Math.floor(idx / nx) % ny;
        const k = Math.floor(idx / slab);
        count++;
        sx += i; sy += j; sz += k;
        if (i < min.i) min.i = i;
        if (j < min.j) min.j = j;
        if (k < min.k) min.k = k;
        if (i > max.i) max.i = i;
        if (j > max.j) max.j = j;
        if (k > max.k) max.k = k;
        if (k < lowest.k) lowest = { i, j, k };
        const visit = (n: number): void => {
          if (trappedMask[n] && !seen[n]) {
            seen[n] = 1;
            stack[top++] = n;
          }
        };
        if (i > 0) visit(idx - 1);
        if (i < nx - 1) visit(idx + 1);
        if (j > 0) visit(idx - nx);
        if (j < ny - 1) visit(idx + nx);
        if (k > 0) visit(idx - slab);
        if (k < nz - 1) visit(idx + slab);
      }
      const world = (i: number, j: number, k: number) => ({
        x: origin.x + (i + 0.5) * voxelMm,
        y: origin.y + (j + 0.5) * voxelMm,
        z: origin.z + (k + 0.5) * voxelMm,
      });
      cavities.push({
        voxelCount: count,
        volumeMm3: count * voxelMm ** 3,
        centroid: world(sx / count, sy / count, sz / count),
        lowestPoint: world(lowest.i, lowest.j, lowest.k),
        min,
        max,
      });
    }
    cavities.sort((a, b) => b.voxelCount - a.voxelCount);
  }

  return { trappedMask, trappedVolumeMm3: trappedCount * voxelMm ** 3, cavities };
}
