/**
 * Sweep and loft (F-26), in the reduced scope of docs/ROADMAP-PLAN.md §8.3.
 *
 * SWEEP: a closed profile along a PLANAR path of lines and arcs. The path
 * lies in the XY plane; the profile's X is the in-plane normal of the path
 * (to its left) and the profile's Y is +Z, so the frame never twists (in a
 * plane that is the rotation-minimising frame). The body is the union of
 *   - an exact prism for every line,
 *   - an exact partial revolve for every arc,
 *   - at a corner between two segments, the convex hulls of the profile's
 *     convex pieces in the two orientations (the hull chain).
 * An arc whose radius is not larger than the profile's half-width is refused:
 * the inside of the bend would cut itself.
 *
 * LOFT: two closed profiles on parallel planes, joined by straight rulings.
 * Both outlines are parameterised by arc length, the start of the second is
 * shifted to the closest match, and every corner of either outline is kept.
 *
 * IMPORT RULE: types only from ../kernel (reachable from the layer registry).
 */

import type { Contour, GeometryKernel, Solid } from "../kernel";
import { fmt, MECH_SETTINGS, MechRefusal, type MechSettings } from "./mechCommon";

export type Pt = [number, number];
export type SweepSegment = { kind: "line"; to: Pt } | { kind: "arc"; to: Pt; center: Pt; ccw: boolean };
export interface SweepPath {
  start: Pt;
  segments: SweepSegment[];
}

/** Overlap between neighbouring pieces, so no union meets on a face (mm). */
const JOIN_OVERLAP_MM = 1e-3;
/** A direction change under this is a smooth joint (°). */
const SMOOTH_JOINT_DEG = 0.01;
/** A corner sharper than this turns back on itself (°). */
const MAX_CORNER_DEG = 150;
const MAX_PIECES = 3000;

const SWEEP_WHAT = "הגוף לא נוצר.";

export function signedArea(contour: readonly Pt[]): number {
  let area = 0;
  for (let i = 0; i < contour.length; i++) {
    const [ax, ay] = contour[i];
    const [bx, by] = contour[(i + 1) % contour.length];
    area += ax * by - bx * ay;
  }
  return area / 2;
}

/** Triangles (index triples, CCW) of a simple CCW polygon, by ear clipping. */
export function triangulate(polygon: readonly Pt[]): [number, number, number][] {
  const out: [number, number, number][] = [];
  const ids = polygon.map((_, i) => i);
  const crossAt = (a: number, b: number, c: number) =>
    (polygon[b][0] - polygon[a][0]) * (polygon[c][1] - polygon[a][1]) - (polygon[c][0] - polygon[a][0]) * (polygon[b][1] - polygon[a][1]);
  const inside = (p: number, a: number, b: number, c: number) =>
    crossAt(a, b, p) > 1e-12 && crossAt(b, c, p) > 1e-12 && crossAt(c, a, p) > 1e-12;
  let guard = polygon.length * polygon.length + 10;
  while (ids.length > 3 && guard-- > 0) {
    let clipped = false;
    // Prefer real ears; fall back to flat ones (collinear points) last.
    for (const minArea of [1e-12, -1e-9]) {
      for (let i = 0; i < ids.length && !clipped; i++) {
        const a = ids[(i + ids.length - 1) % ids.length];
        const b = ids[i];
        const c = ids[(i + 1) % ids.length];
        if (crossAt(a, b, c) <= minArea) continue;
        if (ids.some((p) => p !== a && p !== b && p !== c && inside(p, a, b, c))) continue;
        out.push([a, b, c]);
        ids.splice(i, 1);
        clipped = true;
      }
      if (clipped) break;
    }
    if (!clipped) {
      // Degenerate remainder: fan it so the mesh stays closed.
      for (let i = 1; i + 1 < ids.length; i++) out.push([ids[0], ids[i], ids[i + 1]]);
      return out;
    }
  }
  if (ids.length === 3) out.push([ids[0], ids[1], ids[2]]);
  return out;
}

function isConvex(polygon: readonly Pt[]): boolean {
  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i];
    const b = polygon[(i + 1) % polygon.length];
    const c = polygon[(i + 2) % polygon.length];
    if ((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]) < -1e-9) return false;
  }
  return true;
}

interface Station {
  point: Pt;
  tangent: Pt;
}

interface Walked {
  from: Pt;
  segment: SweepSegment;
  start: Station;
  end: Station;
  lengthMm: number;
  /** Arc only. */
  radius: number;
  startAngle: number;
  sweepRad: number;
}

