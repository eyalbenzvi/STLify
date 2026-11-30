/**
 * Linear-elastic finite elements on a voxel grid.
 *
 * Every solid voxel is one 8-node hexahedral element. That choice is what
 * makes a solver affordable in a browser tab:
 *
 *  - No meshing step. The voxel grid the rest of the MJF pipeline already
 *    builds IS the finite-element mesh, so a broken or self-intersecting STL
 *    that no tetrahedral mesher would accept can still be analysed.
 *  - All elements are the same cube, so ONE 24×24 stiffness matrix serves the
 *    whole model. Nothing global is assembled: the conjugate-gradient solver
 *    only ever needs "K times a vector", computed element by element. Memory
 *    stays proportional to the node count, not to its square.
 *
 * Two numerical details matter for the materials this serves:
 *
 *  - The volumetric part of the stiffness is integrated at one point and the
 *    deviatoric part at 2×2×2 (selective reduced integration). TPU is nearly
 *    incompressible (ν≈0.45); fully integrated hexes "lock" there and report
 *    a part several times stiffer than it is.
 *  - Plain Jacobi-preconditioned CG needs a number of iterations that grows
 *    with the part's length in elements — information crosses one element
 *    per iteration, and nothing converges until the load has "reached" the
 *    fixture. The solver therefore preconditions CG with a geometric
 *    MULTIGRID V-cycle: the same problem on grids 2×, 4×… coarser carries the
 *    smooth, whole-part modes, and a few damped-Jacobi sweeps per level clean
 *    up the rest. (A simpler coarse-to-fine starting guess was tried first
 *    and measured SLOWER than no guess at all: the interpolated guess is
 *    right to ~85% in displacement but its residual is 80× the load, all of
 *    it short-wavelength, which CG then spends hundreds of iterations on.)
 *
 * Units: mm, N, MPa (N/mm²), tonne/mm³ for density — a consistent set, so
 * no conversion factors appear below except where g/cm³ enters.
 *
 * What this is NOT: no contact, no plasticity, no large deformation, no
 * buckling. docs/MJF-PLAN.md §4.5 lists what is out of scope; the caller
 * (analyze.ts) turns the cases the linear model cannot be trusted on into
 * explicit Hebrew warnings.
 */

import type { VoxelGrid } from "@/lib/voxel/grid";

/** Raised when `shouldCancel()` returns true; callers treat it as "no result". */
export class FeaCancelledError extends Error {
  constructor() {
    super("fea cancelled");
    this.name = "FeaCancelledError";
  }
}

/** Raised for an ill-posed problem. `message` is Hebrew and user-facing. */
export class FeaSetupError extends Error {
  constructor(messageHe: string) {
    super(messageHe);
    this.name = "FeaSetupError";
  }
}

export interface FeaVec3 {
  x: number;
  y: number;
  z: number;
}

export interface FeaProblem {
  /** Solid voxels are the elements. */
  grid: VoxelGrid;
  youngMpa: number;
  poisson: number;
  /** Needed only when `bodyAccelerationMmS2` is set. */
  densityGCm3?: number;
  /**
   * Per-voxel multiplier on the stiffness (default 1). A homogenised lattice
   * region is modelled as solid material with a reduced modulus.
   */
  stiffnessScale?: Float32Array;
  /** Per-voxel multiplier on the mass (default 1), for body forces. */
  massScale?: Float32Array;
  /**
   * 1 where a lattice node is fully fixed (all three DOF). Indexed over the
   * node lattice, see `nodeLatticeDims` / `nodeLatticeIndex`.
   */
  fixedNodes: Uint8Array;
  /** Nodal forces in N, 3 per lattice node. */
  nodalForces?: Float64Array;
  /** Uniform acceleration field in mm/s²; body force = density × this. */
  bodyAccelerationMmS2?: FeaVec3;
}

export interface FeaOptions {
  /** Outer CG iteration cap. Default 2000. */
  maxIterations?: number;
  /** Relative residual ‖r‖/‖b‖ to stop at. Default 1e-6. */
  tolerance?: number;
  /** Called with 0..1. */
  onProgress?: (fraction: number) => void;
  /** Polled every few iterations; true aborts with `FeaCancelledError`. */
  shouldCancel?: () => boolean;
  /**
   * Preconditioner. "auto" (default) uses multigrid from
   * `MULTIGRID_MIN_ELEMENTS` elements up and plain Jacobi below, where the
   * V-cycle's overhead costs more than the iterations it saves.
   */
  preconditioner?: "auto" | "multigrid" | "jacobi";
}

export interface FeaResult {
  /** Displacement in mm, 3 per lattice node (0 on inactive nodes). */
  displacements: Float64Array;
  /** Von Mises stress in MPa at each voxel's centre (0 where not solved). */
  vonMises: Float32Array;
  /** Equivalent strain at each voxel's centre: uniaxial-equivalent, σvm/E of the unscaled material. */
  equivalentStrain: Float32Array;
  maxVonMisesMpa: number;
  maxVonMisesVoxel: number;
  maxEquivalentStrain: number;
  maxEquivalentStrainVoxel: number;
  maxDisplacementMm: number;
  maxDisplacementNode: number;
  /** ½·uᵀ·f in N·mm. */
  strainEnergyNmm: number;
  /** Outer CG iterations. */
  iterations: number;
  converged: boolean;
  /** Final relative residual ‖r‖/‖b‖. */
  residual: number;
  /** Solid voxels that took part in the solve. */
  elementCount: number;
  /**
   * Solid voxels left out because their connected body had no fixture and
   * carried only body load (a loose shell in a multi-body file).
   */
  excludedVoxelCount: number;
  /** 1 where the voxel took part in the solve. */
  solvedMask: Uint8Array;
}

