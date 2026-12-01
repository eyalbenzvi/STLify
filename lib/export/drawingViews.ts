/**
 * Orthographic views of a mesh as line work, for the customer drawing (F-29).
 *
 * A view shows the SILHOUETTE (edges between a face that looks at the viewer
 * and one that looks away) and the feature edges (the two faces meet at more
 * than 25°). Each edge is cut into short pieces and a piece is drawn only if
 * nothing lies between it and the viewer, so hidden lines are removed.
 *
 * Coordinates: the model is Z-up, millimetres. A view's 2D frame has x to
 * the right and y UP, with its origin at the lower-left of the view's own
 * bounding box, so `width` and `height` are the model's extents in that view.
 */

import { MeshBvh } from "@/lib/geometry/bvh";
import type { MeshData } from "@/lib/geometry/meshData";

export type ViewName = "front" | "top" | "right" | "iso";

export interface ViewLines {
  name: ViewName;
  /** x1, y1, x2, y2 per segment, mm. */
  segments: Float32Array;
  widthMm: number;
  heightMm: number;
}

type Vec = [number, number, number];

/** Into-the-scene direction, screen right and screen up of each view. */
const VIEW_AXES: Record<ViewName, { d: Vec; r: Vec; u: Vec }> = {
  // Looking along +Y: X to the right, Z up.
  front: { d: [0, 1, 0], r: [1, 0, 0], u: [0, 0, 1] },
  // Looking down: X to the right, Y up.
  top: { d: [0, 0, -1], r: [1, 0, 0], u: [0, 1, 0] },
  // From the right-hand side (+X), looking along -X: Y to the right, Z up.
  right: { d: [-1, 0, 0], r: [0, 1, 0], u: [0, 0, 1] },
  // Isometric from the front-right-top corner.
  iso: {
    d: [-1 / Math.sqrt(3), 1 / Math.sqrt(3), -1 / Math.sqrt(3)],
    r: [1 / Math.SQRT2, 1 / Math.SQRT2, 0],
    u: [-1 / Math.sqrt(6), 1 / Math.sqrt(6), 2 / Math.sqrt(6)],
  },
};

export interface ViewOptions {
  /** Edges whose faces meet at more than this are drawn (°). */
  featureAngleDeg: number;
  /** Upper bound on visibility tests per view. */
  maxSamples: number;
}

export const DEFAULT_VIEW_OPTIONS: ViewOptions = { featureAngleDeg: 25, maxSamples: 40_000 };

interface Prepared {
  mesh: MeshData;
  bvh: MeshBvh;
  normals: Float64Array;
  /** a, b, t1, t2 (t2 = -1 on an open edge) per edge. */
  edges: Int32Array;
  diagonal: number;
}

/** Shared per-mesh work for several views: adjacency, normals, BVH. */
export function prepareViews(mesh: MeshData): Prepared {
  const { positions: p, indices } = mesh;
  // Weld by position, so parts whose triangles do not share vertex indices
  // still have their edges paired.
  const weld = new Map<string, number>();
  const canonical = new Int32Array(p.length / 3);
  for (let i = 0; i < canonical.length; i++) {
    const key = `${Math.round(p[i * 3] * 1e4)},${Math.round(p[i * 3 + 1] * 1e4)},${Math.round(p[i * 3 + 2] * 1e4)}`;
    const found = weld.get(key);
    if (found === undefined) {
      weld.set(key, i);
      canonical[i] = i;
    } else canonical[i] = found;
  }
  const triangleCount = indices.length / 3;
  const normals = new Float64Array(triangleCount * 3);
  const edgeMap = new Map<number, number>();
  const edgeList: number[] = [];
  const vertexCount = canonical.length;
  let minX = Infinity, minY = Infinity, minZ = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let t = 0; t < triangleCount; t++) {
    const ia = indices[t * 3], ib = indices[t * 3 + 1], ic = indices[t * 3 + 2];
    const ax = p[ia * 3], ay = p[ia * 3 + 1], az = p[ia * 3 + 2];
    const ux = p[ib * 3] - ax, uy = p[ib * 3 + 1] - ay, uz = p[ib * 3 + 2] - az;
    const vx = p[ic * 3] - ax, vy = p[ic * 3 + 1] - ay, vz = p[ic * 3 + 2] - az;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const length = Math.hypot(nx, ny, nz);
    if (length < 1e-12) continue;
    normals[t * 3] = nx / length;
    normals[t * 3 + 1] = ny / length;
    normals[t * 3 + 2] = nz / length;
    for (const i of [ia, ib, ic]) {
      if (p[i * 3] < minX) minX = p[i * 3];
      if (p[i * 3] > maxX) maxX = p[i * 3];
      if (p[i * 3 + 1] < minY) minY = p[i * 3 + 1];
      if (p[i * 3 + 1] > maxY) maxY = p[i * 3 + 1];
      if (p[i * 3 + 2] < minZ) minZ = p[i * 3 + 2];
      if (p[i * 3 + 2] > maxZ) maxZ = p[i * 3 + 2];
    }
    const corners = [canonical[ia], canonical[ib], canonical[ic]];
    for (let k = 0; k < 3; k++) {
      const a = corners[k];
      const b = corners[(k + 1) % 3];
      if (a === b) continue;
      const key = a < b ? a * vertexCount + b : b * vertexCount + a;
      const slot = edgeMap.get(key);
      if (slot === undefined) {
        edgeMap.set(key, edgeList.length);
        edgeList.push(a, b, t, -1);
      } else if (edgeList[slot + 3] === -1) {
        edgeList[slot + 3] = t;
      }
    }
  }
  return {
    mesh,
    bvh: new MeshBvh(mesh),
    normals,
    edges: Int32Array.from(edgeList),
    diagonal: Math.hypot(maxX - minX, maxY - minY, maxZ - minZ) || 1,
  };
}

