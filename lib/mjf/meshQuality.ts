/**
 * Mesh quality (F-31): triangles without area, very short edges and sliver
 * triangles — and the clean-up that removes them.
 *
 * These defects do not open the surface, so the part still "has a volume",
 * but build software chokes on them or shades them wrongly. The clean-up
 * welds vertices closer than the short-edge threshold and flips the long
 * edge of flat ("cap") triangles; it never deletes a triangle outright,
 * because deleting a cap triangle opens the mesh along its long edge.
 *
 * The clean-up is gated: if it opens the surface, creates a non-manifold
 * edge or moves the volume, the part is returned unchanged with the reason.
 */

import type { MeshData } from "@/lib/geometry/meshData";
import { weldMesh } from "@/lib/geometry/repair/repair";
import { analyzeTopology, removeUnusedVertices } from "@/lib/geometry/repair/topology";
import { massProperties } from "./massProperties";

export interface MeshQualityReport {
  /** Triangles with (numerically) no area. */
  degenerate: number[];
  /** Triangles far longer than they are high (not already degenerate). */
  slivers: number[];
  /** Number of distinct edges shorter than the threshold. */
  shortEdgeCount: number;
  /** Triangles that own a short edge. */
  shortEdgeTriangles: number[];
  shortestEdgeMm: number;
}

/** Longest edge and height over it for one triangle. */
function triangleShape(p: Float32Array, a: number, b: number, c: number): { longest: number; shortest: number; height: number } {
  const ab = Math.hypot(p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]);
  const bc = Math.hypot(p[c] - p[b], p[c + 1] - p[b + 1], p[c + 2] - p[b + 2]);
  const ca = Math.hypot(p[a] - p[c], p[a + 1] - p[c + 1], p[a + 2] - p[c + 2]);
  const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
  const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
  const twice = Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
  const longest = Math.max(ab, bc, ca);
  return { longest, shortest: Math.min(ab, bc, ca), height: longest > 0 ? twice / longest : 0 };
}

export function analyzeMeshQuality(mesh: MeshData, shortEdgeMm: number, sliverAspectRatio: number): MeshQualityReport {
  const p = mesh.positions;
  const idx = mesh.indices;
  const n = idx.length / 3;
  const vertexCount = p.length / 3;
  const degenerate: number[] = [];
  const slivers: number[] = [];
  const shortEdgeTriangles: number[] = [];
  const shortEdges = new Set<number>();
  let shortest = Infinity;
  for (let t = 0; t < n; t++) {
    const ia = idx[t * 3], ib = idx[t * 3 + 1], ic = idx[t * 3 + 2];
    const s = triangleShape(p, ia * 3, ib * 3, ic * 3);
    if (s.shortest < shortest) shortest = s.shortest;
    // "No area" is judged against the triangle's own size, so a small but
    // well-shaped triangle on a fine mesh is not called degenerate.
    if (s.longest <= 1e-9 || s.height <= s.longest * 1e-7) degenerate.push(t);
    else if (s.longest / s.height > sliverAspectRatio) slivers.push(t);
    if (s.shortest < shortEdgeMm) {
      shortEdgeTriangles.push(t);
      const vs = [ia, ib, ic];
      for (let e = 0; e < 3; e++) {
        const v0 = vs[e], v1 = vs[(e + 1) % 3];
        const len = Math.hypot(p[v1 * 3] - p[v0 * 3], p[v1 * 3 + 1] - p[v0 * 3 + 1], p[v1 * 3 + 2] - p[v0 * 3 + 2]);
        if (len < shortEdgeMm) shortEdges.add(v0 < v1 ? v0 * vertexCount + v1 : v1 * vertexCount + v0);
      }
    }
  }
  return { degenerate, slivers, shortEdgeCount: shortEdges.size, shortEdgeTriangles, shortestEdgeMm: Number.isFinite(shortest) ? shortest : 0 };
}

/**
 * Flip the long edge of every cap triangle (a triangle whose third vertex
 * lies on its longest edge): the pair (cap, neighbour) is re-split along the
 * other diagonal, which removes the zero-area triangle without opening the
 * surface. Returns the number of flips.
 */
