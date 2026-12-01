/**
 * Shared plumbing of the mechanical-design operations (hole wizard, rib,
 * edge chamfer, open-shell acceptance, sweep/loft).
 *
 * The kernel is a triangle-mesh kernel: there are NO persistent face or edge
 * ids. A feature therefore references the body only through a stored PICK —
 * a point and a normal in the layer's local frame — that is re-raycast on
 * every rebuild (`resolvePick`). When the ray misses, or the surface it finds
 * is turned by more than the tolerance, the feature FAILS with a message; it
 * is never moved to "the nearest face" silently.
 *
 * IMPORT RULE: this file is reachable from the modifier-kind registry, so it
 * must import the kernel, modifiers and document modules as TYPES only
 * (see ../registry/define.ts). In particular it cannot use OpError from
 * ./layerOps (that module imports buildDocument); `MechRefusal` below is a
 * plain Error whose message is the Hebrew text, which the modifier stack
 * reports as it is.
 */

import type { Solid } from "../kernel";
import type { MeshData } from "../meshData";

// ---------------------------------------------------------------------------
// Settings (every process value is a setting with a default)
// ---------------------------------------------------------------------------

export interface MechSettings {
  /** How far along the stored normal the pick is searched, each way (mm). */
  pickSearchMm: number;
  /** A re-found surface turned by more than this fails the feature (°). */
  pickNormalToleranceDeg: number;
  /** Triangles within this angle of the picked one count as one flat face (°). */
  planarToleranceDeg: number;
  /** Allowed distance of a "flat" sample from the picked plane (mm). */
  planarDistanceMm: number;
  /** Largest gap between a hole polygon and its nominal circle (mm). */
  sagittaMm: number;
  /** Added to a hole radius so float rounding never undercuts nominal (mm). */
  inscribedSafetyMm: number;
  /** Minimum material left beside a hole, and minimum rib thickness (mm). */
  minWallMm: number;
  /** Material required around a heat-set insert (mm). */
  insertWallMm: number;
  /** A surface steeper than this to the hole axis is a side wall (°). */
  sideWallAngleDeg: number;
  /** How far a cutter is extended past the surface it starts on (mm). */
  overcutMm: number;
  /** Only edges sharper than this can be chamfered (°). */
  chamferMinDihedralDeg: number;
  /** Chamfer distance limit as a fraction of the adjacent face width. */
  chamferMaxFaceFraction: number;
  /** How close to an edge a pick must be to select it (mm). */
  edgeSnapMm: number;
  /** How far a rib is sunk into the body before the union (mm). */
  ribEmbedMm: number;
  /** A rib end this close to a wall is carried on into it (mm). */
  ribEndSnapMm: number;
  /** Tolerance of the measured-wall acceptance of the open shell (mm). */
  shellMeasureToleranceMm: number;
}

export const MECH_SETTINGS: MechSettings = {
  pickSearchMm: 0.5,
  pickNormalToleranceDeg: 1,
  planarToleranceDeg: 0.5,
  planarDistanceMm: 0.02,
  sagittaMm: 0.01,
  inscribedSafetyMm: 0.001,
  minWallMm: 0.8,
  insertWallMm: 1.6,
  sideWallAngleDeg: 60,
  overcutMm: 0.05,
  chamferMinDihedralDeg: 30,
  chamferMaxFaceFraction: 0.4,
  edgeSnapMm: 1.5,
  ribEmbedMm: 1,
  ribEndSnapMm: 2,
  shellMeasureToleranceMm: 0.02,
};

// ---------------------------------------------------------------------------
// Refusal
// ---------------------------------------------------------------------------

/** A suggested way out of a refusal; `patch` are modifier fields to change. */
export interface MechFix {
  labelHe: string;
  patch?: Record<string, number | string>;
}

/**
 * "Not done, and this is why": what did not happen, why (with a number), and
 * what can be done. The body is left as it was.
 */
export class MechRefusal extends Error {
  constructor(
    readonly whatHe: string,
    readonly whyHe: string,
    readonly fixes: MechFix[] = [],
    /** Machine-readable reason, for tests and for the panel. */
    readonly code: string = "refused"
  ) {
    super(`${whatHe} ${whyHe}`);
    this.name = "MechRefusal";
  }
}

// ---------------------------------------------------------------------------
// Vectors
// ---------------------------------------------------------------------------

export interface V3 {
  x: number;
  y: number;
  z: number;
}

