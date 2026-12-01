/**
 * Measurements on a part (F-16), by use rather than by geometry: distance
 * between faces, point to plane, hole diameter, hole centre to centre, angle
 * between faces, wall thickness at a point, and a free two-point distance.
 *
 * Everything is measured on the ORIGINAL mesh. A face is the flat region
 * around the picked triangle; a hole is a recognised round rim (./features).
 * A faceted hole reports two diameters: the circle fitted through its
 * vertices and the largest circle inside the polygon — the pin that passes.
 */

import { MeshBvh } from "@/lib/geometry/bvh";
import type { MeshData } from "@/lib/geometry/meshData";
import { buildAdjacency, findCircularRims, planarRegions, type CircularRim, type MeshAdjacency, type PlanarRegions, type V3 } from "./features";

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface PickedFace {
  normal: V3;
  /** normal · point, mm. */
  offset: number;
  areaMm2: number;
  /** Vertices of the flat region (capped), for shortest-distance measurements. */
  points: V3[];
  at: Vec3;
}

export class MeasureContext {
  readonly bvh: MeshBvh;
  private adj: MeshAdjacency | null = null;
  private planes: PlanarRegions | null = null;
  private rims: CircularRim[] | null = null;

  constructor(readonly mesh: MeshData) {
    this.bvh = new MeshBvh(mesh);
  }

  private adjacency(): MeshAdjacency {
    return (this.adj ??= buildAdjacency(this.mesh));
  }

  /** The flat face under a picked point. */
  faceAt(point: Vec3): PickedFace | null {
    const hit = this.bvh.closestPoint(point);
    if (!hit) return null;
    const planes = (this.planes ??= planarRegions(this.mesh, this.adjacency()));
    const id = planes.regionOf[hit.triangleIndex];
    if (id < 0) return null;
    const region = planes.regions[id];
    const seen = new Set<number>();
    const points: V3[] = [];
    for (const t of region.triangles) {
      for (let q = 0; q < 3 && points.length < 600; q++) {
        const v = this.mesh.indices[t * 3 + q];
        if (seen.has(v)) continue;
        seen.add(v);
        points.push([this.mesh.positions[v * 3], this.mesh.positions[v * 3 + 1], this.mesh.positions[v * 3 + 2]]);
      }
    }
    return { normal: region.normal, offset: region.offset, areaMm2: region.areaMm2, points, at: point };
  }

  /** The round hole whose wall or rim the point lies on. */
  holeAt(point: Vec3): CircularRim | null {
    const rims = (this.rims ??= findCircularRims(this.mesh, this.adjacency(), this.bvh));
    let best: CircularRim | null = null;
    let bestErr = Infinity;
    for (const r of rims) {
      if (r.kind !== "hole") continue;
      const dx = point.x - r.center[0], dy = point.y - r.center[1], dz = point.z - r.center[2];
      const along = dx * r.axisIn[0] + dy * r.axisIn[1] + dz * r.axisIn[2];
      const radial = Math.hypot(dx - along * r.axisIn[0], dy - along * r.axisIn[1], dz - along * r.axisIn[2]);
      const slack = Math.max(0.3, r.radiusMm * 0.25);
      if (along < -slack || along > r.depthMm + slack) continue;
      const err = Math.abs(radial - r.radiusMm);
      if (err <= slack && err < bestErr) {
        best = r;
        bestErr = err;
      }
    }
    return best;
  }

  /** Thickness of the material behind a surface point, mm. */
  wallAt(point: Vec3, normal: Vec3): number | null {
    const eps = 1e-3;
    const hit = this.bvh.raycastClosest(
      { x: point.x - normal.x * eps, y: point.y - normal.y * eps, z: point.z - normal.z * eps },
      { x: -normal.x, y: -normal.y, z: -normal.z }
    );
    return hit ? hit.distance + eps : null;
  }
}

const dot = (a: V3, b: V3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** Angle between two planes, 0–90°. */
export function angleBetweenFacesDeg(a: PickedFace, b: PickedFace): number {
  return (Math.acos(Math.min(1, Math.abs(dot(a.normal, b.normal)))) * 180) / Math.PI;
}

export interface FaceDistance {
  distanceMm: number;
  parallel: boolean;
  /** Angle between the faces when they are not parallel, degrees. */
  angleDeg: number;
  from: Vec3;
  to: Vec3;
}

/**
 * Distance between two faces. Parallel faces (within 0.5°): the distance
 * between their planes. Otherwise the shortest distance between the two
 * flat regions' vertices and the other face's plane region.
 */
export function faceToFace(a: PickedFace, b: PickedFace): FaceDistance {
  const angleDeg = angleBetweenFacesDeg(a, b);
  if (angleDeg < 0.5) {
    const sign = dot(a.normal, b.normal) >= 0 ? 1 : -1;
    const d = Math.abs(a.offset - sign * b.offset);
    const n = a.normal;
    // From the first pick straight across to the other plane.
    const k = (sign * b.offset - a.offset) ;
    return { distanceMm: d, parallel: true, angleDeg, from: a.at, to: { x: a.at.x + n[0] * k, y: a.at.y + n[1] * k, z: a.at.z + n[2] * k } };
  }
  let best = Infinity;
  let from: V3 = a.points[0], to: V3 = b.points[0];
  for (const p of a.points) {
    for (const q of b.points) {
      const d = Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
      if (d < best) {
        best = d;
        from = p;
        to = q;
      }
    }
  }
  return { distanceMm: best, parallel: false, angleDeg, from: { x: from[0], y: from[1], z: from[2] }, to: { x: to[0], y: to[1], z: to[2] } };
}

/** Distance from a point to the plane of a face, mm, with its foot on the plane. */
export function pointToPlane(point: Vec3, face: PickedFace): { distanceMm: number; foot: Vec3 } {
  const s = face.normal[0] * point.x + face.normal[1] * point.y + face.normal[2] * point.z - face.offset;
  return { distanceMm: Math.abs(s), foot: { x: point.x - face.normal[0] * s, y: point.y - face.normal[1] * s, z: point.z - face.normal[2] * s } };
}

/** Distance between the axes of two holes (parallel axes), or between their centres. */
export function centerToCenter(a: CircularRim, b: CircularRim): { distanceMm: number; parallelAxes: boolean } {
  const d: V3 = [b.center[0] - a.center[0], b.center[1] - a.center[1], b.center[2] - a.center[2]];
  const parallelAxes = Math.abs(dot(a.axisIn, b.axisIn)) > 0.9999;
  if (!parallelAxes) return { distanceMm: Math.hypot(d[0], d[1], d[2]), parallelAxes };
  const along = dot(d, a.axisIn);
  return { distanceMm: Math.hypot(d[0] - along * a.axisIn[0], d[1] - along * a.axisIn[1], d[2] - along * a.axisIn[2]), parallelAxes };
}

export function freeDistance(a: Vec3, b: Vec3): { distanceMm: number; dx: number; dy: number; dz: number } {
  const dx = Math.abs(b.x - a.x), dy = Math.abs(b.y - a.y), dz = Math.abs(b.z - a.z);
  return { distanceMm: Math.hypot(dx, dy, dz), dx, dy, dz };
}