export function nodeLatticeDims(grid: Pick<VoxelGrid, "nx" | "ny" | "nz">): {
  nx: number;
  ny: number;
  nz: number;
  count: number;
} {
  const nx = grid.nx + 1;
  const ny = grid.ny + 1;
  const nz = grid.nz + 1;
  return { nx, ny, nz, count: nx * ny * nz };
}

/** Lattice index of the node at voxel-corner (i, j, k). */
export function nodeLatticeIndex(
  grid: Pick<VoxelGrid, "nx" | "ny">,
  i: number,
  j: number,
  k: number
): number {
  return i + (grid.nx + 1) * (j + (grid.ny + 1) * k);
}

/** 1 g/cm³ in tonne/mm³ — the density unit consistent with mm, N, s. */
export const G_CM3_TO_TONNE_MM3 = 1e-9;

// Local node order of the hex: counter-clockwise on the bottom face, then top.
const SX = [0, 1, 1, 0, 0, 1, 1, 0];
const SY = [0, 0, 1, 1, 0, 0, 1, 1];
const SZ = [0, 0, 0, 0, 1, 1, 1, 1];

/** Strain-displacement matrix (6×24, row-major) at natural point (ξ,η,ζ). */
function strainDisplacement(xi: number, eta: number, zeta: number, h: number): Float64Array {
  const B = new Float64Array(6 * 24);
  const s = 2 / h; // d(natural)/d(physical) for a cube of edge h
  for (let a = 0; a < 8; a++) {
    const sx = SX[a] * 2 - 1;
    const sy = SY[a] * 2 - 1;
    const sz = SZ[a] * 2 - 1;
    const dx = 0.125 * sx * (1 + sy * eta) * (1 + sz * zeta) * s;
    const dy = 0.125 * sy * (1 + sx * xi) * (1 + sz * zeta) * s;
    const dz = 0.125 * sz * (1 + sx * xi) * (1 + sy * eta) * s;
    const c = a * 3;
    B[0 * 24 + c] = dx;
    B[1 * 24 + c + 1] = dy;
    B[2 * 24 + c + 2] = dz;
    B[3 * 24 + c] = dy; // γxy
    B[3 * 24 + c + 1] = dx;
    B[4 * 24 + c + 1] = dz; // γyz
    B[4 * 24 + c + 2] = dy;
    B[5 * 24 + c] = dz; // γzx
    B[5 * 24 + c + 2] = dx;
  }
  return B;
}

/** Isotropic elasticity split into deviatoric and volumetric 6×6 parts. */
function elasticity(young: number, poisson: number): { dev: Float64Array; vol: Float64Array } {
  const mu = young / (2 * (1 + poisson));
  const bulk = young / (3 * (1 - 2 * poisson));
  const dev = new Float64Array(36);
  const vol = new Float64Array(36);
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      vol[i * 6 + j] = bulk;
      dev[i * 6 + j] = (i === j ? 2 * mu : 0) - (2 * mu) / 3;
    }
    dev[(i + 3) * 6 + (i + 3)] = mu;
  }
  return { dev, vol };
}

function addBtDB(K: Float64Array, B: Float64Array, D: Float64Array, weight: number): void {
  const DB = new Float64Array(6 * 24);
  for (let r = 0; r < 6; r++) {
    for (let c = 0; c < 24; c++) {
      let sum = 0;
      for (let m = 0; m < 6; m++) sum += D[r * 6 + m] * B[m * 24 + c];
      DB[r * 24 + c] = sum;
    }
  }
  for (let r = 0; r < 24; r++) {
    for (let c = 0; c < 24; c++) {
      let sum = 0;
      for (let m = 0; m < 6; m++) sum += B[m * 24 + r] * DB[m * 24 + c];
      K[r * 24 + c] += sum * weight;
    }
  }
}

/** 24×24 stiffness of one cube element (row-major), selective reduced integration. */
export function elementStiffness(h: number, young: number, poisson: number): Float64Array {
  const { dev, vol } = elasticity(young, poisson);
  const K = new Float64Array(24 * 24);
  const g = 1 / Math.sqrt(3);
  const detJ = (h / 2) ** 3;
  for (const xi of [-g, g]) {
    for (const eta of [-g, g]) {
      for (const zeta of [-g, g]) {
        addBtDB(K, strainDisplacement(xi, eta, zeta, h), dev, detJ);
      }
    }
  }
  addBtDB(K, strainDisplacement(0, 0, 0, h), vol, detJ * 8);
  return K;
}

/** Label solid voxels into face-connected bodies. Returns labels (−1 = empty) and the count. */
function labelBodies(grid: VoxelGrid): { labels: Int32Array; count: number } {
  const { nx, ny, nz, data } = grid;
  const total = nx * ny * nz;
  const labels = new Int32Array(total).fill(-1);
  const stack = new Int32Array(total);
  const slab = nx * ny;
  let count = 0;
  for (let seed = 0; seed < total; seed++) {
    if (!data[seed] || labels[seed] !== -1) continue;
    let top = 0;
    stack[top++] = seed;
    labels[seed] = count;
    while (top > 0) {
      const idx = stack[--top];
      const i = idx % nx;
      const j = Math.floor(idx / nx) % ny;
      const k = Math.floor(idx / slab);
      // Face neighbours only: bodies touching along an edge or a corner are
      // joined by a hinge, which leaves a free rotation and a singular system.
      if (i > 0 && data[idx - 1] && labels[idx - 1] === -1) { labels[idx - 1] = count; stack[top++] = idx - 1; }
      if (i < nx - 1 && data[idx + 1] && labels[idx + 1] === -1) { labels[idx + 1] = count; stack[top++] = idx + 1; }
      if (j > 0 && data[idx - nx] && labels[idx - nx] === -1) { labels[idx - nx] = count; stack[top++] = idx - nx; }
      if (j < ny - 1 && data[idx + nx] && labels[idx + nx] === -1) { labels[idx + nx] = count; stack[top++] = idx + nx; }
      if (k > 0 && data[idx - slab] && labels[idx - slab] === -1) { labels[idx - slab] = count; stack[top++] = idx - slab; }
      if (k < nz - 1 && data[idx + slab] && labels[idx + slab] === -1) { labels[idx + slab] = count; stack[top++] = idx + slab; }
    }
    count++;
  }
  return { labels, count };
}