/** The visible silhouette and feature edges of one view. */
export function computeViewLines(prepared: Prepared, name: ViewName, options: ViewOptions = DEFAULT_VIEW_OPTIONS): ViewLines {
  const { mesh, bvh, normals, edges, diagonal } = prepared;
  const p = mesh.positions;
  const { d, r, u } = VIEW_AXES[name];
  const cosFeature = Math.cos((options.featureAngleDeg * Math.PI) / 180);
  const toViewer = { x: -d[0], y: -d[1], z: -d[2] };

  // View bounding box, from every vertex.
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < p.length; i += 3) {
    const x = p[i] * r[0] + p[i + 1] * r[1] + p[i + 2] * r[2];
    const y = p[i] * u[0] + p[i + 1] * u[1] + p[i + 2] * u[2];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }

  // 1. Which edges are drawn at all, and their total length.
  const drawn: number[] = [];
  let totalLength = 0;
  for (let e = 0; e < edges.length; e += 4) {
    const t1 = edges[e + 2];
    const t2 = edges[e + 3];
    const facing1 = normals[t1 * 3] * toViewer.x + normals[t1 * 3 + 1] * toViewer.y + normals[t1 * 3 + 2] * toViewer.z > 1e-9;
    let keep: boolean;
    if (t2 < 0) keep = true;
    else {
      const facing2 = normals[t2 * 3] * toViewer.x + normals[t2 * 3 + 1] * toViewer.y + normals[t2 * 3 + 2] * toViewer.z > 1e-9;
      if (facing1 !== facing2) keep = true;
      else if (!facing1) keep = false;
      else {
        const cos = normals[t1 * 3] * normals[t2 * 3] + normals[t1 * 3 + 1] * normals[t2 * 3 + 1] + normals[t1 * 3 + 2] * normals[t2 * 3 + 2];
        keep = cos < cosFeature;
      }
    }
    if (!keep) continue;
    const a = edges[e] * 3;
    const b = edges[e + 1] * 3;
    totalLength += Math.hypot(p[b] - p[a], p[b + 1] - p[a + 1], p[b + 2] - p[a + 2]);
    drawn.push(e);
  }

  // 2. Cut into pieces and keep the ones the viewer can see.
  const piece = Math.max(diagonal / 150, totalLength / options.maxSamples);
  const lift = diagonal * 2e-4;
  const out: number[] = [];
  for (const e of drawn) {
    const a = edges[e] * 3;
    const b = edges[e + 1] * 3;
    const t1 = edges[e + 2];
    const t2 = edges[e + 3];
    const ex = p[b] - p[a], ey = p[b + 1] - p[a + 1], ez = p[b + 2] - p[a + 2];
    const length = Math.hypot(ex, ey, ez);
    if (length < 1e-9) continue;
    // Lift the test point off the surface: outwards along the adjacent
    // normals and towards the viewer, so the edge's own faces do not hide it.
    let nx = normals[t1 * 3], ny = normals[t1 * 3 + 1], nz = normals[t1 * 3 + 2];
    if (t2 >= 0) {
      nx += normals[t2 * 3];
      ny += normals[t2 * 3 + 1];
      nz += normals[t2 * 3 + 2];
    }
    const nl = Math.hypot(nx, ny, nz) || 1;
    const ox = (nx / nl) * lift + toViewer.x * lift;
    const oy = (ny / nl) * lift + toViewer.y * lift;
    const oz = (nz / nl) * lift + toViewer.z * lift;
    const count = Math.max(1, Math.ceil(length / piece));
    let runStart = -1;
    const flush = (end: number) => {
      if (runStart < 0) return;
      const s = runStart / count;
      const f = end / count;
      const x1 = p[a] + ex * s, y1 = p[a + 1] + ey * s, z1 = p[a + 2] + ez * s;
      const x2 = p[a] + ex * f, y2 = p[a + 1] + ey * f, z2 = p[a + 2] + ez * f;
      const sx1 = x1 * r[0] + y1 * r[1] + z1 * r[2] - minX;
      const sy1 = x1 * u[0] + y1 * u[1] + z1 * u[2] - minY;
      const sx2 = x2 * r[0] + y2 * r[1] + z2 * r[2] - minX;
      const sy2 = x2 * u[0] + y2 * u[1] + z2 * u[2] - minY;
      // An edge seen end-on is a dot, not a line.
      if (Math.hypot(sx2 - sx1, sy2 - sy1) > 1e-6) out.push(sx1, sy1, sx2, sy2);
      runStart = -1;
    };
    for (let i = 0; i < count; i++) {
      const m = (i + 0.5) / count;
      const hit = bvh.raycastClosest({ x: p[a] + ex * m + ox, y: p[a + 1] + ey * m + oy, z: p[a + 2] + ez * m + oz }, toViewer);
      if (hit) flush(i);
      else if (runStart < 0) runStart = i;
    }
    flush(count);
  }
  return { name, segments: Float32Array.from(out), widthMm: maxX - minX, heightMm: maxY - minY };
}
