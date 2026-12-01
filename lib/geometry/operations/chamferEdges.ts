/**
 * Chamfer on a SELECTED edge (F-25).
 *
 * Scope, on purpose (docs/ROADMAP-PLAN.md §8.4): only a sharp edge (the two
 * faces meet at more than 30°), convex, straight, between two FLAT faces, cut
 * with one distance that is at most 40% of the narrower adjacent face.
 * Anything else is refused with the reason — a mesh kernel cannot chamfer a
 * curved or blended edge reliably, and a wrong chamfer is worse than none.
 *
 * The edge is found from a stored pick: the nearest sharp mesh edge to the
 * point, one of whose faces has the stored normal. From that seed the edge is
 * followed through collinear mesh edges between the same two faces (the
 * tangent chain; between two planes that chain is a straight segment).
 * The chamfer itself is a triangular prism subtracted along it.
 */

import type { GeometryKernel, Solid } from "../kernel";
import type { MeshData } from "../meshData";
import {
  add,
  angleDeg,
  cross,
  dot,
  fmt,
  isInside,
  length,
  MECH_SETTINGS,
  MechRefusal,
  mul,
  normalize,
  sub,
  triangleNormals,
  v3,
  type MechSettings,
  type V3,
} from "./mechCommon";

export interface ChamferPick {
  point: V3;
  /** Normal of the face that was clicked, next to the edge. */
  normal: V3;
}

export interface ChamferOutcome {
  solid: Solid;
  /** Length of the chamfered edge (mm). */
  lengthMm: number;
  /** Angle between the two faces' normals (°); 90 for a square edge. */
  dihedralDeg: number;
  /** Narrowest width of the two adjacent faces, measured from the edge (mm). */
  faceWidthMm: number;
  volumeBeforeMm3: number;
  volumeAfterMm3: number;
  /** Volume a clean chamfer removes: (d² · sin θ / 2) · L. */
  expectedRemovedMm3: number;
  start: V3;
  end: V3;
}

interface MeshTopology {
  mesh: MeshData;
  normals: Float64Array;
  /** Edge key -> the two triangles sharing it (-1 when open). */
  edges: Map<number, [number, number]>;
  vertexCount: number;
}

function buildTopology(mesh: MeshData): MeshTopology {
  const vertexCount = mesh.positions.length / 3;
  const edges = new Map<number, [number, number]>();
  for (let t = 0; t < mesh.indices.length / 3; t++) {
    for (let k = 0; k < 3; k++) {
      const a = mesh.indices[t * 3 + k];
      const b = mesh.indices[t * 3 + ((k + 1) % 3)];
      const key = a < b ? a * vertexCount + b : b * vertexCount + a;
      const entry = edges.get(key);
      if (entry) entry[1] = t;
      else edges.set(key, [t, -1]);
    }
  }
  return { mesh, normals: triangleNormals(mesh), edges, vertexCount };
}

const vertex = (mesh: MeshData, i: number): V3 => v3(mesh.positions[i * 3], mesh.positions[i * 3 + 1], mesh.positions[i * 3 + 2]);
const normalOf = (topology: MeshTopology, t: number): V3 =>
  v3(topology.normals[t * 3], topology.normals[t * 3 + 1], topology.normals[t * 3 + 2]);

function dihedralOf(topology: MeshTopology, pair: [number, number]): number {
  if (pair[1] < 0) return 0;
  return angleDeg(normalOf(topology, pair[0]), normalOf(topology, pair[1]));
}

function distanceToSegment(p: V3, a: V3, b: V3): number {
  const ab = sub(b, a);
  const l2 = dot(ab, ab);
  const t = l2 > 0 ? Math.max(0, Math.min(1, dot(sub(p, a), ab) / l2)) : 0;
  return length(sub(p, add(a, mul(ab, t))));
}

/**
 * The flat face a triangle belongs to: every triangle reachable through
 * shared edges whose normal is within the planar tolerance of the seed's.
 * `curved` is set when the face blends into a neighbour at a shallow angle —
 * then it is a facet of a curved surface, not a flat face.
 */
