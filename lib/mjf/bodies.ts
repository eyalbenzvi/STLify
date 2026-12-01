/**
 * Bodies that share a file (F-33): how much they overlap, and how close they
 * come to each other.
 *
 * The smallest gap matters more than the overlap: two bodies closer than the
 * process clearance fuse in the powder bed even though the file shows them
 * apart. Overlap is reported as a volume because the build software counts
 * the shared region once or twice depending on its mood.
 */

import { MeshBvh } from "@/lib/geometry/bvh";
import { signedMeshVolume, type MeshData } from "@/lib/geometry/meshData";
import { mergeComponents, splitComponents, type MeshComponent } from "@/lib/geometry/repair/cleanup";
import { createGrid } from "@/lib/voxel/grid";
import { fillGridFromMesh } from "@/lib/voxel/voxelize";

export interface BodyPair {
  a: number;
  b: number;
  /** Volume inside both bodies, mm³ (0 when they do not overlap). */
  overlapMm3: number;
  /** Smallest distance between the two surfaces, mm (0 when they touch or cross). */
  gapMm: number;
  /** Where the bodies are closest (or the middle of the overlap), mm. */
  at: { x: number; y: number; z: number };
}

export interface BodiesReport {
  bodies: MeshComponent[];
  pairs: BodyPair[];
  /** Body index per triangle of the ORIGINAL mesh is not kept; marks are by body. */
}

type Bounds = MeshComponent["bounds"];

/**
 * The connected shells of a mesh, told apart by winding: an outward-wound
 * shell is a body, an inward-wound one is the wall of a cavity inside a
 * body. (`splitComponents` reports absolute volumes, so it cannot tell.)
 */
export function shellsOf(mesh: MeshData): { bodies: MeshComponent[]; voids: MeshComponent[] } {
  const bodies: MeshComponent[] = [];
  const voids: MeshComponent[] = [];
  for (const c of splitComponents(mesh)) {
    const signed = signedMeshVolume(c.mesh);
    if (signed > 1e-6) bodies.push(c);
    else if (signed < -1e-6) voids.push(c);
  }
  return { bodies, voids };
}

function boxesGap(a: Bounds, b: Bounds): number {
  const dx = Math.max(0, a.min.x - b.max.x, b.min.x - a.max.x);
  const dy = Math.max(0, a.min.y - b.max.y, b.min.y - a.max.y);
  const dz = Math.max(0, a.min.z - b.max.z, b.min.z - a.max.z);
  return Math.hypot(dx, dy, dz);
}

/**
 * Smallest distance from samples on `a` (vertices, edge midpoints, face
 * centres) to the surface of `b`. Exact for vertex-to-face contact, which is
 * how flat CAD faces approach each other; an upper bound otherwise.
 */
function sampledGap(a: MeshData, bvh: MeshBvh, cap: number): { gap: number; at: { x: number; y: number; z: number } } {
  const p = a.positions;
  const idx = a.indices;
  let best = Infinity;
  let at = { x: 0, y: 0, z: 0 };
  const probe = (x: number, y: number, z: number): void => {
    const hit = bvh.closestPoint({ x, y, z });
    if (hit && hit.distanceSq < best * best) {
      best = Math.sqrt(hit.distanceSq);
      at = { x: (x + hit.point.x) / 2, y: (y + hit.point.y) / 2, z: (z + hit.point.z) / 2 };
    }
  };
  const vertexCount = p.length / 3;
  const vStride = Math.max(1, Math.floor(vertexCount / cap));
  for (let v = 0; v < vertexCount; v += vStride) probe(p[v * 3], p[v * 3 + 1], p[v * 3 + 2]);
  const triCount = idx.length / 3;
  const tStride = Math.max(1, Math.floor(triCount / cap));
  for (let t = 0; t < triCount; t += tStride) {
    const i = idx[t * 3] * 3, j = idx[t * 3 + 1] * 3, k = idx[t * 3 + 2] * 3;
    probe((p[i] + p[j] + p[k]) / 3, (p[i + 1] + p[j + 1] + p[k + 1]) / 3, (p[i + 2] + p[j + 2] + p[k + 2]) / 3);
    probe((p[i] + p[j]) / 2, (p[i + 1] + p[j + 1]) / 2, (p[i + 2] + p[j + 2]) / 2);
    probe((p[j] + p[k]) / 2, (p[j + 1] + p[k + 1]) / 2, (p[j + 2] + p[k + 2]) / 2);
    probe((p[k] + p[i]) / 2, (p[k + 1] + p[i + 1]) / 2, (p[k + 2] + p[i + 2]) / 2);
  }
  return { gap: best, at };
}

/**
 * Overlap volume of two closed bodies on a voxel grid laid over the
 * intersection of their bounding boxes. Kernel-free; the worker passes an
 * exact boolean instead when the kernel accepts both bodies.
 */