function flipCaps(mesh: MeshData, sliverAspectRatio: number): { mesh: MeshData; flips: number } {
  const p = mesh.positions;
  const idx = new Uint32Array(mesh.indices);
  const n = idx.length / 3;
  const vertexCount = p.length / 3;
  const edgeOwner = new Map<number, number>();
  const key = (a: number, b: number): number => a * vertexCount + b;
  for (let t = 0; t < n; t++) for (let e = 0; e < 3; e++) edgeOwner.set(key(idx[t * 3 + e], idx[t * 3 + ((e + 1) % 3)]), t);
  const touched = new Uint8Array(n);
  let flips = 0;
  for (let t = 0; t < n; t++) {
    if (touched[t]) continue;
    const v = [idx[t * 3], idx[t * 3 + 1], idx[t * 3 + 2]];
    if (v[0] === v[1] || v[1] === v[2] || v[0] === v[2]) continue;
    const s = triangleShape(p, v[0] * 3, v[1] * 3, v[2] * 3);
    if (!(s.longest > 0) || s.longest / Math.max(s.height, 1e-30) <= sliverAspectRatio) continue;
    // Longest edge a→b, apex c.
    let le = 0, best = -1;
    for (let e = 0; e < 3; e++) {
      const a = v[e] * 3, b = v[(e + 1) % 3] * 3;
      const len = Math.hypot(p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]);
      if (len > best) {
        best = len;
        le = e;
      }
    }
    const a = v[le], b = v[(le + 1) % 3], c = v[(le + 2) % 3];
    // A needle (apex beside one end) is a short-edge problem: welding handles it.
    const ac = Math.hypot(p[c * 3] - p[a * 3], p[c * 3 + 1] - p[a * 3 + 1], p[c * 3 + 2] - p[a * 3 + 2]);
    const bc = Math.hypot(p[c * 3] - p[b * 3], p[c * 3 + 1] - p[b * 3 + 1], p[c * 3 + 2] - p[b * 3 + 2]);
    if (Math.min(ac, bc) < best * 1e-3) continue;
    const o = edgeOwner.get(key(b, a));
    if (o === undefined || o === t || touched[o]) continue;
    const ov = [idx[o * 3], idx[o * 3 + 1], idx[o * 3 + 2]];
    const d = ov.find((x) => x !== a && x !== b);
    if (d === undefined || d === c) continue;
    // New triangles (a, d, c) and (d, b, c) must both have area and must not
    // fold over: their normals have to agree with the neighbour's.
    const s1 = triangleShape(p, a * 3, d * 3, c * 3), s2 = triangleShape(p, d * 3, b * 3, c * 3);
    const worst = Math.max(s1.longest / Math.max(s1.height, 1e-30), s2.longest / Math.max(s2.height, 1e-30));
    if (worst > sliverAspectRatio) continue;
    const normal = (i: number, j: number, k: number): [number, number, number] => {
      const ux = p[j * 3] - p[i * 3], uy = p[j * 3 + 1] - p[i * 3 + 1], uz = p[j * 3 + 2] - p[i * 3 + 2];
      const vx = p[k * 3] - p[i * 3], vy = p[k * 3 + 1] - p[i * 3 + 1], vz = p[k * 3 + 2] - p[i * 3 + 2];
      return [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
    };
    const no = normal(ov[0], ov[1], ov[2]);
    const n1 = normal(a, d, c), n2 = normal(d, b, c);
    if (n1[0] * no[0] + n1[1] * no[1] + n1[2] * no[2] <= 0 || n2[0] * no[0] + n2[1] * no[1] + n2[2] * no[2] <= 0) continue;
    // The new diagonal must not already exist (it would become non-manifold).
    if (edgeOwner.has(key(c, d)) || edgeOwner.has(key(d, c))) continue;
    idx.set([a, d, c], t * 3);
    idx.set([d, b, c], o * 3);
    touched[t] = 1;
    touched[o] = 1;
    flips++;
  }
  return { mesh: { positions: p, indices: idx }, flips };
}

