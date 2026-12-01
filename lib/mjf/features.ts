/**
 * Feature recognition on a raw triangle mesh: flat faces, round holes, round
 * pins and small raised / sunken details.
 *
 * A mesh has no face identities, so everything here is rebuilt from geometry:
 *  - a FLAT FACE is a set of edge-connected triangles on one plane;
 *  - a ROUND RIM is a closed loop of sharp edges whose vertices lie on a
 *    circle. Which way the wall next to it faces tells a hole from a pin.
 *
 * The recognisers are deliberately conservative: a shape that is not clearly
 * a hole or a pin is not reported. Coarse polygons (fewer than 10 sides),
 * rims cut by another edge and features on curved faces are not recognised.
 * The design-rule checks, the measurement tools, the label placer and the
 * texture tool all read the same recognisers, so they agree with each other.
 */

import type { MeshBvh } from "@/lib/geometry/bvh";
import type { MeshData } from "@/lib/geometry/meshData";

export type V3 = [number, number, number];

export interface MeshAdjacency {
  /** Unit normal per triangle (zero for a degenerate triangle). */
  normals: Float32Array;
  /** Area per triangle, mm². */
  areas: Float32Array;
  /**
   * Neighbour across each edge (edge e of triangle t joins its vertices e and
   * e+1), or -1 at a boundary or a non-manifold edge.
   */
  neighbors: Int32Array;
}

export function buildAdjacency(mesh: MeshData): MeshAdjacency {
  const p = mesh.positions;
  const idx = mesh.indices;
  const n = idx.length / 3;
  const normals = new Float32Array(n * 3);
  const areas = new Float32Array(n);
  const neighbors = new Int32Array(n * 3).fill(-1);
  const vertexCount = p.length / 3;
  const open = new Map<number, number>();
  const dead = new Set<number>();
  for (let t = 0; t < n; t++) {
    const a = idx[t * 3] * 3, b = idx[t * 3 + 1] * 3, c = idx[t * 3 + 2] * 3;
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    areas[t] = len / 2;
    if (len > 1e-20) {
      normals[t * 3] = nx / len;
      normals[t * 3 + 1] = ny / len;
      normals[t * 3 + 2] = nz / len;
    }
    for (let e = 0; e < 3; e++) {
      const v0 = idx[t * 3 + e], v1 = idx[t * 3 + ((e + 1) % 3)];
      if (v0 === v1) continue;
      const key = v0 < v1 ? v0 * vertexCount + v1 : v1 * vertexCount + v0;
      if (dead.has(key)) continue;
      const other = open.get(key);
      if (other === undefined) open.set(key, t * 3 + e);
      else if (other >= 0) {
        neighbors[t * 3 + e] = Math.floor(other / 3);
        neighbors[other] = t;
        open.set(key, -1 - other);
      } else {
        // A third triangle on the edge: not a surface here. Unlink it.
        const first = -1 - other;
        const second = neighbors[first];
        for (let q = 0; q < 3; q++) if (neighbors[second * 3 + q] === Math.floor(first / 3)) neighbors[second * 3 + q] = -1;
        neighbors[first] = -1;
        dead.add(key);
      }
    }
  }
  return { normals, areas, neighbors };
}

export interface PlanarRegion {
  id: number;
  normal: V3;
  /** Plane offset: normal · point, mm. */
  offset: number;
  areaMm2: number;
  centroid: V3;
  triangles: number[];
}

export interface PlanarRegions {
  /** Region id per triangle (-1 for a degenerate triangle). */
  regionOf: Int32Array;
  regions: PlanarRegion[];
}

/**
 * Group edge-connected coplanar triangles. Every triangle is compared with
 * the SEED of its region (normal within `angleTolDeg`, vertices within
 * `distTolMm` of the seed plane), so a gently curved surface cannot be
 * walked along and reported as one flat face.
 */
