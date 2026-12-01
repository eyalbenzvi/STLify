/**
 * Constraint sketch → closed profile contours for extrude / revolve.
 *
 * Lines and arcs are chained by their end points into loops; circles are
 * loops of their own. A profile that is open, branches, or crosses itself is
 * REFUSED with the reason and the place — it is never closed or repaired
 * automatically, because a guessed profile produces a wrong part silently.
 *
 * Curves are tessellated so the chord never deviates from the true curve by
 * more than the sagitta setting (0.01 mm by default), with a floor on the
 * segment count so the enclosed AREA of small circles stays accurate too.
 */

import { ORIGIN_POINT_ID, formatNumber, type SketchData } from "./types";

export interface ProfileSettings {
  /** Maximum chord-to-curve deviation, mm. */
  sagittaMm: number;
  /**
   * Fewest segments in a full circle. The sagitta alone would give a 1 mm
   * circle ~22 sides, which is 1.4% short on area; 64 keeps the area within
   * 0.16%.
   */
  minCircleSegments: number;
  /** Hard cap on the segments of one full circle. */
  maxCircleSegments: number;
  /** End points closer than this are the same point, mm. */
  weldToleranceMm: number;
}

export const DEFAULT_PROFILE_SETTINGS: ProfileSettings = {
  sagittaMm: 0.01,
  minCircleSegments: 64,
  maxCircleSegments: 2048,
  weldToleranceMm: 1e-5,
};

export type Contour2 = [number, number][];

export type ProfileFailure = "empty" | "open" | "branch" | "selfIntersect" | "degenerate";

export type ProfileResult =
  | { ok: true; contours: Contour2[] }
  | { ok: false; reason: ProfileFailure; messageHe: string; at?: [number, number] };

/** Segments needed for a full circle of this radius. */
export function circleSegments(radiusMm: number, settings: ProfileSettings = DEFAULT_PROFILE_SETTINGS): number {
  const r = Math.abs(radiusMm);
  let bySagitta = settings.minCircleSegments;
  if (r > settings.sagittaMm) {
    bySagitta = Math.ceil(Math.PI / Math.acos(1 - settings.sagittaMm / r));
  }
  return Math.max(settings.minCircleSegments, Math.min(settings.maxCircleSegments, bySagitta));
}

/** Counter-clockwise sweep from angle `from` to `to`, in (0, 2π]. */
export function ccwSweep(from: number, to: number): number {
  let sweep = (to - from) % (2 * Math.PI);
  if (sweep <= 1e-12) sweep += 2 * Math.PI;
  return sweep;
}

/** Points of an arc from a to b (CCW around c), INCLUDING both ends. */
export function tessellateArc(
  c: [number, number],
  a: [number, number],
  b: [number, number],
  settings: ProfileSettings = DEFAULT_PROFILE_SETTINGS
): Contour2 {
  const radius = Math.hypot(a[0] - c[0], a[1] - c[1]);
  const start = Math.atan2(a[1] - c[1], a[0] - c[0]);
  const sweep = ccwSweep(start, Math.atan2(b[1] - c[1], b[0] - c[0]));
  const steps = Math.max(2, Math.ceil((circleSegments(radius, settings) * sweep) / (2 * Math.PI)));
  const points: Contour2 = [a];
  for (let i = 1; i < steps; i++) {
    const angle = start + (sweep * i) / steps;
    points.push([c[0] + radius * Math.cos(angle), c[1] + radius * Math.sin(angle)]);
  }
  points.push(b);
  return points;
}

function signedArea(contour: Contour2): number {
  let sum = 0;
  for (let i = 0; i < contour.length; i++) {
    const [x0, y0] = contour[i];
    const [x1, y1] = contour[(i + 1) % contour.length];
    sum += x0 * y1 - x1 * y0;
  }
  return sum / 2;
}