function flatFace(topology: MeshTopology, seed: number, settings: MechSettings): { triangles: Set<number>; curved: boolean } {
  const seedNormal = normalOf(topology, seed);
  const triangles = new Set<number>([seed]);
  const queue = [seed];
  let curved = false;
  const { mesh, vertexCount, edges } = topology;
  while (queue.length > 0) {
    const t = queue.pop() as number;
    for (let k = 0; k < 3; k++) {
      const a = mesh.indices[t * 3 + k];
      const b = mesh.indices[t * 3 + ((k + 1) % 3)];
      const pair = edges.get(a < b ? a * vertexCount + b : b * vertexCount + a);
      if (!pair) continue;
      const other = pair[0] === t ? pair[1] : pair[0];
      if (other < 0 || triangles.has(other)) continue;
      const turn = angleDeg(seedNormal, normalOf(topology, other));
      if (turn <= settings.planarToleranceDeg) {
        triangles.add(other);
        queue.push(other);
      } else if (turn <= settings.chamferMinDihedralDeg) {
        curved = true;
      }
    }
  }
  return { triangles, curved };
}

/**
 * How far a flat face reaches from a point on its edge, going straight into
 * the face (direction `into`, perpendicular to the edge `along`).
 */
function faceReach(topology: MeshTopology, face: Set<number>, origin: V3, along: V3, into: V3): number {
  const intervals: [number, number][] = [];
  const { mesh } = topology;
  for (const t of face) {
    const ys: number[] = [];
    for (let k = 0; k < 3; k++) {
      const p = sub(vertex(mesh, mesh.indices[t * 3 + k]), origin);
      const q = sub(vertex(mesh, mesh.indices[t * 3 + ((k + 1) % 3)]), origin);
      const px = dot(p, along);
      const qx = dot(q, along);
      if ((px <= 0 && qx >= 0) || (px >= 0 && qx <= 0)) {
        const span = qx - px;
        const s = Math.abs(span) < 1e-12 ? 0 : -px / span;
        ys.push(dot(p, into) + (dot(q, into) - dot(p, into)) * s);
        if (Math.abs(span) < 1e-12) ys.push(dot(q, into));
      }
    }
    if (ys.length >= 2) intervals.push([Math.min(...ys), Math.max(...ys)]);
  }
  intervals.sort((a, b) => a[0] - b[0]);
  let reach = 0;
  for (const [from, to] of intervals) {
    if (from > reach + 1e-4) break;
    if (to > reach) reach = to;
  }
  return reach;
}

/**
 * Chamfer one edge. CONSUMES `solid` on success and on refusal alike.
 */
export function chamferEdge(
  kernel: GeometryKernel,
  solid: Solid,
  pick: ChamferPick,
  distanceMm: number,
  settings: MechSettings = MECH_SETTINGS
): ChamferOutcome {
  try {
    return chamferEdgeInner(kernel, solid, pick, distanceMm, settings);
  } catch (err) {
    solid.dispose();
    throw err;
  }
}