export const v3 = (x: number, y: number, z: number): V3 => ({ x, y, z });
export const add = (a: V3, b: V3): V3 => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
export const sub = (a: V3, b: V3): V3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
export const mul = (a: V3, s: number): V3 => ({ x: a.x * s, y: a.y * s, z: a.z * s });
export const dot = (a: V3, b: V3): number => a.x * b.x + a.y * b.y + a.z * b.z;
export const cross = (a: V3, b: V3): V3 => ({
  x: a.y * b.z - a.z * b.y,
  y: a.z * b.x - a.x * b.z,
  z: a.x * b.y - a.y * b.x,
});
export const length = (a: V3): number => Math.hypot(a.x, a.y, a.z);
export function normalize(a: V3): V3 {
  const l = length(a);
  return l > 1e-12 ? mul(a, 1 / l) : { x: 0, y: 0, z: 1 };
}
/** Angle between two directions, in degrees. */
export function angleDeg(a: V3, b: V3): number {
  const c = dot(normalize(a), normalize(b));
  return (Math.acos(Math.max(-1, Math.min(1, c))) * 180) / Math.PI;
}

/** A right-handed frame: `u`, `v` span the picked plane, `n` leaves the body. */
export interface Frame {
  origin: V3;
  u: V3;
  v: V3;
  n: V3;
}

/**
 * The in-plane axes of a face, chosen from the normal alone so the two
 * numeric offsets of a feature mean the same thing on every rebuild:
 * `u` is horizontal (Z × n), or +X on a face that looks straight up or down.
 */
export function frameFromNormal(origin: V3, normal: V3): Frame {
  const n = normalize(normal);
  const u = Math.abs(n.z) > 0.999 ? v3(1, 0, 0) : normalize(cross(v3(0, 0, 1), n));
  const v = cross(n, u);
  return { origin, u, v, n };
}

/** Column-major matrix that maps frame coordinates (u, v, n) to the body. */
export function frameMatrix(frame: Frame): number[] {
  const { origin: o, u, v, n } = frame;
  return [u.x, u.y, u.z, 0, v.x, v.y, v.z, 0, n.x, n.y, n.z, 0, o.x, o.y, o.z, 1];
}

/** The inverse of `frameMatrix` (the frame is orthonormal). */
export function frameInverseMatrix(frame: Frame): number[] {
  const { origin: o, u, v, n } = frame;
  return [u.x, v.x, n.x, 0, u.y, v.y, n.y, 0, u.z, v.z, n.z, 0, -dot(u, o), -dot(v, o), -dot(n, o), 1];
}

export function frameToWorld(frame: Frame, a: number, b: number, c = 0): V3 {
  return add(frame.origin, add(add(mul(frame.u, a), mul(frame.v, b)), mul(frame.n, c)));
}

export const fmt = (value: number, digits = 1): string => value.toFixed(digits);

// ---------------------------------------------------------------------------
// Picks
// ---------------------------------------------------------------------------

export interface PickHit {
  point: V3;
  normal: V3;
}

/**
 * Find the surface under a point, looking `searchMm` each way along
 * `direction` (the stored normal). Returns the hit nearest to the point.
 */
export function probeSurface(solid: Solid, point: V3, direction: V3, searchMm: number): PickHit | null {
  const n = normalize(direction);
  const from = add(point, mul(n, searchMm));
  const to = sub(point, mul(n, searchMm));
  let best: PickHit | null = null;
  let bestDelta = Infinity;
  for (const hit of solid.rayCast(from, to)) {
    // Only surfaces that face the way the ray came from: the far side of a
    // thin wall must not answer for the face that was picked.
    if (dot(hit.normal, n) <= 0) continue;
    const delta = Math.abs(hit.distance - searchMm);
    if (delta < bestDelta) {
      bestDelta = delta;
      best = { point: hit.position, normal: normalize(hit.normal) };
    }
  }
  return best;
}

/**
 * Re-find a stored pick on the body as it is NOW. Throws when the point is no
 * longer on the surface, or the surface there has turned.
 */