/** One level of the multigrid hierarchy: a compact, solver-ready system. */
interface Level {
  nx: number;
  ny: number;
  nz: number;
  h: number;
  /** Voxel index of each element. */
  elementVoxel: Int32Array;
  /** 8 compact node ids per element. */
  conn: Int32Array;
  /** Per-element stiffness multiplier. */
  scale: Float64Array;
  /** Lattice node → compact id, or −1. */
  nodeMap: Int32Array;
  nodeCount: number;
  /** 1 per compact node that is fixed. */
  fixed: Uint8Array;
  /** Right-hand side, 3 per compact node. */
  rhs: Float64Array;
  /** Element matrix for this level's voxel size. */
  Ke: Float64Array;
  /** Assembled diagonal (Jacobi), 0 on fixed DOF. */
  diag: Float64Array;
}

function buildLevel(
  nx: number,
  ny: number,
  nz: number,
  h: number,
  include: Uint8Array,
  scaleByVoxel: Float32Array | Float64Array | null,
  fixedLattice: Uint8Array,
  forceLattice: Float64Array,
  keUnit: Float64Array
): Level {
  const NX = nx + 1;
  const NY = ny + 1;
  const total = nx * ny * nz;
  let elementCount = 0;
  for (let v = 0; v < total; v++) if (include[v]) elementCount++;
  const elementVoxel = new Int32Array(elementCount);
  const conn = new Int32Array(elementCount * 8);
  const scale = new Float64Array(elementCount);
  const nodeMap = new Int32Array(NX * NY * (nz + 1)).fill(-1);
  let nodeCount = 0;
  let e = 0;
  for (let k = 0; k < nz; k++) {
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const v = i + nx * (j + ny * k);
        if (!include[v]) continue;
        elementVoxel[e] = v;
        scale[e] = scaleByVoxel ? scaleByVoxel[v] : 1;
        for (let a = 0; a < 8; a++) {
          const n = i + SX[a] + NX * (j + SY[a] + NY * (k + SZ[a]));
          let id = nodeMap[n];
          if (id === -1) {
            id = nodeCount++;
            nodeMap[n] = id;
          }
          conn[e * 8 + a] = id;
        }
        e++;
      }
    }
  }
  const fixed = new Uint8Array(nodeCount);
  const rhs = new Float64Array(nodeCount * 3);
  for (let n = 0; n < nodeMap.length; n++) {
    const id = nodeMap[n];
    if (id === -1) continue;
    if (fixedLattice[n]) {
      fixed[id] = 1;
    } else {
      rhs[id * 3] = forceLattice[n * 3];
      rhs[id * 3 + 1] = forceLattice[n * 3 + 1];
      rhs[id * 3 + 2] = forceLattice[n * 3 + 2];
    }
  }
  // The element matrix is linear in h, so the unit matrix serves every level.
  const Ke = new Float64Array(576);
  for (let i = 0; i < 576; i++) Ke[i] = keUnit[i] * h;
  const diag = new Float64Array(nodeCount * 3);
  for (let el = 0; el < elementCount; el++) {
    for (let a = 0; a < 8; a++) {
      const id = conn[el * 8 + a] * 3;
      for (let d = 0; d < 3; d++) {
        const q = a * 3 + d;
        diag[id + d] += Ke[q * 24 + q] * scale[el];
      }
    }
  }
  for (let n = 0; n < nodeCount; n++) {
    if (fixed[n]) {
      diag[n * 3] = 0;
      diag[n * 3 + 1] = 0;
      diag[n * 3 + 2] = 0;
    }
  }
  return { nx, ny, nz, h, elementVoxel, conn, scale, nodeMap, nodeCount, fixed, rhs, Ke, diag };
}

/**
 * Coarsen by 2: a coarse voxel exists when any of its 8 children does, with a
 * stiffness equal to the mean of the children (absent children count as 0).
 * A coarse node is fixed when the fine node at the same place is fixed or any
 * fine node it absorbs is; forces are summed onto the nearest coarse node.
 * The coarse problem only has to be a good GUESS, not a faithful model.
 */