function chamferEdgeInner(
  kernel: GeometryKernel,
  solid: Solid,
  pick: ChamferPick,
  distanceMm: number,
  settings: MechSettings
): ChamferOutcome {
  const what = "השיפוע לא בוצע.";
  if (!(distanceMm > 0)) throw new MechRefusal(what, "מרחק השיפוע חייב להיות גדול מאפס.", [], "chamfer/distance");
  if (length(pick.normal) < 0.5) throw new MechRefusal(what, "לא נבחר קצה.", [], "pick/none");

  const topology = buildTopology(solid.toMeshData());
  const { mesh, edges, vertexCount } = topology;

  // 1. The nearest edge to the pick, sharp or not.
  let seedKey = -1;
  let seedDistance = Infinity;
  let nearestBluntDeg = 0;
  let nearestBluntDistance = Infinity;
  for (const [key, pair] of edges) {
    const a = vertex(mesh, Math.floor(key / vertexCount));
    const b = vertex(mesh, key % vertexCount);
    const distance = distanceToSegment(pick.point, a, b);
    if (distance > settings.edgeSnapMm) continue;
    const dihedral = dihedralOf(topology, pair);
    if (dihedral > settings.chamferMinDihedralDeg) {
      if (distance < seedDistance) {
        seedDistance = distance;
        seedKey = key;
      }
    } else if (dihedral > settings.planarToleranceDeg && distance < nearestBluntDistance) {
      nearestBluntDistance = distance;
      nearestBluntDeg = dihedral;
    }
  }
  if (seedKey < 0) {
    if (nearestBluntDistance < Infinity) {
      throw new MechRefusal(
        what,
        `קצה כמעט שטוח (${fmt(nearestBluntDeg, 0)}°): אין מה לשפע. משפעים רק קצה חד, מעל ${fmt(settings.chamferMinDihedralDeg, 0)}°.`,
        [{ labelHe: "בחר קצה חד" }],
        "chamfer/blunt"
      );
    }
    throw new MechRefusal(
      what,
      `לא נמצא קצה חד בטווח ${fmt(settings.edgeSnapMm)} מ״מ מהנקודה שנבחרה, כנראה משום שהגוף השתנה.`,
      [{ labelHe: "בחר קצה מחדש" }],
      "pick/miss"
    );
  }

  const seedPair = edges.get(seedKey) as [number, number];
  const n1 = normalOf(topology, seedPair[0]);
  const n2 = normalOf(topology, seedPair[1]);
  const turned = Math.min(angleDeg(n1, pick.normal), angleDeg(n2, pick.normal));
  if (turned > settings.pickNormalToleranceDeg) {
    throw new MechRefusal(
      what,
      `הפאה שליד הקצה נוטה ${fmt(turned)}° מהכיוון שנשמר (מותר עד ${fmt(settings.pickNormalToleranceDeg, 0)}°).`,
      [{ labelHe: "בחר קצה מחדש" }],
      "pick/turned"
    );
  }

  // 2. Both faces must be flat.
  const face1 = flatFace(topology, seedPair[0], settings);
  const face2 = flatFace(topology, seedPair[1], settings);
  if (face1.curved || face2.curved) {
    throw new MechRefusal(
      what,
      "הקצה אינו בין שתי פאות ישרות: אחת הפאות מעוגלת. נתמך רק קצה ישר בין פאות ישרות.",
      [{ labelHe: "בחר קצה אחר" }],
      "chamfer/curved"
    );
  }

  // 3. Follow the edge through collinear mesh edges between the same faces.
  const va = Math.floor(seedKey / vertexCount);
  const vb = seedKey % vertexCount;
  const direction = normalize(sub(vertex(mesh, vb), vertex(mesh, va)));
  const neighbours = new Map<number, number[]>();
  for (const [key, pair] of edges) {
    if (pair[1] < 0) continue;
    const between =
      (face1.triangles.has(pair[0]) && face2.triangles.has(pair[1])) ||
      (face2.triangles.has(pair[0]) && face1.triangles.has(pair[1]));
    if (!between) continue;
    const a = Math.floor(key / vertexCount);
    const b = key % vertexCount;
    (neighbours.get(a) ?? neighbours.set(a, []).get(a))?.push(b);
    (neighbours.get(b) ?? neighbours.set(b, []).get(b))?.push(a);
  }
  const walk = (from: number, previous: number, sign: number): number => {
    let current = from;
    let before = previous;
    for (let guard = 0; guard < 100000; guard++) {
      const next = (neighbours.get(current) ?? []).find((candidate) => {
        if (candidate === before) return false;
        const step = normalize(sub(vertex(mesh, candidate), vertex(mesh, current)));
        return angleDeg(step, mul(direction, sign)) <= settings.pickNormalToleranceDeg;
      });
      if (next === undefined) return current;
      before = current;
      current = next;
    }
    return current;
  };
  const start = vertex(mesh, walk(va, vb, -1));
  const end = vertex(mesh, walk(vb, va, 1));
  const edgeLength = length(sub(end, start));
  const along = normalize(sub(end, start));

  // 4. Directions into each face, and convexity.
  const into = (normal: V3, triangle: number): V3 => {
    let t = normalize(cross(normal, along));
    let far = v3(0, 0, 0);
    for (let k = 0; k < 3; k++) far = add(far, mul(vertex(mesh, mesh.indices[triangle * 3 + k]), 1 / 3));
    if (dot(sub(far, vertex(mesh, va)), t) < 0) t = mul(t, -1);
    return t;
  };
  const t1 = into(n1, seedPair[0]);
  const t2 = into(n2, seedPair[1]);
  if (dot(t2, n1) > 0) {
    throw new MechRefusal(
      what,
      "זהו קצה פנימי (קעור). שיפוע שלו מוסיף חומר, וכרגע נתמך רק קצה חיצוני.",
      [{ labelHe: "בחר קצה חיצוני" }],
      "chamfer/concave"
    );
  }
  const dihedral = angleDeg(n1, n2);

  // 5. The distance against the width of the adjacent faces.
  let faceWidth = Infinity;
  for (const fraction of [0.1, 0.3, 0.5, 0.7, 0.9]) {
    const origin = add(start, mul(along, edgeLength * fraction));
    faceWidth = Math.min(
      faceWidth,
      faceReach(topology, face1.triangles, origin, along, t1),
      faceReach(topology, face2.triangles, origin, along, t2)
    );
  }
  const limit = faceWidth * settings.chamferMaxFaceFraction;
  if (distanceMm > limit + 1e-9) {
    const allowed = Math.floor(limit * 10) / 10;
    throw new MechRefusal(
      what,
      `מרחק ${fmt(distanceMm)} מ״מ הוא יותר מ-${fmt(settings.chamferMaxFaceFraction * 100, 0)}% מרוחב הפאה הצמודה (${fmt(faceWidth)} מ״מ). המרב כאן ${fmt(limit)} מ״מ.`,
      allowed >= 0.1 ? [{ labelHe: `קבע ${fmt(allowed)} מ״מ`, patch: { distanceMm: allowed } }] : [],
      "chamfer/too-large"
    );
  }

  // 6. The prism: the triangle (edge, d along face 1, d along face 2), with
  //    its outside corners pushed out of the body so no face of the cutter
  //    lies on a face of the body.
  const over = settings.overcutMm;
  const ex = t1;
  const ey = normalize(sub(t2, mul(t1, dot(t2, t1))));
  // The extrusion axis: along the edge, one way or the other (right-handed).
  const ez = cross(ex, ey);
  const forward = dot(ez, along) > 0;
  const p1: [number, number] = [distanceMm, 0];
  const p2: [number, number] = [distanceMm * dot(t2, ex), distanceMm * dot(t2, ey)];
  const lineLength = Math.hypot(p1[0] - p2[0], p1[1] - p2[1]);
  const ux = (p1[0] - p2[0]) / lineLength;
  const uy = (p1[1] - p2[1]) / lineLength;
  const outside = normalize(mul(add(t1, t2), -1));
  const apex: [number, number] = [dot(outside, ex) * over, dot(outside, ey) * over];
  let contour: [number, number][] = [[p1[0] + ux * over, p1[1] + uy * over], [p2[0] - ux * over, p2[1] - uy * over], apex];
  const area2 =
    (contour[1][0] - contour[0][0]) * (contour[2][1] - contour[0][1]) -
    (contour[2][0] - contour[0][0]) * (contour[1][1] - contour[0][1]);
  if (area2 < 0) contour = [contour[0], contour[2], contour[1]];

  // Past each end: run on into free space, stop dead where material continues.
  const probe = mul(add(t1, t2), distanceMm / 3);
  const extend = (endPoint: V3, sign: number): number =>
    isInside(solid, add(add(endPoint, mul(along, sign * 0.02)), probe)) ? 0 : over;
  const extendStart = extend(start, -1);
  const extendEnd = extend(end, 1);
  const origin = forward ? sub(start, mul(along, extendStart)) : add(end, mul(along, extendEnd));
  const prism = kernel
    .extrude([contour], edgeLength + extendStart + extendEnd)
    .transform([ex.x, ex.y, ex.z, 0, ey.x, ey.y, ey.z, 0, ez.x, ez.y, ez.z, 0, origin.x, origin.y, origin.z, 1]);

  const volumeBefore = solid.volumeMm3();
  const expected = (distanceMm * distanceMm * Math.sin((dihedral * Math.PI) / 180) * edgeLength) / 2;
  const result = solid.subtract(prism);
  const removed = volumeBefore - result.volumeMm3();
  if (result.status() !== "NoError" || result.isEmpty() || !(removed > expected * 0.5)) {
    result.dispose();
    throw new MechRefusal(what, "החיתוך לא הסיר חומר לאורך הקצה.", [], "chamfer/no-effect");
  }
  if (removed > expected * 1.02 + 1e-6) {
    result.dispose();
    throw new MechRefusal(
      what,
      "השיפוע היה חותך גם חומר שאינו שייך לקצה הזה (פרט סמוך בולט אל תוך אזור השיפוע).",
      [{ labelHe: "הקטן את המרחק" }],
      "chamfer/collateral"
    );
  }
  return {
    solid: result,
    lengthMm: edgeLength,
    dihedralDeg: dihedral,
    faceWidthMm: faceWidth,
    volumeBeforeMm3: volumeBefore,
    volumeAfterMm3: volumeBefore - removed,
    expectedRemovedMm3: expected,
    start,
    end,
  };
}