function walkPath(path: SweepPath): Walked[] {
  const out: Walked[] = [];
  let from = path.start;
  for (const segment of path.segments) {
    const to = segment.to;
    if (segment.kind === "line") {
      const lengthMm = Math.hypot(to[0] - from[0], to[1] - from[1]);
      if (lengthMm < 1e-6) continue;
      const tangent: Pt = [(to[0] - from[0]) / lengthMm, (to[1] - from[1]) / lengthMm];
      out.push({ from, segment, start: { point: from, tangent }, end: { point: to, tangent }, lengthMm, radius: 0, startAngle: 0, sweepRad: 0 });
    } else {
      const radius = Math.hypot(from[0] - segment.center[0], from[1] - segment.center[1]);
      const endRadius = Math.hypot(to[0] - segment.center[0], to[1] - segment.center[1]);
      if (radius < 1e-6 || Math.abs(radius - endRadius) > 1e-3 * Math.max(1, radius)) {
        throw new MechRefusal(SWEEP_WHAT, "במסלול יש קשת שנקודות הקצה שלה אינן באותו מרחק מהמרכז.", [], "sweep/bad-arc");
      }
      const a0 = Math.atan2(from[1] - segment.center[1], from[0] - segment.center[0]);
      const a1 = Math.atan2(to[1] - segment.center[1], to[0] - segment.center[0]);
      let sweepRad = segment.ccw ? a1 - a0 : a0 - a1;
      while (sweepRad <= 1e-9) sweepRad += Math.PI * 2;
      const sign = segment.ccw ? 1 : -1;
      const tangentAt = (angle: number): Pt => [-Math.sin(angle) * sign, Math.cos(angle) * sign];
      out.push({
        from,
        segment,
        start: { point: from, tangent: tangentAt(a0) },
        end: { point: to, tangent: tangentAt(a1) },
        lengthMm: radius * sweepRad,
        radius,
        startAngle: a0,
        sweepRad,
      });
    }
    from = to;
  }
  return out;
}

/** Matrix placing a profile-plane solid (x = normal, y = up, z = along) at a station. */
function stationMatrix(station: Station, back: number): number[] {
  const [tx, ty] = station.tangent;
  const ox = station.point[0] - tx * back;
  const oy = station.point[1] - ty * back;
  return [-ty, tx, 0, 0, 0, 0, 1, 0, tx, ty, 0, 0, ox, oy, 0, 1];
}

export interface SweepOutcome {
  solid: Solid;
  pathLengthMm: number;
  profileAreaMm2: number;
  volumeMm3: number;
  closed: boolean;
}