export interface CleanResult {
  mesh: MeshData;
  /** Null when the part was changed; otherwise why it was not. */
  refusedHe: string | null;
  before: MeshQualityReport;
  after: MeshQualityReport;
  weldedVertices: number;
  flippedCaps: number;
  removedTriangles: number;
  volumeChangeMm3: number;
}

/**
 * Weld near-coincident vertices and flip cap triangles. The result replaces
 * the part only when the surface is at least as sound as before.
 */
export function cleanMeshQuality(mesh: MeshData, shortEdgeMm: number, sliverAspectRatio: number): CleanResult {
  const before = analyzeMeshQuality(mesh, shortEdgeMm, sliverAspectRatio);
  const topoBefore = analyzeTopology(mesh);
  const massBefore = massProperties(mesh);
  const unchanged = (refusedHe: string): CleanResult => ({
    mesh,
    refusedHe,
    before,
    after: before,
    weldedVertices: 0,
    flippedCaps: 0,
    removedTriangles: 0,
    volumeChangeMm3: 0,
  });
  if (before.degenerate.length + before.slivers.length + before.shortEdgeCount === 0) return unchanged("לא נמצא מה לנקות.");

  let work = before.shortEdgeCount > 0 ? weldMesh(mesh, shortEdgeMm) : mesh;
  let flips = 0;
  for (let pass = 0; pass < 4; pass++) {
    const r = flipCaps(work, sliverAspectRatio);
    work = r.mesh;
    flips += r.flips;
    if (r.flips === 0) break;
  }
  // Welding leaves triangles that repeat a vertex; they have no area and no
  // edge of their own, so dropping them cannot open the surface.
  const kept: number[] = [];
  for (let t = 0; t < work.indices.length; t += 3) {
    const a = work.indices[t], b = work.indices[t + 1], c = work.indices[t + 2];
    if (a !== b && b !== c && a !== c) kept.push(a, b, c);
  }
  const removedTriangles = (work.indices.length - kept.length) / 3;
  work = removeUnusedVertices({ positions: work.positions, indices: new Uint32Array(kept) }).mesh;

  const topoAfter = analyzeTopology(work);
  const massAfter = massProperties(work);
  const after = analyzeMeshQuality(work, shortEdgeMm, sliverAspectRatio);
  if (topoAfter.boundaryEdgeCount > topoBefore.boundaryEdgeCount) {
    return unchanged(`הניקוי פותח את המעטפת (${topoAfter.boundaryEdgeCount - topoBefore.boundaryEdgeCount} קצוות פתוחים חדשים).`);
  }
  if (topoAfter.nonManifoldEdgeCount > topoBefore.nonManifoldEdgeCount) {
    return unchanged(`איחוד הקודקודים סוגר חריץ צר מ-${shortEdgeMm} מ״מ ויוצר ${topoAfter.nonManifoldEdgeCount - topoBefore.nonManifoldEdgeCount} קצוות שמשותפים ליותר משתי פאות.`);
  }
  const dv = massAfter.volumeMm3 - massBefore.volumeMm3;
  if (Math.abs(dv) > Math.max(1e-3, massBefore.volumeMm3 * 1e-4)) {
    return unchanged(`הניקוי משנה את הנפח ב-${(dv / 1000).toFixed(3)} סמ״ק, יותר ממה שניקוי רשת אמור לשנות.`);
  }
  const left = after.degenerate.length + after.slivers.length + after.shortEdgeCount;
  const had = before.degenerate.length + before.slivers.length + before.shortEdgeCount;
  if (left >= had) return unchanged("הניקוי האוטומטי לא הצליח לשפר את הרשת בלי לפגוע בה. הפגמים האלה אינם חוסמים הדפסה.");
  return {
    mesh: work,
    refusedHe: null,
    before,
    after,
    weldedVertices: mesh.positions.length / 3 - work.positions.length / 3,
    flippedCaps: flips,
    removedTriangles,
    volumeChangeMm3: dv,
  };
}
