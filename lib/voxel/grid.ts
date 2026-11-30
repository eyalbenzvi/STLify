/**
 * Voxel grid: the shared spatial representation behind the MJF modules.
 *
 * One conversion from triangles to a regular grid serves hollowing, thick-
 * section and trapped-powder detection, the strength solver's mesh and the
 * nesting engine's collision test (docs/MJF-PLAN.md §3). Keeping it one type
 * means a fix to voxelization fixes every consumer.
 *
 * Layout: x fastest, then y, then z — `index = i + nx * (j + ny * k)`.
 * `origin` is the MIN CORNER of voxel (0,0,0), so the centre of voxel
 * (i,j,k) is `origin + (i + 0.5, j + 0.5, k + 0.5) * voxelMm`.
 */

export interface VoxelGrid {
  nx: number;
  ny: number;
  nz: number;
  /** Edge length of one cubic voxel, mm. */
  voxelMm: number;
  /** Min corner of voxel (0,0,0), mm. */
  origin: { x: number; y: number; z: number };
  /** 1 = solid material, 0 = empty. */
  data: Uint8Array;
}

export function createGrid(
  nx: number,
  ny: number,
  nz: number,
  voxelMm: number,
  origin: { x: number; y: number; z: number }
): VoxelGrid {
  return { nx, ny, nz, voxelMm, origin: { ...origin }, data: new Uint8Array(nx * ny * nz) };
}

export function gridIndex(grid: { nx: number; ny: number }, i: number, j: number, k: number): number {
  return i + grid.nx * (j + grid.ny * k);
}

export function gridVoxelCount(grid: VoxelGrid): number {
  return grid.nx * grid.ny * grid.nz;
}

/** Number of solid voxels. */
export function countSolid(grid: VoxelGrid): number {
  let n = 0;
  const d = grid.data;
  for (let i = 0; i < d.length; i++) n += d[i];
  return n;
}

/** Volume of the solid voxels, mm³. */
export function solidVolumeMm3(grid: VoxelGrid): number {
  return countSolid(grid) * grid.voxelMm ** 3;
}

/**
 * Pick a voxel size that keeps a box of the given extent under a voxel
 * budget, never finer than `minVoxelMm`. Every consumer needs this trade:
 * accuracy wants small voxels, the browser wants few of them.
 */
export function chooseVoxelSize(
  sizeMm: { x: number; y: number; z: number },
  maxVoxels: number,
  minVoxelMm: number
): number {
  const volume = Math.max(sizeMm.x, 1e-6) * Math.max(sizeMm.y, 1e-6) * Math.max(sizeMm.z, 1e-6);
  const fromBudget = Math.cbrt(volume / Math.max(1, maxVoxels));
  return Math.max(minVoxelMm, fromBudget);
}

/**
 * Trilinear sampler over a per-voxel scalar field (values live at voxel
 * centres). Outside the grid the field is clamped to `outside`. Used to turn
 * distance fields back into smooth surfaces via the kernel's level set.
 */
export function trilinearSampler(
  grid: Pick<VoxelGrid, "nx" | "ny" | "nz" | "voxelMm" | "origin">,
  field: Float32Array,
  outside: number
): (x: number, y: number, z: number) => number {
  const { nx, ny, nz, voxelMm, origin } = grid;
  const inv = 1 / voxelMm;
  const at = (i: number, j: number, k: number): number => {
    if (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz) return outside;
    return field[i + nx * (j + ny * k)];
  };
  return (x, y, z) => {
    const fx = (x - origin.x) * inv - 0.5;
    const fy = (y - origin.y) * inv - 0.5;
    const fz = (z - origin.z) * inv - 0.5;
    const i = Math.floor(fx);
    const j = Math.floor(fy);
    const k = Math.floor(fz);
    const tx = fx - i;
    const ty = fy - j;
    const tz = fz - k;
    const c00 = at(i, j, k) * (1 - tx) + at(i + 1, j, k) * tx;
    const c10 = at(i, j + 1, k) * (1 - tx) + at(i + 1, j + 1, k) * tx;
    const c01 = at(i, j, k + 1) * (1 - tx) + at(i + 1, j, k + 1) * tx;
    const c11 = at(i, j + 1, k + 1) * (1 - tx) + at(i + 1, j + 1, k + 1) * tx;
    return (c00 * (1 - ty) + c10 * ty) * (1 - tz) + (c01 * (1 - ty) + c11 * ty) * tz;
  };
}