export function planarRegions(mesh: MeshData, adj: MeshAdjacency, angleTolDeg = 1, distTolMm = 0.02): PlanarRegions {
  const p = mesh.positions;
  const idx = mesh.indices;
  const n = idx.length / 3;
  const regionOf = new Int32Array(n).fill(-1);
  const regions: PlanarRegion[] = [];
  const order = Array.from({ length: n }, (_, t) => t).sort((a, b) => adj.areas[b] - adj.areas[a]);
  const cosTol = Math.cos((angleTolDeg * Math.PI) / 180);
  const stack: number[] = [];
  for (const seed of order) {
    if (regionOf[seed] !== -1 || adj.areas[seed] <= 0) continue;
    const nx = adj.normals[seed * 3], ny = adj.normals[seed * 3 + 1], nz = adj.normals[seed * 3 + 2];
    const a0 = idx[seed * 3] * 3;
    const offset = nx * p[a0] + ny * p[a0 + 1] + nz * p[a0 + 2];
    const id = regions.length;
    const triangles: number[] = [];
    let area = 0, cx = 0, cy = 0, cz = 0;
    regionOf[seed] = id;
    stack.push(seed);
    while (stack.length > 0) {
      const t = stack.pop() as number;
      triangles.push(t);
      const w = adj.areas[t];
      area += w;
      for (let v = 0; v < 3; v++) {
        const q = idx[t * 3 + v] * 3;
        cx += (p[q] * w) / 3;
        cy += (p[q + 1] * w) / 3;
        cz += (p[q + 2] * w) / 3;
      }
      for (let e = 0; e < 3; e++) {
        const o = adj.neighbors[t * 3 + e];
        if (o < 0 || regionOf[o] !== -1 || adj.areas[o] <= 0) continue;
        if (adj.normals[o * 3] * nx + adj.normals[o * 3 + 1] * ny + adj.normals[o * 3 + 2] * nz < cosTol) continue;
        let onPlane = true;
        for (let v = 0; v < 3 && onPlane; v++) {
          const q = idx[o * 3 + v] * 3;
          if (Math.abs(nx * p[q] + ny * p[q + 1] + nz * p[q + 2] - offset) > distTolMm) onPlane = false;
        }
        if (!onPlane) continue;
        regionOf[o] = id;
        stack.push(o);
      }
    }
    regions.push({ id, normal: [nx, ny, nz], offset, areaMm2: area, centroid: [cx / area, cy / area, cz / area], triangles });
  }
  return { regionOf, regions };
}

/** Least-squares circle through 2D points (Kåsa). */
export function fitCircle2d(points: [number, number][]): { cx: number; cy: number; r: number; maxResidual: number } | null {
  const n = points.length;
  if (n < 3) return null;
  let mx = 0, my = 0;
  for (const [x, y] of points) {
    mx += x;
    my += y;
  }
  mx /= n;
  my /= n;
  let suu = 0, suv = 0, svv = 0, suuu = 0, svvv = 0, suvv = 0, svuu = 0;
  for (const [x, y] of points) {
    const u = x - mx, v = y - my;
    suu += u * u;
    suv += u * v;
    svv += v * v;
    suuu += u * u * u;
    svvv += v * v * v;
    suvv += u * v * v;
    svuu += v * u * u;
  }
  const det = suu * svv - suv * suv;
  if (Math.abs(det) < 1e-18) return null;
  const rhs1 = (suuu + suvv) / 2, rhs2 = (svvv + svuu) / 2;
  const uc = (rhs1 * svv - rhs2 * suv) / det;
  const vc = (rhs2 * suu - rhs1 * suv) / det;
  const r = Math.sqrt(uc * uc + vc * vc + (suu + svv) / n);
  let maxResidual = 0;
  for (const [x, y] of points) {
    const d = Math.abs(Math.hypot(x - mx - uc, y - my - vc) - r);
    if (d > maxResidual) maxResidual = d;
  }
  return { cx: mx + uc, cy: my + vc, r, maxResidual };
}

