/**
 * Bit-packed collision masks for one part in one orientation.
 *
 * Two masks per (part, orientation):
 *  - `body`: every voxel the part TOUCHES. Conservative on purpose — a
 *    centre-sampled voxelization drops walls thinner than a voxel, and a
 *    nesting engine that cannot see a 1 mm sheet will drive another part
 *    through it.
 *  - `halo`: the body grown by the minimum spacing. Placing a part means
 *    "the halo of the newcomer overlaps no existing body", which enforces
 *    the spacing with a single one-sided test.
 *
 * Masks are stored as rows of 32-bit words along X. A placement test is a
 * shift-and-AND per non-empty row and usually exits on the first row, which
 * is what makes scanning millions of candidate positions affordable.
 */

import type { MeshData } from "@/lib/geometry/meshData";
import { meshDataBounds } from "@/lib/geometry/meshData";
import { distanceToSources } from "@/lib/voxel/distance";
import { createGrid } from "@/lib/voxel/grid";
import { fillGridFromMesh, markSurfaceVoxels } from "@/lib/voxel/voxelize";

export interface RowMask {
  /** Mask dimensions in voxels. */
  nx: number;
  ny: number;
  nz: number;
  /** Words per row = ceil(nx / 32). */
  rowWords: number;
  /** For each non-empty row: its j and k. */
  rowJ: Int32Array;
  rowK: Int32Array;
  /** Non-empty rows' words, `rowWords` each, in the same order. */
  words: Uint32Array;
  /** Set voxels. */
  count: number;
}

export interface PartMask {
  /** Voxel size, mm. */
  voxelMm: number;
  /** Size of the oriented part's bounding box, mm. */
  extentMm: { x: number; y: number; z: number };
  /** Translation that moves the oriented mesh's min corner to the origin. */
  offsetMm: { x: number; y: number; z: number };
  /** Body dimensions in voxels (the footprint that must fit the chamber). */
  bodyDims: { nx: number; ny: number; nz: number };
  body: RowMask;
  /** Halo mask; its voxel (0,0,0) sits `haloPad` voxels below the body's. */
  halo: RowMask;
  haloPad: number;
  /** Extra keep-out stamped for massive parts (same frame as halo), or null. */
  keepOut: RowMask | null;
  /** Fused-area estimate per body layer, in voxels (already volume-scaled). */
  layerVoxels: Float32Array;
  /** Stable hash of the body mask — identical shapes share search state. */
  shapeKey: string;
}

function packRows(nx: number, ny: number, nz: number, data: Uint8Array): RowMask {
  const rowWords = Math.ceil(nx / 32);
  const js: number[] = [];
  const ks: number[] = [];
  const chunks: Uint32Array[] = [];
  let count = 0;
  const row = new Uint32Array(rowWords);
  for (let k = 0; k < nz; k++) {
    for (let j = 0; j < ny; j++) {
      const base = nx * (j + ny * k);
      let any = false;
      row.fill(0);
      for (let i = 0; i < nx; i++) {
        if (data[base + i]) {
          row[i >>> 5] |= 1 << (i & 31);
          any = true;
          count++;
        }
      }
      if (any) {
        js.push(j);
        ks.push(k);
        chunks.push(row.slice());
      }
    }
  }
  const words = new Uint32Array(chunks.length * rowWords);
  chunks.forEach((c, r) => words.set(c, r * rowWords));
  return { nx, ny, nz, rowWords, rowJ: Int32Array.from(js), rowK: Int32Array.from(ks), words, count };
}

/** Close concavities: fill voxels enclosed by the part along two or more axes. */
function fillShadows(nx: number, ny: number, nz: number, data: Uint8Array): Uint8Array {
  const along = (stride: number, len: number, starts: () => Iterable<number>): Uint8Array => {
    const out = new Uint8Array(data.length);
    for (const start of starts()) {
      let first = -1;
      let last = -1;
      for (let q = 0; q < len; q++) {
        if (data[start + q * stride]) {
          if (first < 0) first = q;
          last = q;
        }
      }
      for (let q = first; q <= last && first >= 0; q++) out[start + q * stride] = 1;
    }
    return out;
  };
  const fx = along(1, nx, function* () {
    for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) yield nx * (j + ny * k);
  });
  const fy = along(nx, ny, function* () {
    for (let k = 0; k < nz; k++) for (let i = 0; i < nx; i++) yield i + nx * ny * k;
  });
  const fz = along(nx * ny, nz, function* () {
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) yield i + nx * j;
  });
  const out = new Uint8Array(data.length);
  // Enclosed along at least two axes. Requiring all three would leave a
  // through-hole open (nothing bounds it along its own axis), and a ring's
  // hole is exactly the place this option exists to close.
  for (let i = 0; i < out.length; i++) {
    out[i] = (fx[i] & fy[i]) | (fy[i] & fz[i]) | (fx[i] & fz[i]);
  }
  return out;
}