function coarsen(
  fine: { nx: number; ny: number; nz: number; h: number },
  include: Uint8Array,
  scaleByVoxel: Float32Array | Float64Array | null,
  fixedLattice: Uint8Array,
  forceLattice: Float64Array
): {
  nx: number;
  ny: number;
  nz: number;
  h: number;
  include: Uint8Array;
  scale: Float64Array;
  fixed: Uint8Array;
  force: Float64Array;
} {
  const nx = Math.ceil(fine.nx / 2);
  const ny = Math.ceil(fine.ny / 2);
  const nz = Math.ceil(fine.nz / 2);
  const include2 = new Uint8Array(nx * ny * nz);
  const scale2 = new Float64Array(nx * ny * nz);
  for (let k = 0; k < fine.nz; k++) {
    for (let j = 0; j < fine.ny; j++) {
      for (let i = 0; i < fine.nx; i++) {
        const v = i + fine.nx * (j + fine.ny * k);
        if (!include[v]) continue;
        const c = (i >> 1) + nx * ((j >> 1) + ny * (k >> 1));
        include2[c] = 1;
        scale2[c] += (scaleByVoxel ? scaleByVoxel[v] : 1) / 8;
      }
    }
  }
  // A sliver of material in a coarse cell must not become a zero-stiffness
  // element (singular) — floor it.
  for (let c = 0; c < scale2.length; c++) if (include2[c] && scale2[c] < 1e-3) scale2[c] = 1e-3;

  const FNX = fine.nx + 1;
  const FNY = fine.ny + 1;
  const FNZ = fine.nz + 1;
  const CNX = nx + 1;
  const CNY = ny + 1;
  const fixed2 = new Uint8Array(CNX * CNY * (nz + 1));
  const force2 = new Float64Array(fixed2.length * 3);
  for (let k = 0; k < FNZ; k++) {
    for (let j = 0; j < FNY; j++) {
      for (let i = 0; i < FNX; i++) {
        const n = i + FNX * (j + FNY * k);
        const fx = forceLattice[n * 3];
        const fy = forceLattice[n * 3 + 1];
        const fz = forceLattice[n * 3 + 2];
        const isFixed = fixedLattice[n];
        if (!isFixed && fx === 0 && fy === 0 && fz === 0) continue;
        const c =
          Math.min(nx, (i + 1) >> 1) + CNX * (Math.min(ny, (j + 1) >> 1) + CNY * Math.min(nz, (k + 1) >> 1));
        if (isFixed) fixed2[c] = 1;
        force2[c * 3] += fx;
        force2[c * 3 + 1] += fy;
        force2[c * 3 + 2] += fz;
      }
    }
  }
  return { nx, ny, nz, h: fine.h * 2, include: include2, scale: scale2, fixed: fixed2, force: force2 };
}

/** y = K·x on a level (fixed DOF rows/columns removed). */
function applyStiffness(level: Level, x: Float64Array, y: Float64Array): void {
  y.fill(0);
  const { conn, scale, fixed, Ke } = level;
  const elementCount = scale.length;
  const ue = new Float64Array(24);
  for (let e = 0; e < elementCount; e++) {
    const base = e * 8;
    for (let a = 0; a < 8; a++) {
      const n = conn[base + a] * 3;
      ue[a * 3] = x[n];
      ue[a * 3 + 1] = x[n + 1];
      ue[a * 3 + 2] = x[n + 2];
    }
    const s = scale[e];
    for (let a = 0; a < 8; a++) {
      const n = conn[base + a] * 3;
      for (let d = 0; d < 3; d++) {
        const row = (a * 3 + d) * 24;
        let sum = 0;
        for (let c = 0; c < 24; c++) sum += Ke[row + c] * ue[c];
        y[n + d] += sum * s;
      }
    }
  }
  for (let n = 0; n < fixed.length; n++) {
    if (fixed[n]) {
      y[n * 3] = 0;
      y[n * 3 + 1] = 0;
      y[n * 3 + 2] = 0;
    }
  }
}

/**
 * Trilinear transfer between a level and the next coarser one.
 *
 * Each free fine node averages its (up to 8, possibly coincident) coarse
 * parents. Parents outside the coarse body are skipped and the rest
 * renormalised; fixed parents count toward the weight but contribute zero,
 * which is exactly what interpolation next to a fixture should do.
 * Restriction is the transpose, which keeps the V-cycle symmetric.
 */
interface Transfer {
  /** 8 coarse compact ids per fine compact node (−1 = unused). */
  parents: Int32Array;
  /** Weight of each listed parent, per fine node (0 for fixed fine nodes). */
  weight: Float64Array;
}

function buildTransfer(fine: Level, coarse: Level): Transfer {
  const FNX = fine.nx + 1;
  const FNY = fine.ny + 1;
  const FNZ = fine.nz + 1;
  const CNX = coarse.nx + 1;
  const CNY = coarse.ny + 1;
  const parents = new Int32Array(fine.nodeCount * 8).fill(-1);
  const weight = new Float64Array(fine.nodeCount);
  for (let k = 0; k < FNZ; k++) {
    const k0 = k >> 1;
    const k1 = Math.min(coarse.nz, (k + 1) >> 1);
    for (let j = 0; j < FNY; j++) {
      const j0 = j >> 1;
      const j1 = Math.min(coarse.ny, (j + 1) >> 1);
      for (let i = 0; i < FNX; i++) {
        const id = fine.nodeMap[i + FNX * (j + FNY * k)];
        if (id === -1 || fine.fixed[id]) continue;
        const i0 = i >> 1;
        const i1 = Math.min(coarse.nx, (i + 1) >> 1);
        let active = 0;
        for (let c = 0; c < 8; c++) {
          const ci = c & 1 ? i1 : i0;
          const cj = c & 2 ? j1 : j0;
          const ck = c & 4 ? k1 : k0;
          const cid = coarse.nodeMap[ci + CNX * (cj + CNY * ck)];
          if (cid === -1) continue;
          active++;
          if (!coarse.fixed[cid]) parents[id * 8 + c] = cid;
        }
        if (active > 0) weight[id] = 1 / active;
      }
    }
  }
  return { parents, weight };
}