/** Sweep closed profile contours along a planar path. */
export function sweepSolid(
  kernel: GeometryKernel,
  profile: Contour[],
  path: SweepPath,
  settings: MechSettings = MECH_SETTINGS
): SweepOutcome {
  const contours = profile.filter((contour) => contour.length >= 3);
  const area = Math.abs(contours.reduce((sum, contour) => sum + signedArea(contour), 0));
  if (contours.length === 0 || area < 1e-6) {
    throw new MechRefusal(SWEEP_WHAT, "הפרופיל אינו צורה סגורה עם שטח.", [], "sweep/open-profile");
  }
  let halfWidth = 0;
  for (const contour of contours) for (const [x] of contour) halfWidth = Math.max(halfWidth, Math.abs(x));

  const walked = walkPath(path);
  if (walked.length === 0) throw new MechRefusal(SWEEP_WHAT, "המסלול ריק.", [], "sweep/empty-path");
  for (const piece of walked) {
    if (piece.segment.kind === "arc" && piece.radius <= halfWidth + 1e-9) {
      throw new MechRefusal(
        SWEEP_WHAT,
        `במסלול יש קשת ברדיוס ${fmt(piece.radius)} מ״מ, והפרופיל ברוחב ${fmt(halfWidth * 2)} מ״מ. הרדיוס חייב להיות ${fmt(halfWidth)} מ״מ לפחות, אחרת הגוף חותך את עצמו.`,
        [{ labelHe: "הגדילו את רדיוס הקשת או הקטינו את הפרופיל" }],
        "sweep/tight-arc"
      );
    }
  }
  const first = walked[0];
  const last = walked[walked.length - 1];
  const closed = Math.hypot(last.end.point[0] - first.start.point[0], last.end.point[1] - first.start.point[1]) < 1e-6;
  const fullCircle = walked.length === 1 && first.segment.kind === "arc" && closed;

  // Joints between consecutive segments (and across the seam of a closed path).
  const joints: [Station, Station][] = [];
  if (!fullCircle) {
    for (let i = 0; i < walked.length; i++) {
      const next = i + 1 < walked.length ? walked[i + 1] : closed ? first : null;
      if (!next) continue;
      const a = walked[i].end.tangent;
      const b = next.start.tangent;
      const turn = (Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1]))) * 180) / Math.PI;
      if (turn <= SMOOTH_JOINT_DEG) continue;
      if (turn > MAX_CORNER_DEG) {
        throw new MechRefusal(SWEEP_WHAT, `במסלול יש פינה של ${fmt(turn, 0)}°: המסלול כמעט חוזר על עצמו.`, [], "sweep/sharp-corner");
      }
      joints.push([walked[i].end, next.start]);
    }
  }
  let pieces: Pt[][] = [];
  if (joints.length > 0) {
    if (contours.length > 1) {
      throw new MechRefusal(SWEEP_WHAT, "פרופיל עם חור נתמך רק במסלול חלק, בלי פינות. עגלו את פינות המסלול בקשתות.", [], "sweep/hole-corner");
    }
    const outline = signedArea(contours[0]) < 0 ? [...contours[0]].reverse() : contours[0];
    pieces = isConvex(outline) ? [outline] : triangulate(outline).map((t) => t.map((i) => outline[i]));
    if (pieces.length * joints.length > MAX_PIECES) {
      throw new MechRefusal(SWEEP_WHAT, "הפרופיל והמסלול מורכבים מדי יחד (יותר מדי פינות). פשטו את המסלול.", [], "sweep/too-complex");
    }
  }

  const parts: Solid[] = [];
  try {
    walked.forEach((piece, index) => {
      const hasBefore = index > 0 || closed;
      const hasAfter = index + 1 < walked.length || closed;
      if (piece.segment.kind === "line") {
        const back = hasBefore ? JOIN_OVERLAP_MM : 0;
        const forward = hasAfter ? JOIN_OVERLAP_MM : 0;
        parts.push(kernel.extrude(contours, piece.lengthMm + back + forward).transform(stationMatrix(piece.start, back)));
      } else {
        const sign = piece.segment.ccw ? 1 : -1;
        const section = contours.map((contour) => contour.map(([p, q]): Pt => [piece.radius - sign * p, q]));
        const pad = fullCircle ? 0 : JOIN_OVERLAP_MM / piece.radius;
        const before = hasBefore ? pad : 0;
        const after = hasAfter ? pad : 0;
        const sweepRad = fullCircle ? Math.PI * 2 : piece.sweepRad + before + after;
        const outer = piece.radius + halfWidth;
        const perTurn = Math.max(96, Math.min(720, Math.ceil(Math.PI / Math.acos(1 - Math.min(0.5, settings.sagittaMm / outer)))));
        // A CCW arc starts at its start angle; a CW arc is the same solid
        // revolved CCW from its END angle.
        const from = piece.segment.ccw ? piece.startAngle - before : piece.startAngle - piece.sweepRad - after;
        parts.push(
          kernel
            .revolve(section, (sweepRad * 180) / Math.PI, perTurn)
            .rotate(0, 0, (from * 180) / Math.PI)
            .translate(piece.segment.center[0], piece.segment.center[1], 0)
        );
      }
    });
    for (const [a, b] of joints) {
      for (const piece of pieces) {
        const slab = (station: Station) =>
          kernel.extrude([piece], JOIN_OVERLAP_MM * 2).transform(stationMatrix(station, JOIN_OVERLAP_MM));
        parts.push(slab(a).union(slab(b)).hull());
      }
    }
  } catch (err) {
    for (const part of parts) part.dispose();
    throw err;
  }
  const solid = kernel.unionAll(parts);
  if (solid.status() !== "NoError" || solid.isEmpty()) {
    solid.dispose();
    throw new MechRefusal(SWEEP_WHAT, "האיחוד של חלקי המסלול נכשל.", [], "sweep/failed");
  }
  return {
    solid,
    pathLengthMm: walked.reduce((sum, piece) => sum + piece.lengthMm, 0),
    profileAreaMm2: area,
    volumeMm3: solid.volumeMm3(),
    closed,
  };
}

// ---------------------------------------------------------------------------
// Loft
// ---------------------------------------------------------------------------

const LOFT_WHAT = "הגוף לא נוצר.";

interface Outline {
  points: Pt[];
  /** Arc-length parameter of each point, 0..1. */
  params: number[];
  perimeter: number;
}

function outlineOf(contour: readonly Pt[]): Outline {
  const points = signedArea(contour) < 0 ? [...contour].reverse() : [...contour];
  const params: number[] = [];
  let perimeter = 0;
  for (let i = 0; i < points.length; i++) {
    params.push(perimeter);
    const next = points[(i + 1) % points.length];
    perimeter += Math.hypot(next[0] - points[i][0], next[1] - points[i][1]);
  }
  return { points, params: params.map((value) => value / perimeter), perimeter };
}