/** Two unit vectors spanning the plane with this normal. */
export function planeBasis(n: V3): { u: V3; v: V3 } {
  const ref: V3 = Math.abs(n[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  let ux = ref[1] * n[2] - ref[2] * n[1], uy = ref[2] * n[0] - ref[0] * n[2], uz = ref[0] * n[1] - ref[1] * n[0];
  const len = Math.hypot(ux, uy, uz);
  ux /= len;
  uy /= len;
  uz /= len;
  return { u: [ux, uy, uz], v: [n[1] * uz - n[2] * uy, n[2] * ux - n[0] * uz, n[0] * uy - n[1] * ux] };
}

export interface CircularRim {
  kind: "hole" | "boss";
  center: V3;
  /** Unit axis pointing from the rim INTO the feature (along its wall). */
  axisIn: V3;
  /** Radius of the circle fitted through the rim's vertices, mm. */
  radiusMm: number;
  /**
   * Radius of the largest circle inside the rim polygon, mm. A faceted hole
   * passes a pin of THIS size, not of the fitted size.
   */
  inscribedRadiusMm: number;
  /** Largest distance of a rim vertex from the fitted circle, mm. */
  residualMm: number;
  /** How far the wall runs along the axis, mm. */
  depthMm: number;
  /** Hole only: true when it has a bottom. */
  blind: boolean;
  vertexCount: number;
  /** Triangles of the wall (for marking on the part). */
  wallTriangles: number[];
  /** Vertex indices of the rim loop, in order. */
  loop: number[];
}

export interface RimOptions {
  /** Edges whose faces meet at more than this are "sharp", degrees. */
  sharpAngleDeg?: number;
  /** Rims with fewer vertices than this are not treated as round. */
  minVertices?: number;
  /** Allowed out-of-round, as a fraction of the radius (with a 0.03 mm floor). */
  roundnessTol?: number;
}

/**
 * Closed loops of sharp edges that lie on a circle, classified as hole or
 * boss rims and merged so that one hole (or pin) is reported once however
 * many rims it has.
 */
export function findCircularRims(mesh: MeshData, adj: MeshAdjacency, bvh: MeshBvh | null, options: RimOptions = {}): CircularRim[] {
  const p = mesh.positions;
  const idx = mesh.indices;
  const n = idx.length / 3;
  const cosSharp = Math.cos(((options.sharpAngleDeg ?? 40) * Math.PI) / 180);
  const minVertices = options.minVertices ?? 10;
  const roundTol = options.roundnessTol ?? 0.03;

  // Sharp edges, each with its two triangles.
  const sharpAt = new Map<number, { to: number; t0: number; t1: number }[]>();
  const add = (from: number, to: number, t0: number, t1: number): void => {
    let list = sharpAt.get(from);
    if (!list) sharpAt.set(from, (list = []));
    list.push({ to, t0, t1 });
  };
  for (let t = 0; t < n; t++) {
    if (adj.areas[t] <= 0) continue;
    for (let e = 0; e < 3; e++) {
      const o = adj.neighbors[t * 3 + e];
      if (o <= t || adj.areas[o] <= 0) continue;
      const dot = adj.normals[t * 3] * adj.normals[o * 3] + adj.normals[t * 3 + 1] * adj.normals[o * 3 + 1] + adj.normals[t * 3 + 2] * adj.normals[o * 3 + 2];
      if (dot >= cosSharp) continue;
      const v0 = idx[t * 3 + e], v1 = idx[t * 3 + ((e + 1) % 3)];
      add(v0, v1, t, o);
      add(v1, v0, t, o);
    }
  }

  const visited = new Set<number>();
  const rims: CircularRim[] = [];
  for (const [start, edges] of sharpAt) {
    if (visited.has(start) || edges.length !== 2) continue;
    // Walk the loop; every vertex on it must have exactly two sharp edges.
    const loop: number[] = [start];
    const loopEdges: { t0: number; t1: number }[] = [];
    let prev = -1, cur = start, closed = false;
    for (let guard = 0; guard < 100_000; guard++) {
      const list = sharpAt.get(cur);
      if (!list || list.length !== 2) break;
      const next = list[0].to !== prev ? list[0] : list[1];
      loopEdges.push({ t0: next.t0, t1: next.t1 });
      if (next.to === start) {
        closed = true;
        break;
      }
      if (visited.has(next.to)) break;
      visited.add(next.to);
      loop.push(next.to);
      prev = cur;
      cur = next.to;
    }
    visited.add(start);
    if (!closed || loop.length < minVertices) continue;

    // Plane of the loop (Newell) and its centroid.
    let nx = 0, ny = 0, nz = 0, cx = 0, cy = 0, cz = 0;
    for (let i = 0; i < loop.length; i++) {
      const a = loop[i] * 3, b = loop[(i + 1) % loop.length] * 3;
      nx += (p[a + 1] - p[b + 1]) * (p[a + 2] + p[b + 2]);
      ny += (p[a + 2] - p[b + 2]) * (p[a] + p[b]);
      nz += (p[a] - p[b]) * (p[a + 1] + p[b + 1]);
      cx += p[a];
      cy += p[a + 1];
      cz += p[a + 2];
    }
    const nl = Math.hypot(nx, ny, nz);
    if (nl < 1e-12) continue;
    const axis: V3 = [nx / nl, ny / nl, nz / nl];
    cx /= loop.length;
    cy /= loop.length;
    cz /= loop.length;
    const { u, v } = planeBasis(axis);
    const pts: [number, number][] = [];
    let offPlane = 0;
    for (const vi of loop) {
      const dx = p[vi * 3] - cx, dy = p[vi * 3 + 1] - cy, dz = p[vi * 3 + 2] - cz;
      pts.push([dx * u[0] + dy * u[1] + dz * u[2], dx * v[0] + dy * v[1] + dz * v[2]]);
      offPlane = Math.max(offPlane, Math.abs(dx * axis[0] + dy * axis[1] + dz * axis[2]));
    }
    const fit = fitCircle2d(pts);
    if (!fit || !(fit.r > 1e-4)) continue;
    const tol = Math.max(0.03, fit.r * roundTol);
    if (fit.maxResidual > tol || offPlane > tol) continue;
    // The loop must go ONCE around the centre (a wavy closed curve that
    // happens to sit near a circle is not a rim).
    let turn = 0;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      const a0 = Math.atan2(a[1] - fit.cy, a[0] - fit.cx), a1 = Math.atan2(b[1] - fit.cy, b[0] - fit.cx);
      let d = a1 - a0;
      while (d > Math.PI) d -= 2 * Math.PI;
      while (d < -Math.PI) d += 2 * Math.PI;
      turn += d;
    }
    if (Math.abs(Math.abs(turn) - 2 * Math.PI) > 0.5) continue;
    const center: V3 = [cx + u[0] * fit.cx + v[0] * fit.cy, cy + u[1] * fit.cx + v[1] * fit.cy, cz + u[2] * fit.cx + v[2] * fit.cy];
    let inscribed = Infinity;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      const ex = b[0] - a[0], ey = b[1] - a[1];
      const el = Math.hypot(ex, ey);
      if (el < 1e-12) continue;
      inscribed = Math.min(inscribed, Math.abs((a[0] - fit.cx) * ey - (a[1] - fit.cy) * ex) / el);
    }

    // The wall is the neighbour that stands more upright against the loop's
    // plane. Its normal looks at the axis (hole) or away from it (boss).
    let inward = 0, outward = 0, along = 0;
    const wall: number[] = [];
    for (let i = 0; i < loopEdges.length; i++) {
      const { t0, t1 } = loopEdges[i];
      const d0 = Math.abs(adj.normals[t0 * 3] * axis[0] + adj.normals[t0 * 3 + 1] * axis[1] + adj.normals[t0 * 3 + 2] * axis[2]);
      const d1 = Math.abs(adj.normals[t1 * 3] * axis[0] + adj.normals[t1 * 3 + 1] * axis[1] + adj.normals[t1 * 3 + 2] * axis[2]);
      const w = d0 <= d1 ? t0 : t1;
      if (Math.min(d0, d1) > 0.8) continue;
      wall.push(w);
      let mx = 0, my = 0, mz = 0;
      for (let q = 0; q < 3; q++) {
        const vi = idx[w * 3 + q] * 3;
        mx += p[vi] / 3;
        my += p[vi + 1] / 3;
        mz += p[vi + 2] / 3;
      }
      const rx = mx - center[0], ry = my - center[1], rz = mz - center[2];
      const h = rx * axis[0] + ry * axis[1] + rz * axis[2];
      along += h;
      const radial = (rx - h * axis[0]) * adj.normals[w * 3] + (ry - h * axis[1]) * adj.normals[w * 3 + 1] + (rz - h * axis[2]) * adj.normals[w * 3 + 2];
      if (radial < 0) inward++;
      else outward++;
    }
    if (wall.length < loopEdges.length * 0.8) continue;
    const kind = inward >= wall.length * 0.8 ? "hole" : outward >= wall.length * 0.8 ? "boss" : null;
    if (!kind) continue;
    const sign = along >= 0 ? 1 : -1;
    const axisIn: V3 = [axis[0] * sign, axis[1] * sign, axis[2] * sign];

    // Follow the wall across smooth edges to find how far it runs.
    const seen = new Set<number>(wall);
    const queue = [...wall];
    let depth = 0;
    const rLo = fit.r * 0.8, rHi = fit.r * 1.2 + 0.05;
    while (queue.length > 0) {
      const t = queue.pop() as number;
      for (let q = 0; q < 3; q++) {
        const vi = idx[t * 3 + q] * 3;
        const h = (p[vi] - center[0]) * axisIn[0] + (p[vi + 1] - center[1]) * axisIn[1] + (p[vi + 2] - center[2]) * axisIn[2];
        if (h > depth) depth = h;
      }
      for (let e = 0; e < 3; e++) {
        const o = adj.neighbors[t * 3 + e];
        if (o < 0 || seen.has(o) || adj.areas[o] <= 0) continue;
        const na = Math.abs(adj.normals[o * 3] * axis[0] + adj.normals[o * 3 + 1] * axis[1] + adj.normals[o * 3 + 2] * axis[2]);
        if (na > 0.35) continue;
        let ok = true;
        for (let q = 0; q < 3 && ok; q++) {
          const vi = idx[o * 3 + q] * 3;
          const rx = p[vi] - center[0], ry = p[vi + 1] - center[1], rz = p[vi + 2] - center[2];
          const h = rx * axis[0] + ry * axis[1] + rz * axis[2];
          const rad = Math.hypot(rx - h * axis[0], ry - h * axis[1], rz - h * axis[2]);
          if (rad < rLo || rad > rHi) ok = false;
        }
        if (!ok) continue;
        seen.add(o);
        queue.push(o);
      }
    }

    let blind = false;
    if (kind === "hole" && bvh) {
      const eps = Math.min(0.01, fit.r * 0.05);
      const hit = bvh.raycastClosest(
        { x: center[0] + axisIn[0] * eps, y: center[1] + axisIn[1] * eps, z: center[2] + axisIn[2] * eps },
        { x: axisIn[0], y: axisIn[1], z: axisIn[2] }
      );
      // A drill point or a rounded bottom sits up to about one radius below
      // the end of the straight wall.
      if (hit && hit.distance <= depth + fit.r * 1.2 + 0.05) {
        blind = true;
        depth = Math.max(depth, hit.distance);
      } else {
        // This may be the rim at the FLOOR of a blind hole: then the floor is
        // right behind the rim's centre. Report the hole from its mouth.
        const back = bvh.raycastClosest(
          { x: center[0] + axisIn[0] * eps, y: center[1] + axisIn[1] * eps, z: center[2] + axisIn[2] * eps },
          { x: -axisIn[0], y: -axisIn[1], z: -axisIn[2] }
        );
        if (back && back.distance <= eps * 3) {
          blind = true;
          for (let q = 0; q < 3; q++) {
            center[q] += axisIn[q] * depth;
            axisIn[q] = -axisIn[q];
          }
        }
      }
    }
    rims.push({
      kind,
      center,
      axisIn,
      radiusMm: fit.r,
      inscribedRadiusMm: Number.isFinite(inscribed) ? inscribed : fit.r,
      residualMm: fit.maxResidual,
      depthMm: depth,
      blind,
      vertexCount: loop.length,
      wallTriangles: [...seen],
      loop,
    });
  }

  // One feature, several rims (both mouths of a through hole, the tip and
  // the root of a pin): keep the rim with the longest wall.
  rims.sort((a, b) => b.depthMm - a.depthMm);
  const kept: CircularRim[] = [];
  for (const r of rims) {
    const same = kept.some((k) => {
      if (k.kind !== r.kind) return false;
      const tol = Math.max(0.05, k.radiusMm * 0.05);
      if (Math.abs(k.radiusMm - r.radiusMm) > tol) return false;
      if (Math.abs(k.axisIn[0] * r.axisIn[0] + k.axisIn[1] * r.axisIn[1] + k.axisIn[2] * r.axisIn[2]) < 0.999) return false;
      const dx = r.center[0] - k.center[0], dy = r.center[1] - k.center[1], dz = r.center[2] - k.center[2];
      const h = dx * k.axisIn[0] + dy * k.axisIn[1] + dz * k.axisIn[2];
      const off = Math.hypot(dx - h * k.axisIn[0], dy - h * k.axisIn[1], dz - h * k.axisIn[2]);
      return off <= tol && h >= -tol && h <= k.depthMm + tol;
    });
    if (!same) kept.push(r);
  }
  return kept;
}