/** fine += P·coarse */
function prolongAdd(t: Transfer, coarse: Float64Array, fine: Float64Array): void {
  const { parents, weight } = t;
  for (let id = 0; id < weight.length; id++) {
    const w = weight[id];
    if (w === 0) continue;
    let sx = 0, sy = 0, sz = 0;
    for (let c = 0; c < 8; c++) {
      const cid = parents[id * 8 + c];
      if (cid === -1) continue;
      sx += coarse[cid * 3];
      sy += coarse[cid * 3 + 1];
      sz += coarse[cid * 3 + 2];
    }
    fine[id * 3] += sx * w;
    fine[id * 3 + 1] += sy * w;
    fine[id * 3 + 2] += sz * w;
  }
}

/** coarse = Pᵀ·fine */
function restrict(t: Transfer, fine: Float64Array, coarse: Float64Array): void {
  coarse.fill(0);
  const { parents, weight } = t;
  for (let id = 0; id < weight.length; id++) {
    const w = weight[id];
    if (w === 0) continue;
    const fx = fine[id * 3] * w;
    const fy = fine[id * 3 + 1] * w;
    const fz = fine[id * 3 + 2] * w;
    for (let c = 0; c < 8; c++) {
      const cid = parents[id * 8 + c];
      if (cid === -1) continue;
      coarse[cid * 3] += fx;
      coarse[cid * 3 + 1] += fy;
      coarse[cid * 3 + 2] += fz;
    }
  }
}

/** Below this many elements plain Jacobi-CG is measured to be faster. */
export const MULTIGRID_MIN_ELEMENTS = 3_000;

/** Damped-Jacobi sweeps per side of the V-cycle. */
const SMOOTH_SWEEPS = 2;

/**
 * Damping for the Jacobi smoother on one level: ω = 4 / (3·λmax(D⁻¹K)).
 *
 * A fixed ω is not safe here. The largest eigenvalue of D⁻¹K depends on the
 * Poisson ratio (it climbs toward incompressibility) and on the stiffness
 * contrast between neighbouring elements, and a smoother with ω·λmax > 2
 * AMPLIFIES error — the V-cycle stops being positive definite and CG breaks
 * down. So λmax is estimated per level with a short power iteration from a
 * fixed pseudo-random start (deterministic), padded by 10%.
 */
function smootherOmega(level: Level, scratchA: Float64Array, scratchB: Float64Array): number {
  const { diag } = level;
  const n = diag.length;
  let seed = 12345;
  for (let i = 0; i < n; i++) {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    scratchA[i] = diag[i] > 0 ? seed / 0x7fffffff - 0.5 : 0;
  }
  let lambda = 1;
  for (let iter = 0; iter < 15; iter++) {
    let norm = 0;
    for (let i = 0; i < n; i++) norm += scratchA[i] * scratchA[i];
    norm = Math.sqrt(norm);
    if (!(norm > 0)) return 1;
    for (let i = 0; i < n; i++) scratchA[i] /= norm;
    applyStiffness(level, scratchA, scratchB);
    let next = 0;
    for (let i = 0; i < n; i++) {
      const v = diag[i] > 0 ? scratchB[i] / diag[i] : 0;
      scratchA[i] = v;
      next += v * v;
    }
    lambda = Math.sqrt(next);
  }
  return 4 / (3 * lambda * 1.1);
}

interface Hierarchy {
  levels: Level[];
  transfers: Transfer[];
  /** Jacobi damping per level. */
  omega: number[];
  /** Per-level scratch: correction, residual, K·x. */
  z: Float64Array[];
  r: Float64Array[];
  w: Float64Array[];
}

/** z = D⁻¹·r (plain Jacobi). */
function jacobi(level: Level, r: Float64Array, z: Float64Array): void {
  const { diag } = level;
  for (let i = 0; i < z.length; i++) z[i] = diag[i] > 0 ? r[i] / diag[i] : 0;
}

/** One multigrid V-cycle: approximately solve K·z = r on level `l`. */
function vCycle(h: Hierarchy, l: number, r: Float64Array, z: Float64Array): void {
  const level = h.levels[l];
  const { diag } = level;
  const n = z.length;
  if (l === h.levels.length - 1) {
    // Coarsest level: a short inner CG. It makes the preconditioner slightly
    // non-linear, which is why the outer iteration is FLEXIBLE CG.
    z.fill(0);
    pcg(level, r, z, 200, 1e-3, null, undefined, undefined);
    return;
  }
  const w = h.w[l];
  const SMOOTH_OMEGA = h.omega[l];
  // Pre-smoothing from a zero guess: the first sweep needs no matvec.
  for (let i = 0; i < n; i++) z[i] = diag[i] > 0 ? (SMOOTH_OMEGA * r[i]) / diag[i] : 0;
  for (let s = 1; s < SMOOTH_SWEEPS; s++) {
    applyStiffness(level, z, w);
    for (let i = 0; i < n; i++) if (diag[i] > 0) z[i] += (SMOOTH_OMEGA * (r[i] - w[i])) / diag[i];
  }
  // Coarse-grid correction.
  applyStiffness(level, z, w);
  for (let i = 0; i < n; i++) w[i] = r[i] - w[i];
  const rc = h.r[l + 1];
  const zc = h.z[l + 1];
  restrict(h.transfers[l], w, rc);
  vCycle(h, l + 1, rc, zc);
  prolongAdd(h.transfers[l], zc, z);
  // Post-smoothing (same count as pre-smoothing keeps the cycle symmetric).
  for (let s = 0; s < SMOOTH_SWEEPS; s++) {
    applyStiffness(level, z, w);
    for (let i = 0; i < n; i++) if (diag[i] > 0) z[i] += (SMOOTH_OMEGA * (r[i] - w[i])) / diag[i];
  }
}

interface CgOutcome {
  iterations: number;
  converged: boolean;
  residual: number;
}