function hashBytes(dims: number[], data: Uint8Array): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x1b873593;
  for (const d of dims) {
    h1 = Math.imul(h1 ^ d, 0x01000193);
    h2 = Math.imul(h2 + d, 0x85ebca6b);
  }
  for (let i = 0; i < data.length; i++) {
    if (data[i]) {
      h1 = Math.imul(h1 ^ i, 0x01000193);
      h2 = Math.imul(h2 ^ (i * 31 + 7), 0xc2b2ae35);
    }
  }
  return `${dims.join("x")}:${(h1 >>> 0).toString(36)}${(h2 >>> 0).toString(36)}`;
}

export interface PartMaskOptions {
  voxelMm: number;
  /** Minimum spacing this part needs from its neighbours, mm. */
  spacingMm: number;
  /** Extra clearance other parts must keep from THIS part, mm (massive parts). */
  extraKeepOutMm?: number;
  /** Fill concavities so nothing can be nested inside this part. */
  fillConcavities?: boolean;
  /** Extra halo voxels, used when re-placing after a failed exact check. */
  extraHaloVoxels?: number;
  /** True part volume, mm³, for the fused-area estimate. */
  volumeMm3: number;
}

/** Build the masks of an ALREADY ROTATED mesh. */
export function buildPartMask(oriented: MeshData, options: PartMaskOptions): PartMask {
  const h = options.voxelMm;
  const bounds = meshDataBounds(oriented);
  const extentMm = {
    x: bounds.max.x - bounds.min.x,
    y: bounds.max.y - bounds.min.y,
    z: bounds.max.z - bounds.min.z,
  };
  const offsetMm = { x: -bounds.min.x, y: -bounds.min.y, z: -bounds.min.z };
  const bnx = Math.max(1, Math.ceil(extentMm.x / h - 1e-9));
  const bny = Math.max(1, Math.ceil(extentMm.y / h - 1e-9));
  const bnz = Math.max(1, Math.ceil(extentMm.z / h - 1e-9));

  // One extra voxel beyond the body guarantees the halo covers the spacing
  // along the axes; diagonal shortfalls are caught by the exact check.
  const haloVox = options.spacingMm / h + 1 + (options.extraHaloVoxels ?? 0);
  const keepVox = (options.extraKeepOutMm ?? 0) / h;
  const pad = Math.ceil(Math.max(haloVox, keepVox));
  const nx = bnx + pad * 2;
  const ny = bny + pad * 2;
  const nz = bnz + pad * 2;

  const grid = createGrid(nx, ny, nz, h, {
    x: bounds.min.x - pad * h,
    y: bounds.min.y - pad * h,
    z: bounds.min.z - pad * h,
  });
  fillGridFromMesh(grid, oriented);
  let interiorCount = 0;
  for (let i = 0; i < grid.data.length; i++) interiorCount += grid.data[i];
  markSurfaceVoxels(grid, oriented, grid.data);
  const solid = options.fillConcavities ? fillShadows(nx, ny, nz, grid.data) : grid.data;

  const dist = distanceToSources(nx, ny, nz, solid);
  const halo = new Uint8Array(solid.length);
  for (let i = 0; i < halo.length; i++) halo[i] = dist[i] <= haloVox ? 1 : 0;
  let keepOut: RowMask | null = null;
  if (keepVox > 0) {
    const keep = new Uint8Array(solid.length);
    for (let i = 0; i < keep.length; i++) keep[i] = dist[i] <= keepVox ? 1 : 0;
    keepOut = packRows(nx, ny, nz, keep);
  }

  // Body in its own tight frame.
  const bodyData = new Uint8Array(bnx * bny * bnz);
  const layerCounts = new Float32Array(bnz);
  let bodyCount = 0;
  for (let k = 0; k < bnz; k++) {
    for (let j = 0; j < bny; j++) {
      for (let i = 0; i < bnx; i++) {
        const v = solid[i + pad + nx * (j + pad + ny * (k + pad))];
        if (v) {
          bodyData[i + bnx * (j + bny * k)] = 1;
          layerCounts[k]++;
          bodyCount++;
        }
      }
    }
  }
  // The conservative body over-counts material; scale layers so they sum to
  // the part's true volume.
  const trueVoxels = options.volumeMm3 / h ** 3;
  const scale = bodyCount > 0 ? trueVoxels / bodyCount : 0;
  for (let k = 0; k < bnz; k++) layerCounts[k] *= scale;
  void interiorCount;

  return {
    voxelMm: h,
    extentMm,
    offsetMm,
    bodyDims: { nx: bnx, ny: bny, nz: bnz },
    body: packRows(bnx, bny, bnz, bodyData),
    halo: packRows(nx, ny, nz, halo),
    haloPad: pad,
    keepOut,
    layerVoxels: layerCounts,
    shapeKey: hashBytes([bnx, bny, bnz], bodyData),
  };
}