export interface SmallDetail {
  /** Height (raised) or depth (sunken) against the face around it, mm. */
  heightMm: number;
  raised: boolean;
  center: V3;
  triangles: number[];
}

/**
 * Small flat details that stand above or sit below a larger parallel face by
 * less than `maxHeightMm` — engraved or embossed text and logos. Found as a
 * flat region whose whole outline is joined, through walls, to a larger
 * parallel flat region around it.
 */
export function findSmallDetails(mesh: MeshData, adj: MeshAdjacency, planes: PlanarRegions, maxHeightMm: number): SmallDetail[] {
  const { regionOf, regions } = planes;
  const out: SmallDetail[] = [];
  // Region adjacency across non-coplanar edges.
  const borders = new Map<number, Set<number>>();
  const n = mesh.indices.length / 3;
  for (let t = 0; t < n; t++) {
    const a = regionOf[t];
    if (a < 0) continue;
    for (let e = 0; e < 3; e++) {
      const o = adj.neighbors[t * 3 + e];
      if (o < 0) continue;
      const b = regionOf[o];
      if (b < 0 || b === a) continue;
      let set = borders.get(a);
      if (!set) borders.set(a, (set = new Set()));
      set.add(b);
    }
  }
  for (const r of regions) {
    // A detail is small; a large step is part of the design, not lettering.
    if (r.areaMm2 < 0.01 || r.areaMm2 > 150) continue;
    const walls = borders.get(r.id);
    if (!walls) continue;
    let best: { h: number; raised: boolean; offset: number } | null = null;
    // Lettering is an ISLAND or a POCKET: all the way round, its outline
    // meets a wall. A step at the edge of a part, a shoulder or one facet of
    // a turned groove also lies under 1 mm from a parallel face, but part of
    // its outline runs on into another face — that is the design, not a
    // detail the blasting will erase.
    let enclosed = true;
    for (const w of walls) {
      const wr = regions[w];
      const wd = wr.normal[0] * r.normal[0] + wr.normal[1] * r.normal[1] + wr.normal[2] * r.normal[2];
      // A wall stands roughly square to the detail's face.
      if (Math.abs(wd) > 0.2) {
        enclosed = false;
        break;
      }
      for (const b of borders.get(w) ?? []) {
        if (b === r.id) continue;
        const base = regions[b];
        if (base.areaMm2 < r.areaMm2 * 3 || base.areaMm2 < 4) continue;
        const dot = base.normal[0] * r.normal[0] + base.normal[1] * r.normal[1] + base.normal[2] * r.normal[2];
        if (dot < 0.9999) continue;
        const h = r.offset - base.offset;
        // Steps under 0.1 mm are tessellation, not a designed detail.
        if (Math.abs(h) < 0.1 || Math.abs(h) >= maxHeightMm - 1e-6) continue;
        if (!best || Math.abs(h) < Math.abs(best.h)) best = { h, raised: h > 0, offset: base.offset };
      }
    }
    if (!enclosed || !best) continue;
    // ...and every one of those walls ends on the level of the face around
    // the detail (the middle of an "O" is a second face on that same level).
    const level = best.offset;
    const square = (id: number): boolean => {
      const f = regions[id];
      return Math.abs(f.normal[0] * r.normal[0] + f.normal[1] * r.normal[1] + f.normal[2] * r.normal[2]) <= 0.2;
    };
    const onLevel = (id: number): boolean => {
      const f = regions[id];
      return f.normal[0] * r.normal[0] + f.normal[1] * r.normal[1] + f.normal[2] * r.normal[2] >= 0.9999 && Math.abs(f.offset - level) <= 0.05;
    };
    // A wall round a curved letter is a strip of triangles that are not
    // exactly coplanar in pairs, so the level may be one wall triangle away.
    const reaches = (w: number): boolean => {
      for (const b of borders.get(w) ?? []) {
        if (b === r.id) continue;
        if (onLevel(b)) return true;
        if (!square(b)) continue;
        for (const c of borders.get(b) ?? []) if (c !== r.id && onLevel(c)) return true;
      }
      return false;
    };
    // ...and is no taller than the detail: the side of the whole part also
    // stands square to a step at its edge, and also touches the face above.
    const tall = (w: number): boolean => {
      let lo = Infinity, hi = -Infinity;
      for (const t of regions[w].triangles) {
        for (let v = 0; v < 3; v++) {
          const q = mesh.indices[t * 3 + v] * 3;
          const d = r.normal[0] * mesh.positions[q] + r.normal[1] * mesh.positions[q + 1] + r.normal[2] * mesh.positions[q + 2];
          if (d < lo) lo = d;
          if (d > hi) hi = d;
        }
      }
      return hi - lo > Math.abs(r.offset - level) + 0.05;
    };
    for (const w of walls) {
      if (tall(w) || !reaches(w)) {
        enclosed = false;
        break;
      }
    }
    if (!enclosed) continue;
    if (best) out.push({ heightMm: Math.abs(best.h), raised: best.raised, center: r.centroid, triangles: r.triangles });
  }
  return out;
}
