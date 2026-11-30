/**
 * Tiny hand-built meshes for tests that must not depend on the WASM kernel.
 */

import type { MeshData } from "@/lib/geometry/meshData";

/** Closed axis-aligned box. `inward` flips the winding (a cavity wall). */
export function boxMesh(
  sx: number,
  sy: number,
  sz: number,
  at: [number, number, number] = [0, 0, 0],
  inward = false
): MeshData {
  const [x, y, z] = at;
  const positions = new Float32Array([
    x, y, z, x + sx, y, z, x + sx, y + sy, z, x, y + sy, z,
    x, y, z + sz, x + sx, y, z + sz, x + sx, y + sy, z + sz, x, y + sy, z + sz,
  ]);
  const quads = [
    [0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [2, 3, 7, 6], [1, 2, 6, 5], [3, 0, 4, 7],
  ];
  const indices: number[] = [];
  for (const [a, b, c, d] of quads) {
    if (inward) indices.push(a, c, b, a, d, c);
    else indices.push(a, b, c, a, c, d);
  }
  return { positions, indices: new Uint32Array(indices) };
}

/** Concatenate meshes into one (no welding, no boolean). */
export function mergeMeshes(meshes: MeshData[]): MeshData {
  let vertexCount = 0;
  let indexCount = 0;
  for (const m of meshes) {
    vertexCount += m.positions.length;
    indexCount += m.indices.length;
  }
  const positions = new Float32Array(vertexCount);
  const indices = new Uint32Array(indexCount);
  let vp = 0;
  let ip = 0;
  for (const m of meshes) {
    const base = vp / 3;
    positions.set(m.positions, vp);
    for (let i = 0; i < m.indices.length; i++) indices[ip + i] = m.indices[i] + base;
    vp += m.positions.length;
    ip += m.indices.length;
  }
  return { positions, indices };
}

/** A box with a sealed box-shaped void in its middle. */
export function hollowBoxMesh(outer: number, inner: number): MeshData {
  const o = (outer - inner) / 2;
  return mergeMeshes([boxMesh(outer, outer, outer), boxMesh(inner, inner, inner, [o, o, o], true)]);
}