export function voxelOverlapMm3(a: MeshComponent, b: MeshComponent, maxVoxels = 3_000_000): { volumeMm3: number; center: { x: number; y: number; z: number } } {
  const lo = { x: Math.max(a.bounds.min.x, b.bounds.min.x), y: Math.max(a.bounds.min.y, b.bounds.min.y), z: Math.max(a.bounds.min.z, b.bounds.min.z) };
  const hi = { x: Math.min(a.bounds.max.x, b.bounds.max.x), y: Math.min(a.bounds.max.y, b.bounds.max.y), z: Math.min(a.bounds.max.z, b.bounds.max.z) };
  const sx = hi.x - lo.x, sy = hi.y - lo.y, sz = hi.z - lo.z;
  const center = { x: (lo.x + hi.x) / 2, y: (lo.y + hi.y) / 2, z: (lo.z + hi.z) / 2 };
  if (sx <= 0 || sy <= 0 || sz <= 0) return { volumeMm3: 0, center };
  const h = Math.max(1e-4, Math.cbrt((sx * sy * sz) / maxVoxels));
  const nx = Math.max(1, Math.ceil(sx / h)), ny = Math.max(1, Math.ceil(sy / h)), nz = Math.max(1, Math.ceil(sz / h));
  // The grid covers the box exactly: voxels are stretched per axis so no
  // partial voxel hangs over the edge and biases the count.
  const ga = createGrid(nx, ny, nz, 1, { x: 0, y: 0, z: 0 });
  const gb = createGrid(nx, ny, nz, 1, { x: 0, y: 0, z: 0 });
  const toGrid = (m: MeshData): MeshData => {
    const out = new Float32Array(m.positions.length);
    for (let i = 0; i < out.length; i += 3) {
      out[i] = ((m.positions[i] - lo.x) / sx) * nx;
      out[i + 1] = ((m.positions[i + 1] - lo.y) / sy) * ny;
      out[i + 2] = ((m.positions[i + 2] - lo.z) / sz) * nz;
    }
    return { positions: out, indices: m.indices };
  };
  fillGridFromMesh(ga, toGrid(a.mesh));
  fillGridFromMesh(gb, toGrid(b.mesh));
  let both = 0, cx = 0, cy = 0, cz = 0;
  for (let k = 0, q = 0; k < nz; k++) {
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++, q++) {
        if (ga.data[q] && gb.data[q]) {
          both++;
          cx += i;
          cy += j;
          cz += k;
        }
      }
    }
  }
  if (both === 0) return { volumeMm3: 0, center };
  return {
    volumeMm3: both * (sx / nx) * (sy / ny) * (sz / nz),
    center: { x: lo.x + ((cx / both + 0.5) / nx) * sx, y: lo.y + ((cy / both + 0.5) / ny) * sy, z: lo.z + ((cz / both + 0.5) / nz) * sz },
  };
}

export interface BodiesOptions {
  /** Pairs farther apart than this are not measured, mm. */
  nearMm: number;
  /** Exact overlap volume (a kernel boolean); null when it cannot be computed. */
  exactOverlap?: (a: MeshData, b: MeshData) => number | null;
  /** At most this many bodies are compared pairwise (largest first). */
  maxBodies?: number;
}

/**
 * Split the mesh into bodies and measure every pair that comes within
 * `nearMm`. Inward-wound shells (cavity walls) are not bodies.
 */
export function analyzeBodies(mesh: MeshData, options: BodiesOptions): BodiesReport {
  const { bodies } = shellsOf(mesh);
  const pairs: BodyPair[] = [];
  const limit = Math.min(bodies.length, options.maxBodies ?? 12);
  if (limit < 2) return { bodies, pairs };
  const bvhs: (MeshBvh | null)[] = new Array(limit).fill(null);
  const bvhOf = (i: number): MeshBvh => (bvhs[i] ??= new MeshBvh(bodies[i].mesh));
  for (let i = 0; i < limit; i++) {
    for (let j = i + 1; j < limit; j++) {
      if (boxesGap(bodies[i].bounds, bodies[j].bounds) > options.nearMm) continue;
      const ab = sampledGap(bodies[i].mesh, bvhOf(j), 4000);
      const ba = sampledGap(bodies[j].mesh, bvhOf(i), 4000);
      const closest = ab.gap <= ba.gap ? ab : ba;
      let overlap = 0;
      let at = closest.at;
      if (boxesGap(bodies[i].bounds, bodies[j].bounds) === 0) {
        const voxel = voxelOverlapMm3(bodies[i], bodies[j]);
        if (voxel.volumeMm3 > 0) {
          const exact = options.exactOverlap?.(bodies[i].mesh, bodies[j].mesh) ?? null;
          overlap = exact ?? voxel.volumeMm3;
          at = voxel.center;
        }
      }
      // Noise of the voxel count on two bodies that merely touch.
      if (overlap < Math.min(bodies[i].volumeMm3, bodies[j].volumeMm3) * 1e-4) overlap = 0;
      if (overlap > 0 || closest.gap <= options.nearMm) pairs.push({ a: i, b: j, overlapMm3: overlap, gapMm: overlap > 0 ? 0 : closest.gap, at });
    }
  }
  return { bodies, pairs };
}

/** Bodies of a mesh, each with the cavity shells that sit inside it. */
export function bodiesWithVoids(mesh: MeshData): MeshData[] {
  const { bodies, voids } = shellsOf(mesh);
  const inside = (v: MeshComponent, b: MeshComponent): boolean =>
    v.bounds.min.x >= b.bounds.min.x && v.bounds.min.y >= b.bounds.min.y && v.bounds.min.z >= b.bounds.min.z &&
    v.bounds.max.x <= b.bounds.max.x && v.bounds.max.y <= b.bounds.max.y && v.bounds.max.z <= b.bounds.max.z;
  const owned: MeshComponent[][] = bodies.map((b) => [b]);
  for (const v of voids) {
    // The smallest body whose box holds the void owns it.
    let owner = -1;
    for (let i = 0; i < bodies.length; i++) {
      if (inside(v, bodies[i]) && (owner < 0 || bodies[i].volumeMm3 < bodies[owner].volumeMm3)) owner = i;
    }
    if (owner >= 0) owned[owner].push(v);
  }
  return owned.map((list) => (list.length === 1 ? list[0].mesh : mergeComponents(list)));
}