/**
 * Flexible preconditioned CG for K·x = b on one level. With `hierarchy` the
 * preconditioner is a V-cycle starting at that level's index 0; without, it
 * is plain Jacobi. `x` holds the starting guess and receives the solution.
 */
function pcg(
  level: Level,
  b: Float64Array,
  x: Float64Array,
  maxIterations: number,
  tolerance: number,
  hierarchy: Hierarchy | null,
  shouldCancel: (() => boolean) | undefined,
  onIteration: ((iteration: number, residual: number) => void) | undefined
): CgOutcome {
  const n = level.nodeCount * 3;
  let bNorm = 0;
  for (let i = 0; i < n; i++) bNorm += b[i] * b[i];
  bNorm = Math.sqrt(bNorm);
  if (bNorm === 0) {
    x.fill(0);
    return { iterations: 0, converged: true, residual: 0 };
  }
  const precondition = (res: Float64Array, out: Float64Array): void => {
    if (hierarchy) vCycle(hierarchy, 0, res, out);
    else jacobi(level, res, out);
  };

  const r = new Float64Array(n);
  const rPrev = new Float64Array(n);
  const z = new Float64Array(n);
  const p = new Float64Array(n);
  const Ap = new Float64Array(n);
  applyStiffness(level, x, Ap);
  let rNorm = 0;
  for (let i = 0; i < n; i++) {
    r[i] = level.diag[i] > 0 ? b[i] - Ap[i] : 0;
    rNorm += r[i] * r[i];
  }
  precondition(r, z);
  let rz = 0;
  for (let i = 0; i < n; i++) {
    p[i] = z[i];
    rz += r[i] * z[i];
  }
  let residual = Math.sqrt(rNorm) / bNorm;
  let iteration = 0;
  while (residual > tolerance && iteration < maxIterations) {
    if (shouldCancel && shouldCancel()) throw new FeaCancelledError();
    applyStiffness(level, p, Ap);
    let pAp = 0;
    for (let i = 0; i < n; i++) pAp += p[i] * Ap[i];
    if (!(pAp > 0) || !(rz > 0)) break; // singular or numerically exhausted
    const alpha = rz / pAp;
    rNorm = 0;
    for (let i = 0; i < n; i++) {
      x[i] += alpha * p[i];
      rPrev[i] = r[i];
      const ri = r[i] - alpha * Ap[i];
      r[i] = ri;
      rNorm += ri * ri;
    }
    residual = Math.sqrt(rNorm) / bNorm;
    iteration++;
    if (onIteration) onIteration(iteration, residual);
    if (residual <= tolerance) break;
    precondition(r, z);
    // Polak-Ribière β: tolerant of a preconditioner that is not exactly linear.
    let rzNext = 0;
    let rzMixed = 0;
    for (let i = 0; i < n; i++) {
      rzNext += r[i] * z[i];
      rzMixed += rPrev[i] * z[i];
    }
    const beta = Math.max(0, (rzNext - rzMixed) / rz);
    rz = rzNext;
    for (let i = 0; i < n; i++) p[i] = z[i] + beta * p[i];
  }
  return { iterations: iteration, converged: residual <= tolerance, residual };
}

/** True when the points are not all on one line (a single line fixes no rotation about itself). */
function spansRotation(points: number[]): boolean {
  if (points.length < 9) return false;
  const ax = points[0], ay = points[1], az = points[2];
  let bx = 0, by = 0, bz = 0, found = false;
  for (let i = 3; i < points.length; i += 3) {
    const dx = points[i] - ax, dy = points[i + 1] - ay, dz = points[i + 2] - az;
    if (!found) {
      if (dx !== 0 || dy !== 0 || dz !== 0) {
        bx = dx; by = dy; bz = dz;
        found = true;
      }
      continue;
    }
    const cx = by * dz - bz * dy;
    const cy = bz * dx - bx * dz;
    const cz = bx * dy - by * dx;
    if (cx !== 0 || cy !== 0 || cz !== 0) return true;
  }
  return false;
}

