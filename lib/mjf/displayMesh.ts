/**
 * Lightweight display proxies.
 *
 * A build can hold thousands of copies; drawing each at full resolution
 * would put tens of millions of triangles on screen. The viewer therefore
 * shows a vertex-clustered proxy: vertices are snapped to a coarse lattice,
 * merged, and triangles that collapse are dropped. Crude next to a real
 * simplifier, but it is linear-time, never fails, and needs no closed mesh —
 * and it is ONLY ever used for drawing, never for geometry.
 */

import type { MeshData } from "@/lib/geometry/meshData";
import { meshDataBounds } from "@/lib/geometry/meshData";

export function displayProxy(mesh: MeshData, maxTriangles: number): MeshData {
  const triangles = mesh.indices.length / 3;
  if (triangles <= maxTriangles) return mesh;
  const b = meshDataBounds(mesh);
  const size = [b.max.x - b.min.x, b.max.y - b.min.y, b.max.z - b.min.z];
  const area = 2 * (size[0] * size[1] + size[1] * size[2] + size[0] * size[2]);
  // A closed surface of area A meshed at cell size c has about 2A/c² triangles.
  let cell = Math.sqrt((2 * Math.max(area, 1e-9)) / maxTriangles);
  for (let attempt = 0; attempt < 6; attempt++) {
    const out = cluster(mesh, [b.min.x, b.min.y, b.min.z], cell);
    if (out.indices.length / 3 <= maxTriangles * 1.3) return out;
    cell *= 1.35;
  }
  return cluster(mesh, [b.min.x, b.min.y, b.min.z], cell);
}

function cluster(mesh: MeshData, min: number[], cell: number): MeshData {
  const p = mesh.positions;
  const idx = mesh.indices;
  const vertexCount = p.length / 3;
  // Vertices are merged only with neighbours that face the same way. Without
  // this the two skins of a thin wall, or the opposite sides of a thin tube,
  // fall into one cell and are averaged into a ribbon: the part comes out
  // looking crushed although nothing is wrong with it.
  const normals = new Float32Array(p.length);
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3;
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    for (const v of [a, b, c]) {
      normals[v] += nx;
      normals[v + 1] += ny;
      normals[v + 2] += nz;
    }
  }
  const remap = new Uint32Array(vertexCount);
  const cells = new Map<number, number>();
  const sums: number[] = [];
  const counts: number[] = [];
  const inv = 1 / cell;
  const clamp = (n: number): number => (n < 0 ? 0 : n > 1023 ? 1023 : n);
  for (let v = 0; v < vertexCount; v++) {
    const i = clamp(Math.floor((p[v * 3] - min[0]) * inv));
    const j = clamp(Math.floor((p[v * 3 + 1] - min[1]) * inv));
    const k = clamp(Math.floor((p[v * 3 + 2] - min[2]) * inv));
    const facing = (normals[v * 3] < 0 ? 1 : 0) | (normals[v * 3 + 1] < 0 ? 2 : 0) | (normals[v * 3 + 2] < 0 ? 4 : 0);
    const key = i + 1024 * (j + 1024 * (k + 1024 * facing));
    let id = cells.get(key);
    if (id === undefined) {
      id = counts.length;
      cells.set(key, id);
      sums.push(0, 0, 0);
      counts.push(0);
    }
    sums[id * 3] += p[v * 3];
    sums[id * 3 + 1] += p[v * 3 + 1];
    sums[id * 3 + 2] += p[v * 3 + 2];
    counts[id]++;
    remap[v] = id;
  }
  const positions = new Float32Array(counts.length * 3);
  for (let c = 0; c < counts.length; c++) {
    positions[c * 3] = sums[c * 3] / counts[c];
    positions[c * 3 + 1] = sums[c * 3 + 1] / counts[c];
    positions[c * 3 + 2] = sums[c * 3 + 2] / counts[c];
  }
  const indices: number[] = [];
  for (let t = 0; t < idx.length; t += 3) {
    const a = remap[idx[t]], b = remap[idx[t + 1]], c = remap[idx[t + 2]];
    if (a !== b && b !== c && a !== c) indices.push(a, b, c);
  }
  return { positions, indices: Uint32Array.from(indices) };
}