function pointAt(outline: Outline, parameter: number): Pt {
  const t = ((parameter % 1) + 1) % 1;
  const { points, params } = outline;
  let low = 0;
  let high = params.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (params[mid] <= t) low = mid;
    else high = mid - 1;
  }
  const next = (low + 1) % points.length;
  const end = next === 0 ? 1 : params[next];
  const span = end - params[low];
  const f = span > 1e-12 ? (t - params[low]) / span : 0;
  return [points[low][0] + (points[next][0] - points[low][0]) * f, points[low][1] + (points[next][1] - points[low][1]) * f];
}

export interface LoftOutcome {
  solid: Solid;
  volumeMm3: number;
  /** Points per ring. */
  ringSize: number;
}

/**
 * Loft from profile `a` in the plane z = 0 to profile `b` in the plane
 * z = heightMm (both given in the same XY coordinates).
 */
export function loftSolid(kernel: GeometryKernel, a: Contour, b: Contour, heightMm: number): LoftOutcome {
  if (Math.abs(heightMm) < 0.1) {
    throw new MechRefusal(LOFT_WHAT, "שני הפרופילים על אותו מישור. הרחיקו אחד מהם לאורך הציר הניצב לסקיצה.", [], "loft/no-height");
  }
  if (heightMm < 0) {
    const flipped = loftSolid(kernel, b, a, -heightMm);
    return { ...flipped, solid: flipped.solid.translate(0, 0, heightMm) };
  }
  if (a.length < 3 || b.length < 3 || Math.abs(signedArea(a)) < 1e-6 || Math.abs(signedArea(b)) < 1e-6) {
    throw new MechRefusal(LOFT_WHAT, "כל פרופיל חייב להיות צורה סגורה אחת עם שטח.", [], "loft/open-profile");
  }
  const lower = outlineOf(a);
  const upper = outlineOf(b);

  // Start of the upper outline: the shift that brings matching parameters closest.
  const samples = 128;
  let shift = 0;
  let best = Infinity;
  const lowerSamples = Array.from({ length: samples }, (_, i) => pointAt(lower, i / samples));
  const upperSamples = Array.from({ length: samples }, (_, i) => pointAt(upper, i / samples));
  for (let k = 0; k < samples; k++) {
    let sum = 0;
    for (let i = 0; i < samples; i++) {
      const p = lowerSamples[i];
      const q = upperSamples[(i + k) % samples];
      sum += (p[0] - q[0]) ** 2 + (p[1] - q[1]) ** 2;
    }
    if (sum < best) {
      best = sum;
      shift = k / samples;
    }
  }

  // Every corner of either outline, plus an even spread.
  const raw = [
    ...lower.params,
    ...upper.params.map((value) => (((value - shift) % 1) + 1) % 1),
    ...Array.from({ length: 96 }, (_, i) => i / 96),
  ].sort((x, y) => x - y);
  const params: number[] = [];
  for (const value of raw) {
    if (params.length === 0 || value - params[params.length - 1] > 1e-7) params.push(value);
  }
  if (params.length > 4000) {
    throw new MechRefusal(LOFT_WHAT, "הפרופילים מפורטים מדי (יותר מ-4,000 נקודות יחד). פשטו אותם.", [], "loft/too-complex");
  }
  const n = params.length;
  const ringA = params.map((t) => pointAt(lower, t));
  const ringB = params.map((t) => pointAt(upper, t + shift));

  const positions = new Float32Array(n * 6);
  for (let i = 0; i < n; i++) {
    positions.set([ringA[i][0], ringA[i][1], 0], i * 3);
    positions.set([ringB[i][0], ringB[i][1], heightMm], (n + i) * 3);
  }
  const indices: number[] = [];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    indices.push(i, j, n + j, i, n + j, n + i);
  }
  for (const [i, j, k] of triangulate(ringA)) indices.push(i, k, j);
  for (const [i, j, k] of triangulate(ringB)) indices.push(n + i, n + j, n + k);

  const { solid, status } = kernel.fromMeshData({ positions, indices: new Uint32Array(indices) });
  if (status !== "NoError" || solid.isEmpty() || !(solid.volumeMm3() > 0)) {
    solid.dispose();
    throw new MechRefusal(
      LOFT_WHAT,
      "המעבר בין שני הפרופילים חותך את עצמו. קרבו את הפרופילים זה לזה בצורה ובמיקום.",
      [],
      "loft/self-intersecting"
    );
  }
  return { solid, volumeMm3: solid.volumeMm3(), ringSize: n };
}
