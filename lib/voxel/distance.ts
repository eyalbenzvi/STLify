/**
 * Exact Euclidean distance transform on a voxel grid (Felzenszwalb &
 * Huttenlocher: three separable passes of a 1D lower-envelope scan).
 *
 * `distanceToSources` returns, for every voxel, the distance IN VOXELS from
 * its centre to the centre of the nearest source voxel (0 on sources).
 * Multiply by `voxelMm` for millimetres; subtract half a voxel when the
 * quantity wanted is "distance to the surface between solid and empty".
 */

const INF = 1e20;

function edt1d(f: Float64Array, n: number, d: Float64Array, v: Int32Array, z: Float64Array): void {
  let k = 0;
  v[0] = 0;
  z[0] = -INF;
  z[1] = INF;
  for (let q = 1; q < n; q++) {
    let s: number;
    for (;;) {
      const r = v[k];
      s = (f[q] + q * q - (f[r] + r * r)) / (2 * q - 2 * r);
      if (s > z[k]) break;
      k--;
    }
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = INF;
  }
  k = 0;
  for (let q = 0; q < n; q++) {
    while (z[k + 1] < q) k++;
    const r = v[k];
    d[q] = (q - r) * (q - r) + f[r];
  }
}

/**
 * @param isSource 1 where the voxel is a source (distance 0).
 * @returns distance in voxels; `Infinity` everywhere when there is no source.
 */
export function distanceToSources(
  nx: number,
  ny: number,
  nz: number,
  isSource: Uint8Array
): Float32Array {
  const total = nx * ny * nz;
  const sq = new Float64Array(total);
  for (let i = 0; i < total; i++) sq[i] = isSource[i] ? 0 : INF;

  const maxDim = Math.max(nx, ny, nz);
  const f = new Float64Array(maxDim);
  const d = new Float64Array(maxDim);
  const v = new Int32Array(maxDim);
  const z = new Float64Array(maxDim + 1);

  // X pass
  for (let k = 0; k < nz; k++) {
    for (let j = 0; j < ny; j++) {
      const base = nx * (j + ny * k);
      for (let i = 0; i < nx; i++) f[i] = sq[base + i];
      edt1d(f, nx, d, v, z);
      for (let i = 0; i < nx; i++) sq[base + i] = d[i];
    }
  }
  // Y pass
  for (let k = 0; k < nz; k++) {
    for (let i = 0; i < nx; i++) {
      const base = i + nx * ny * k;
      for (let j = 0; j < ny; j++) f[j] = sq[base + nx * j];
      edt1d(f, ny, d, v, z);
      for (let j = 0; j < ny; j++) sq[base + nx * j] = d[j];
    }
  }
  // Z pass
  const slab = nx * ny;
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const base = i + nx * j;
      for (let k = 0; k < nz; k++) f[k] = sq[base + slab * k];
      edt1d(f, nz, d, v, z);
      for (let k = 0; k < nz; k++) sq[base + slab * k] = d[k];
    }
  }

  const out = new Float32Array(total);
  for (let i = 0; i < total; i++) out[i] = sq[i] >= INF ? Infinity : Math.sqrt(sq[i]);
  return out;
}

/**
 * Depth of every solid voxel below the surface, in MILLIMETRES (0 for empty
 * voxels). The half-voxel correction places the surface midway between a
 * solid voxel centre and its empty neighbour.
 */
export function interiorDepthMm(grid: {
  nx: number;
  ny: number;
  nz: number;
  voxelMm: number;
  data: Uint8Array;
}): Float32Array {
  const total = grid.data.length;
  const empty = new Uint8Array(total);
  for (let i = 0; i < total; i++) empty[i] = grid.data[i] ? 0 : 1;
  const dist = distanceToSources(grid.nx, grid.ny, grid.nz, empty);
  for (let i = 0; i < total; i++) {
    dist[i] = grid.data[i] ? Math.max(0, (dist[i] - 0.5) * grid.voxelMm) : 0;
  }
  return dist;
}