/** Solve the static problem. Synchronous: run it in a worker. */
export function solveFea(problem: FeaProblem, options: FeaOptions = {}): FeaResult {
  const { grid } = problem;
  const { nx, ny, nz, voxelMm: h, data } = grid;
  const total = nx * ny * nz;
  const lattice = nodeLatticeDims(grid);
  const NX = lattice.nx;
  const NY = lattice.ny;
  const tolerance = options.tolerance ?? 1e-6;
  const maxIterations = options.maxIterations ?? 2000;

  if (problem.fixedNodes.length !== lattice.count) {
    throw new Error("fixedNodes must have one entry per lattice node");
  }
  if (problem.nodalForces && problem.nodalForces.length !== lattice.count * 3) {
    throw new Error("nodalForces must have three entries per lattice node");
  }
  if (!(problem.youngMpa > 0) || !(problem.poisson > -1 && problem.poisson < 0.5)) {
    throw new FeaSetupError("תכונות החומר אינן תקינות לחישוב חוזק");
  }

  // Total load per lattice node: nodal forces plus lumped body force.
  const force = new Float64Array(lattice.count * 3);
  const nodalLoaded = new Uint8Array(lattice.count);
  if (problem.nodalForces) {
    const f = problem.nodalForces;
    for (let n = 0; n < lattice.count; n++) {
      const fx = f[n * 3], fy = f[n * 3 + 1], fz = f[n * 3 + 2];
      if (fx !== 0 || fy !== 0 || fz !== 0) {
        force[n * 3] = fx;
        force[n * 3 + 1] = fy;
        force[n * 3 + 2] = fz;
        nodalLoaded[n] = 1;
      }
    }
  }
  const accel = problem.bodyAccelerationMmS2;
  const hasBody = !!accel && (accel.x !== 0 || accel.y !== 0 || accel.z !== 0);
  if (hasBody && !(problem.densityGCm3 && problem.densityGCm3 > 0)) {
    throw new FeaSetupError("נדרשת צפיפות חומר כדי לחשב עומס ממשקל עצמי");
  }

  // Which bodies can be solved?
  const { labels, count: bodyCount } = labelBodies(grid);
  if (bodyCount === 0) throw new FeaSetupError("אין חומר לחישוב — הרשת ריקה");
  const fixedPoints: number[][] = Array.from({ length: bodyCount }, () => []);
  const bodyNodalLoad = new Uint8Array(bodyCount);
  let anyFixed = false;
  for (let k = 0; k < nz; k++) {
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const body = labels[i + nx * (j + ny * k)];
        if (body === -1) continue;
        for (let a = 0; a < 8; a++) {
          const ni = i + SX[a], nj = j + SY[a], nk = k + SZ[a];
          const n = ni + NX * (nj + NY * nk);
          if (problem.fixedNodes[n]) {
            anyFixed = true;
            // A few hundred points are plenty to prove non-collinearity.
            if (fixedPoints[body].length < 900) fixedPoints[body].push(ni, nj, nk);
          }
          if (nodalLoaded[n]) bodyNodalLoad[body] = 1;
        }
      }
    }
  }
  if (!anyFixed) {
    throw new FeaSetupError("לא הוגדר קיבוע — בחרו צד מקובע שנוגע בחלק");
  }
  let anyNodal = false;
  for (let n = 0; n < lattice.count; n++) if (nodalLoaded[n]) { anyNodal = true; break; }
  if (!anyNodal && !hasBody) {
    throw new FeaSetupError("לא הוגדר עומס — בחרו כוח, לחץ, פיתול או משקל עצמי");
  }
  const bodyFixed = new Uint8Array(bodyCount);
  for (let b = 0; b < bodyCount; b++) bodyFixed[b] = spansRotation(fixedPoints[b]) ? 1 : 0;
  for (let b = 0; b < bodyCount; b++) {
    if (bodyNodalLoad[b] && !bodyFixed[b]) {
      throw new FeaSetupError(
        "האזור העמוס אינו מחובר לאזור המקובע — העומס פועל על גוף שאין לו קיבוע. " +
          "בחרו צדדים אחרים או אחדו את הגופים"
      );
    }
  }
  const include = new Uint8Array(total);
  let elementCount = 0;
  let excludedVoxelCount = 0;
  for (let v = 0; v < total; v++) {
    if (!data[v]) continue;
    if (bodyFixed[labels[v]]) {
      include[v] = 1;
      elementCount++;
    } else {
      excludedVoxelCount++;
    }
  }
  if (elementCount === 0) {
    throw new FeaSetupError("הקיבוע אינו נוגע בחלק — בחרו צד מקובע אחר");
  }

  if (hasBody && accel) {
    const massPerVoxel = (problem.densityGCm3 as number) * G_CM3_TO_TONNE_MM3 * h ** 3;
    for (let k = 0; k < nz; k++) {
      for (let j = 0; j < ny; j++) {
        for (let i = 0; i < nx; i++) {
          const v = i + nx * (j + ny * k);
          if (!include[v]) continue;
          const m = (massPerVoxel * (problem.massScale ? problem.massScale[v] : 1)) / 8;
          for (let a = 0; a < 8; a++) {
            const n = (i + SX[a] + NX * (j + SY[a] + NY * (k + SZ[a]))) * 3;
            force[n] += m * accel.x;
            force[n + 1] += m * accel.y;
            force[n + 2] += m * accel.z;
          }
        }
      }
    }
  }

  // Build the multigrid hierarchy, finest first.
  const keUnit = elementStiffness(1, problem.youngMpa, problem.poisson);
  const scaleFine = problem.stiffnessScale ?? null;
  const levels: Level[] = [
    buildLevel(nx, ny, nz, h, include, scaleFine, problem.fixedNodes, force, keUnit),
  ];
  const mode = options.preconditioner ?? "auto";
  if (mode === "multigrid" || (mode === "auto" && elementCount >= MULTIGRID_MIN_ELEMENTS)) {
    let cur: {
      nx: number;
      ny: number;
      nz: number;
      h: number;
      include: Uint8Array;
      scale: Float32Array | Float64Array | null;
      fixed: Uint8Array;
      force: Float64Array;
    } = { nx, ny, nz, h, include, scale: scaleFine, fixed: problem.fixedNodes, force };
    while (levels[levels.length - 1].nodeCount > 300 && Math.max(cur.nx, cur.ny, cur.nz) >= 4 && levels.length < 12) {
      const next = coarsen(cur, cur.include, cur.scale, cur.fixed, cur.force);
      const level = buildLevel(next.nx, next.ny, next.nz, next.h, next.include, next.scale, next.fixed, next.force, keUnit);
      let freeCount = 0;
      for (let i = 0; i < level.fixed.length; i++) if (!level.fixed[i]) freeCount++;
      // A coarse level that is entirely fixture has nothing left to correct.
      if (freeCount === 0) break;
      levels.push(level);
      cur = next;
    }
  }
  const transfers: Transfer[] = [];
  for (let l = 0; l + 1 < levels.length; l++) transfers.push(buildTransfer(levels[l], levels[l + 1]));
  let hierarchy: Hierarchy | null = null;
  if (levels.length > 1) {
    const z = levels.map((lv) => new Float64Array(lv.nodeCount * 3));
    const r = levels.map((lv) => new Float64Array(lv.nodeCount * 3));
    const w = levels.map((lv) => new Float64Array(lv.nodeCount * 3));
    const omega = levels.map((lv, l) => smootherOmega(lv, z[l], w[l]));
    hierarchy = { levels, transfers, omega, z, r, w };
  }

  const logTol = Math.log(tolerance);
  const u = new Float64Array(levels[0].nodeCount * 3);
  const outcome = pcg(
    levels[0],
    levels[0].rhs,
    u,
    maxIterations,
    tolerance,
    hierarchy,
    options.shouldCancel,
    options.onProgress
      ? (_iteration, residual) => {
          // Residual falls roughly geometrically, so its log is the honest progress bar.
          const f = Math.min(1, Math.max(0, Math.log(Math.max(residual, 1e-300)) / logTol));
          (options.onProgress as (f: number) => void)(0.05 + 0.9 * f);
        }
      : undefined
  );
  const fineLevel = levels[0];

  // Scatter back to the lattice and post-process.
  const displacements = new Float64Array(lattice.count * 3);
  let maxDisplacementMm = 0;
  let maxDisplacementNode = -1;
  for (let n = 0; n < lattice.count; n++) {
    const id = fineLevel.nodeMap[n];
    if (id === -1) continue;
    const ux = u[id * 3], uy = u[id * 3 + 1], uz = u[id * 3 + 2];
    displacements[n * 3] = ux;
    displacements[n * 3 + 1] = uy;
    displacements[n * 3 + 2] = uz;
    const mag = Math.hypot(ux, uy, uz);
    if (mag > maxDisplacementMm) {
      maxDisplacementMm = mag;
      maxDisplacementNode = n;
    }
  }

  let strainEnergyNmm = 0;
  for (let i = 0; i < u.length; i++) strainEnergyNmm += u[i] * fineLevel.rhs[i];
  strainEnergyNmm *= 0.5;

  const Bc = strainDisplacement(0, 0, 0, h);
  const mu = problem.youngMpa / (2 * (1 + problem.poisson));
  const vonMises = new Float32Array(total);
  const equivalentStrain = new Float32Array(total);
  let maxVonMisesMpa = 0;
  let maxVonMisesVoxel = -1;
  let maxEquivalentStrain = 0;
  let maxEquivalentStrainVoxel = -1;
  const eps = new Float64Array(6);
  for (let e = 0; e < fineLevel.scale.length; e++) {
    eps.fill(0);
    for (let a = 0; a < 8; a++) {
      const id = fineLevel.conn[e * 8 + a] * 3;
      for (let d = 0; d < 3; d++) {
        const val = u[id + d];
        if (val === 0) continue;
        const c = a * 3 + d;
        for (let r = 0; r < 6; r++) eps[r] += Bc[r * 24 + c] * val;
      }
    }
    // Von Mises depends only on the deviatoric stress s = 2μ·e'.
    const mean = (eps[0] + eps[1] + eps[2]) / 3;
    const sx = 2 * mu * (eps[0] - mean);
    const sy = 2 * mu * (eps[1] - mean);
    const sz = 2 * mu * (eps[2] - mean);
    const txy = mu * eps[3];
    const tyz = mu * eps[4];
    const tzx = mu * eps[5];
    const vmUnscaled = Math.sqrt(1.5 * (sx * sx + sy * sy + sz * sz) + 3 * (txy * txy + tyz * tyz + tzx * tzx));
    const v = fineLevel.elementVoxel[e];
    const vm = vmUnscaled * fineLevel.scale[e];
    const strain = vmUnscaled / problem.youngMpa;
    vonMises[v] = vm;
    equivalentStrain[v] = strain;
    if (vm > maxVonMisesMpa) {
      maxVonMisesMpa = vm;
      maxVonMisesVoxel = v;
    }
    if (strain > maxEquivalentStrain) {
      maxEquivalentStrain = strain;
      maxEquivalentStrainVoxel = v;
    }
  }
  if (options.onProgress) options.onProgress(1);

  return {
    displacements,
    vonMises,
    equivalentStrain,
    maxVonMisesMpa,
    maxVonMisesVoxel,
    maxEquivalentStrain,
    maxEquivalentStrainVoxel,
    maxDisplacementMm,
    maxDisplacementNode,
    strainEnergyNmm,
    iterations: outcome.iterations,
    converged: outcome.converged,
    residual: outcome.residual,
    elementCount,
    excludedVoxelCount,
    solvedMask: include,
  };
}

/**
 * Multiply a solved result by a load factor. Linear statics: displacement,
 * stress and strain scale with the load, energy with its square. Used by the
 * drop scenario, which solves at 1 g and scales to the equivalent impact.
 */
export function scaleFeaResult(result: FeaResult, factor: number): FeaResult {
  const displacements = new Float64Array(result.displacements.length);
  for (let i = 0; i < displacements.length; i++) displacements[i] = result.displacements[i] * factor;
  const vonMises = new Float32Array(result.vonMises.length);
  const equivalentStrain = new Float32Array(result.equivalentStrain.length);
  const a = Math.abs(factor);
  for (let i = 0; i < vonMises.length; i++) {
    vonMises[i] = result.vonMises[i] * a;
    equivalentStrain[i] = result.equivalentStrain[i] * a;
  }
  return {
    ...result,
    displacements,
    vonMises,
    equivalentStrain,
    maxVonMisesMpa: result.maxVonMisesMpa * a,
    maxEquivalentStrain: result.maxEquivalentStrain * a,
    maxDisplacementMm: result.maxDisplacementMm * a,
    strainEnergyNmm: result.strainEnergyNmm * factor * factor,
  };
}