function pointInContour(point: [number, number], contour: Contour2): boolean {
  let inside = false;
  for (let i = 0, j = contour.length - 1; i < contour.length; j = i++) {
    const [xi, yi] = contour[i];
    const [xj, yj] = contour[j];
    if (yi > point[1] !== yj > point[1] && point[0] < ((xj - xi) * (point[1] - yi)) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function orient(a: [number, number], b: [number, number], c: [number, number]): number {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

/** Where two segments properly cross (interiors intersect), or null. */
function crossing(
  p1: [number, number],
  p2: [number, number],
  q1: [number, number],
  q2: [number, number]
): [number, number] | null {
  const d1 = orient(q1, q2, p1);
  const d2 = orient(q1, q2, p2);
  const d3 = orient(p1, p2, q1);
  const d4 = orient(p1, p2, q2);
  const scale = Math.max(Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) * Math.hypot(q2[0] - q1[0], q2[1] - q1[1]), 1e-18);
  const eps = 1e-9 * scale;
  if (((d1 > eps && d2 < -eps) || (d1 < -eps && d2 > eps)) && ((d3 > eps && d4 < -eps) || (d3 < -eps && d4 > eps))) {
    const t = d1 / (d1 - d2);
    return [p1[0] + (p2[0] - p1[0]) * t, p1[1] + (p2[1] - p1[1]) * t];
  }
  return null;
}

interface Segment {
  a: [number, number];
  b: [number, number];
  loop: number;
  index: number;
  count: number;
}

/** First proper crossing between any two segments of the contours, or null. */
function findCrossing(contours: Contour2[]): [number, number] | null {
  const segments: Segment[] = [];
  contours.forEach((contour, loop) => {
    for (let i = 0; i < contour.length; i++) {
      segments.push({ a: contour[i], b: contour[(i + 1) % contour.length], loop, index: i, count: contour.length });
    }
  });
  // Sweep along x so only segments whose x-ranges overlap are compared.
  const minX = (s: Segment) => Math.min(s.a[0], s.b[0]);
  const maxX = (s: Segment) => Math.max(s.a[0], s.b[0]);
  segments.sort((s, t) => minX(s) - minX(t));
  for (let i = 0; i < segments.length; i++) {
    const s = segments[i];
    const limit = maxX(s);
    for (let j = i + 1; j < segments.length && minX(segments[j]) <= limit; j++) {
      const t = segments[j];
      if (s.loop === t.loop) {
        const gap = Math.abs(s.index - t.index);
        if (gap <= 1 || gap === s.count - 1) continue; // neighbours share a vertex
      }
      if (Math.max(s.a[1], s.b[1]) < Math.min(t.a[1], t.b[1]) || Math.max(t.a[1], t.b[1]) < Math.min(s.a[1], s.b[1])) {
        continue;
      }
      const hit = crossing(s.a, s.b, t.a, t.b);
      if (hit) return hit;
    }
  }
  return null;
}

function at(point: [number, number]): string {
  return `(${formatNumber(Math.round(point[0] * 10) / 10)}, ${formatNumber(Math.round(point[1] * 10) / 10)})`;
}

/**
 * The closed contours of a sketch's profile, outer loops counter-clockwise
 * and holes clockwise (the kernel's NonZero fill rule then cuts the holes).
 * Construction geometry and stand-alone points take no part.
 */
export function extractProfile(sketch: SketchData, settings: ProfileSettings = DEFAULT_PROFILE_SETTINGS): ProfileResult {
  const position = new Map<string, [number, number]>(sketch.points.map((p) => [p.id, [p.x, p.y]]));
  position.set(ORIGIN_POINT_ID, [0, 0]);

  interface Edge {
    from: number;
    to: number;
    /** Polyline from `from` to `to`, both ends included. */
    path: Contour2;
  }
  const nodes: [number, number][] = [];
  const nodeOf = (p: [number, number]): number => {
    for (let i = 0; i < nodes.length; i++) {
      if (Math.hypot(nodes[i][0] - p[0], nodes[i][1] - p[1]) <= settings.weldToleranceMm) return i;
    }
    nodes.push(p);
    return nodes.length - 1;
  };

  const contours: Contour2[] = [];
  const edges: Edge[] = [];
  for (const entity of sketch.entities) {
    if (entity.construction) continue;
    if (entity.kind === "circle") {
      const c = position.get(entity.c);
      if (!c || !(entity.r > settings.weldToleranceMm)) continue;
      const n = circleSegments(entity.r, settings);
      const contour: Contour2 = [];
      for (let i = 0; i < n; i++) {
        const angle = (2 * Math.PI * i) / n;
        contour.push([c[0] + entity.r * Math.cos(angle), c[1] + entity.r * Math.sin(angle)]);
      }
      contours.push(contour);
    } else if (entity.kind === "line") {
      const a = position.get(entity.a);
      const b = position.get(entity.b);
      if (!a || !b) continue;
      const from = nodeOf(a);
      const to = nodeOf(b);
      if (from === to) continue; // zero-length
      edges.push({ from, to, path: [a, b] });
    } else if (entity.kind === "arc") {
      const c = position.get(entity.c);
      const a = position.get(entity.a);
      const b = position.get(entity.b);
      if (!c || !a || !b) continue;
      const from = nodeOf(a);
      const to = nodeOf(b);
      if (from === to) continue;
      edges.push({ from, to, path: tessellateArc(c, a, b, settings) });
    }
  }

  if (edges.length === 0 && contours.length === 0) {
    return { ok: false, reason: "empty", messageHe: "בסקיצה אין פרופיל: ציירו צורה סגורה כדי להוציא ממנה גוף." };
  }

  const degree = new Array<number>(nodes.length).fill(0);
  for (const edge of edges) {
    degree[edge.from]++;
    degree[edge.to]++;
  }
  for (let i = 0; i < nodes.length; i++) {
    if (degree[i] === 1) {
      return {
        ok: false,
        reason: "open",
        at: nodes[i],
        messageHe: `הפרופיל פתוח בנקודה ${at(nodes[i])}. סגרו אותו בסקיצה כדי להוציא ממנו גוף.`,
      };
    }
  }
  for (let i = 0; i < nodes.length; i++) {
    if (degree[i] > 2) {
      return {
        ok: false,
        reason: "branch",
        at: nodes[i],
        messageHe: `בנקודה ${at(nodes[i])} נפגשים יותר משני קווים. פרופיל חייב להיות לולאה פשוטה; סמנו קווי עזר כ״קו עזר״ או הסירו את הקו העודף.`,
      };
    }
  }

  // Walk the loops. Every node has degree 2, so each walk closes.
  const used = new Array<boolean>(edges.length).fill(false);
  const incident: number[][] = nodes.map(() => []);
  edges.forEach((edge, index) => {
    incident[edge.from].push(index);
    incident[edge.to].push(index);
  });
  for (let start = 0; start < edges.length; start++) {
    if (used[start]) continue;
    const contour: Contour2 = [];
    let edgeIndex = start;
    let node = edges[start].from;
    for (;;) {
      used[edgeIndex] = true;
      const edge = edges[edgeIndex];
      const forward = edge.from === node;
      const path = forward ? edge.path : [...edge.path].reverse();
      for (let i = 0; i < path.length - 1; i++) contour.push(path[i]);
      node = forward ? edge.to : edge.from;
      const next = incident[node].find((candidate) => !used[candidate]);
      if (next === undefined) break;
      edgeIndex = next;
    }
    contours.push(contour);
  }

  const hit = findCrossing(contours);
  if (hit) {
    return {
      ok: false,
      reason: "selfIntersect",
      at: hit,
      messageHe: `הפרופיל חוצה את עצמו בנקודה ${at(hit)}. תקנו את הסקיצה כך שהקווים לא ייחתכו.`,
    };
  }

  for (const contour of contours) {
    if (contour.length < 3 || Math.abs(signedArea(contour)) < 1e-9) {
      return {
        ok: false,
        reason: "degenerate",
        at: contour[0],
        messageHe: `הפרופיל סביב ${at(contour[0])} אינו תוחם שטח.`,
      };
    }
  }

  // Outer loops counter-clockwise, holes clockwise, by nesting depth.
  const oriented = contours.map((contour, index) => {
    let depth = 0;
    contours.forEach((other, otherIndex) => {
      if (otherIndex !== index && pointInContour(contour[0], other)) depth++;
    });
    const ccw = signedArea(contour) > 0;
    const wantCcw = depth % 2 === 0;
    return ccw === wantCcw ? contour : [...contour].reverse();
  });
  return { ok: true, contours: oriented };
}

/** Enclosed area of a profile (outer loops minus holes), mm². */
export function profileArea(contours: Contour2[]): number {
  return contours.reduce((sum, contour) => sum + signedArea(contour), 0);
}