export function resolvePick(
  solid: Solid,
  point: V3,
  normal: V3,
  featureHe: string,
  settings: MechSettings = MECH_SETTINGS
): PickHit {
  if (length(normal) < 0.5) {
    throw new MechRefusal(`${featureHe}: לא נבחרה נקודה על הגוף.`, "בחרו נקודה על פאה ישרה.", [], "pick/none");
  }
  const hit = probeSurface(solid, point, normal, settings.pickSearchMm);
  if (!hit) {
    throw new MechRefusal(
      `${featureHe}: הנקודה שנבחרה כבר אינה על פני הגוף.`,
      `לא נמצא משטח בטווח ${fmt(settings.pickSearchMm)} מ״מ מהנקודה, כנראה משום שהגוף השתנה.`,
      [{ labelHe: "בחר נקודה מחדש" }],
      "pick/miss"
    );
  }
  const deviation = angleDeg(hit.normal, normal);
  if (deviation > settings.pickNormalToleranceDeg) {
    throw new MechRefusal(
      `${featureHe}: המשטח בנקודה שנבחרה השתנה.`,
      `הוא נוטה ${fmt(deviation)}° מהכיוון שנשמר (מותר עד ${fmt(settings.pickNormalToleranceDeg, 0)}°).`,
      [{ labelHe: "בחר נקודה מחדש" }],
      "pick/turned"
    );
  }
  return hit;
}

/**
 * Whether a point of the plane through `hit` is on the same flat face:
 * the surface is there, at the plane, and faces the same way.
 * Returns "miss" (no surface), "bent" (surface, but not flat) or "flat".
 */
export function classifyPlanarPoint(
  solid: Solid,
  point: V3,
  hit: PickHit,
  settings: MechSettings = MECH_SETTINGS
): "flat" | "bent" | "miss" {
  const found = probeSurface(solid, point, hit.normal, settings.pickSearchMm);
  if (!found) return "miss";
  const offPlane = Math.abs(dot(sub(found.point, hit.point), hit.normal));
  if (offPlane > settings.planarDistanceMm) return "bent";
  return angleDeg(found.normal, hit.normal) <= settings.planarToleranceDeg ? "flat" : "bent";
}

/**
 * Check that a disc of the picked plane lies on ONE flat face.
 * Sample points sit at irrational angles so they do not line up with the
 * triangle edges of a regular mesh.
 */
export function classifyPlanarDisc(
  solid: Solid,
  frame: Frame,
  hit: PickHit,
  radiusMm: number,
  settings: MechSettings = MECH_SETTINGS
): "flat" | "bent" | "miss" {
  let worst: "flat" | "bent" | "miss" = classifyPlanarPoint(solid, frame.origin, hit, settings);
  if (worst !== "flat") return worst;
  const rings: [number, number][] = [
    [0.5, 7],
    [0.999, 16],
  ];
  for (const [fraction, count] of rings) {
    for (let i = 0; i < count; i++) {
      const a = ((i + 0.318) / count) * Math.PI * 2;
      const p = frameToWorld(frame, Math.cos(a) * radiusMm * fraction, Math.sin(a) * radiusMm * fraction);
      const state = classifyPlanarPoint(solid, p, hit, settings);
      if (state === "miss") return "miss";
      if (state === "bent") worst = "bent";
    }
  }
  return worst;
}

/** True when the point is inside the body (odd number of crossings). */
export function isInside(solid: Solid, point: V3): boolean {
  const box = solid.boundingBox();
  const reach =
    Math.hypot(box.max.x - box.min.x, box.max.y - box.min.y, box.max.z - box.min.z) +
    Math.hypot(point.x - box.min.x, point.y - box.min.y, point.z - box.min.z) +
    1;
  // A skew direction, so the ray does not run along axis-aligned faces.
  const direction = normalize(v3(0.5377, 0.2913, 0.7911));
  const hits = solid.rayCast(point, add(point, mul(direction, reach)));
  let count = 0;
  let last = -1;
  for (const hit of hits) {
    if (Math.abs(hit.distance - last) < 1e-7) continue;
    last = hit.distance;
    count++;
  }
  return count % 2 === 1;
}

// ---------------------------------------------------------------------------
// 2D cross-sections
// ---------------------------------------------------------------------------

export type Polygons = [number, number][][];

/** Distance from a point to a segment in 2D. */
export function distanceToSegment2(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax;
  const dy = by - ay;
  const l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2)) : 0;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/**
 * Signed distance from a point to the outline of a cross-section:
 * positive inside material, negative outside. `Infinity` sign-carrying when
 * the section is empty (-Infinity).
 */
export function signedDistanceToSection(polygons: Polygons, px: number, py: number): number {
  let nearest = Infinity;
  let winding = 0;
  for (const polygon of polygons) {
    for (let i = 0; i < polygon.length; i++) {
      const [ax, ay] = polygon[i];
      const [bx, by] = polygon[(i + 1) % polygon.length];
      const d = distanceToSegment2(px, py, ax, ay, bx, by);
      if (d < nearest) nearest = d;
      // Winding number by crossings of the +X ray.
      if (ay <= py) {
        if (by > py && (bx - ax) * (py - ay) - (px - ax) * (by - ay) > 0) winding++;
      } else if (by <= py && (bx - ax) * (py - ay) - (px - ax) * (by - ay) < 0) winding--;
    }
  }
  if (nearest === Infinity) return -Infinity;
  return winding !== 0 ? nearest : -nearest;
}

// ---------------------------------------------------------------------------
// Circles as polygons
// ---------------------------------------------------------------------------

/** Segment count for which a polygon stays within `sagittaMm` of its circle. */
export function segmentsForSagitta(radiusMm: number, sagittaMm: number): number {
  const ratio = radiusMm / (radiusMm + sagittaMm);
  const raw = Math.PI / Math.acos(Math.min(ratio, 1 - 1e-12));
  // A multiple of 4 keeps the polygon symmetric about both axes.
  return Math.max(16, Math.min(360, Math.ceil(raw / 4) * 4));
}

/**
 * Vertex radius of the polygon that CIRCUMSCRIBES the nominal circle: its
 * flats touch the circle, so a pin of the nominal diameter passes. A polygon
 * inscribed in the circle (the usual tessellation) would pass a smaller pin.
 */
export function circumscribedRadius(nominalRadiusMm: number, segments: number, safetyMm: number): number {
  return (nominalRadiusMm + safetyMm) / Math.cos(Math.PI / segments);
}

// ---------------------------------------------------------------------------
// Mesh topology helpers
// ---------------------------------------------------------------------------

/** Triangle normals (unit) of a mesh, xyz triples. */
export function triangleNormals(mesh: MeshData): Float64Array {
  const { positions: p, indices } = mesh;
  const out = new Float64Array(indices.length);
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t] * 3;
    const b = indices[t + 1] * 3;
    const c = indices[t + 2] * 3;
    const ux = p[b] - p[a];
    const uy = p[b + 1] - p[a + 1];
    const uz = p[b + 2] - p[a + 2];
    const vx = p[c] - p[a];
    const vy = p[c + 1] - p[a + 1];
    const vz = p[c + 2] - p[a + 2];
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l;
    ny /= l;
    nz /= l;
    out[t] = nx;
    out[t + 1] = ny;
    out[t + 2] = nz;
  }
  return out;
}

/**
 * Surface shells of a mesh (connected by shared vertices) with their signed
 * volume. A shell with NEGATIVE volume is the wall of a sealed void.
 */
export function shellVolumes(mesh: MeshData): number[] {
  const { positions: p, indices } = mesh;
  const vertexCount = p.length / 3;
  const parent = new Int32Array(vertexCount);
  for (let i = 0; i < vertexCount; i++) parent[i] = i;
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };
  for (let t = 0; t < indices.length; t += 3) {
    const a = find(indices[t]);
    const b = find(indices[t + 1]);
    const c = find(indices[t + 2]);
    parent[b] = a;
    parent[c] = a;
  }
  const volumes = new Map<number, number>();
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t] * 3;
    const b = indices[t + 1] * 3;
    const c = indices[t + 2] * 3;
    const v =
      (p[a] * (p[b + 1] * p[c + 2] - p[b + 2] * p[c + 1]) -
        p[a + 1] * (p[b] * p[c + 2] - p[b + 2] * p[c]) +
        p[a + 2] * (p[b] * p[c + 1] - p[b + 1] * p[c])) /
      6;
    const root = find(indices[t]);
    volumes.set(root, (volumes.get(root) ?? 0) + v);
  }
  return [...volumes.values()];
}

/** Number of sealed voids in a mesh (shells that enclose empty space). */
export function countSealedVoids(mesh: MeshData): number {
  return shellVolumes(mesh).filter((volume) => volume < -1e-6).length;
}

/** Number of separate bodies in a mesh (shells with positive volume). */
export function countBodies(mesh: MeshData): number {
  return shellVolumes(mesh).filter((volume) => volume > 1e-6).length;
}
