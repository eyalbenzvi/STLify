/**
 * Constraint sketch: residual equations.
 *
 * Every constraint contributes one or two scalar residuals that are zero
 * when it holds. The unknowns are the point coordinates and the circle
 * radii; an arc contributes one built-in residual (both ends at the same
 * distance from the centre).
 *
 * Residuals are scaled to be length-like (mm) or angle-like (radians, sine
 * or cosine of an angle), so one tolerance works for all of them.
 */

import {
  ORIGIN_POINT_ID,
  isDimensionKind,
  newSketchId,
  type SkConstraint,
  type SkConstraintKind,
  type SkEntity,
  type SketchData,
} from "./types";

/** Lengths below this are treated as zero when normalising a direction. */
const MIN_LENGTH_MM = 1e-12;

export interface VariableLayout {
  /** Number of unknowns. */
  size: number;
  /** Point id -> index of its x (y is the next one). */
  pointIndex: Map<string, number>;
  /** Circle entity id -> index of its radius. */
  radiusIndex: Map<string, number>;
}

export interface ResidualRow {
  /** Constraint id, or `arc:<entity id>` for an arc's built-in equation. */
  owner: string;
  evaluate: (x: Float64Array) => number;
}

export interface SketchSystem {
  layout: VariableLayout;
  /** Current values of the unknowns, in layout order. */
  initial: Float64Array;
  rows: ResidualRow[];
  /** Constraints whose references no longer resolve (they add no equations). */
  danglingConstraintIds: string[];
}

export function buildLayout(sketch: SketchData): { layout: VariableLayout; initial: Float64Array } {
  const pointIndex = new Map<string, number>();
  const radiusIndex = new Map<string, number>();
  const values: number[] = [];
  for (const point of sketch.points) {
    pointIndex.set(point.id, values.length);
    values.push(point.x, point.y);
  }
  for (const entity of sketch.entities) {
    if (entity.kind !== "circle") continue;
    radiusIndex.set(entity.id, values.length);
    values.push(entity.r);
  }
  return { layout: { size: values.length, pointIndex, radiusIndex }, initial: Float64Array.from(values) };
}

type Vec = [number, number];
type PointGetter = (x: Float64Array) => Vec;
type ScalarGetter = (x: Float64Array) => number;

interface Resolver {
  entity: (id: string) => SkEntity | undefined;
  /** A point id, or an entity that stands for a point (point entity, centre of a circle/arc). */
  point: (ref: string) => PointGetter | null;
  line: (ref: string) => { a: PointGetter; b: PointGetter } | null;
  /** Circle or arc: centre and radius. */
  round: (ref: string) => { c: PointGetter; r: ScalarGetter } | null;
}

function makeResolver(sketch: SketchData, layout: VariableLayout): Resolver {
  const entities = new Map(sketch.entities.map((e) => [e.id, e]));
  const rawPoint = (id: string): PointGetter | null => {
    if (id === ORIGIN_POINT_ID) return () => [0, 0];
    const index = layout.pointIndex.get(id);
    if (index === undefined) return null;
    return (x) => [x[index], x[index + 1]];
  };
  const point = (ref: string): PointGetter | null => {
    const direct = rawPoint(ref);
    if (direct) return direct;
    const entity = entities.get(ref);
    if (!entity) return null;
    if (entity.kind === "point") return rawPoint(entity.p);
    if (entity.kind === "circle" || entity.kind === "arc") return rawPoint(entity.c);
    return null;
  };
  const line = (ref: string) => {
    const entity = entities.get(ref);
    if (!entity || entity.kind !== "line") return null;
    const a = rawPoint(entity.a);
    const b = rawPoint(entity.b);
    return a && b ? { a, b } : null;
  };
  const round = (ref: string) => {
    const entity = entities.get(ref);
    if (!entity) return null;
    if (entity.kind === "circle") {
      const c = rawPoint(entity.c);
      const index = layout.radiusIndex.get(entity.id);
      if (!c || index === undefined) return null;
      return { c, r: (x: Float64Array) => x[index] };
    }
    if (entity.kind === "arc") {
      const c = rawPoint(entity.c);
      const a = rawPoint(entity.a);
      if (!c || !a) return null;
      return { c, r: (x: Float64Array) => distance(a(x), c(x)) };
    }
    return null;
  };
  return { entity: (id) => entities.get(id), point, line, round };
}

function distance(p: Vec, q: Vec): number {
  return Math.hypot(p[0] - q[0], p[1] - q[1]);
}

/** Signed distance of `p` from the line through a and b (positive on the left of a→b). */
function signedLineDistance(p: Vec, a: Vec, b: Vec): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const length = Math.max(Math.hypot(dx, dy), MIN_LENGTH_MM);
  return (dx * (p[1] - a[1]) - dy * (p[0] - a[0])) / length;
}

function wrapAngle(radians: number): number {
  let a = radians % (2 * Math.PI);
  if (a > Math.PI) a -= 2 * Math.PI;
  if (a < -Math.PI) a += 2 * Math.PI;
  return a;
}

/** The residual functions of one constraint, or null when a reference does not resolve. */
function constraintRows(c: SkConstraint, r: Resolver): ((x: Float64Array) => number)[] | null {
  const [r0, r1, r2] = c.refs;
  const value = c.value ?? 0;
  const sign = c.sign ?? 1;
  switch (c.kind) {
    case "coincident": {
      const p = r.point(r0);
      const q = r.point(r1);
      if (!p || !q) return null;
      return [(x) => p(x)[0] - q(x)[0], (x) => p(x)[1] - q(x)[1]];
    }
    case "horizontal":
    case "vertical": {
      const axis = c.kind === "horizontal" ? 1 : 0;
      const line = c.refs.length === 1 ? r.line(r0) : null;
      const p = line ? line.a : r.point(r0);
      const q = line ? line.b : r.point(r1);
      if (!p || !q) return null;
      return [(x) => p(x)[axis] - q(x)[axis]];
    }
    case "parallel":
    case "perpendicular": {
      const l1 = r.line(r0);
      const l2 = r.line(r1);
      if (!l1 || !l2) return null;
      const parallel = c.kind === "parallel";
      return [
        (x) => {
          const a1 = l1.a(x);
          const b1 = l1.b(x);
          const a2 = l2.a(x);
          const b2 = l2.b(x);
          const d1: Vec = [b1[0] - a1[0], b1[1] - a1[1]];
          const d2: Vec = [b2[0] - a2[0], b2[1] - a2[1]];
          const scale = Math.max(Math.hypot(d1[0], d1[1]) * Math.hypot(d2[0], d2[1]), MIN_LENGTH_MM);
          return (parallel ? d1[0] * d2[1] - d1[1] * d2[0] : d1[0] * d2[0] + d1[1] * d2[1]) / scale;
        },
      ];
    }
    case "tangent": {
      const lineRef = r.line(r0) ? r0 : r.line(r1) ? r1 : null;
      if (lineRef) {
        const line = r.line(lineRef)!;
        const roundRef = lineRef === r0 ? r1 : r0;
        const round = r.round(roundRef);
        if (!round) return null;
        // An arc that shares an end point with the line: "distance from the
        // centre equals the radius" is a double root there (the error in the
        // touch point is the square root of the error in the distance), so
        // the tangency is stated as radius ⟂ line at the shared point.
        const lineEntity = r.entity(lineRef);
        const arcEntity = r.entity(roundRef);
        if (lineEntity?.kind === "line" && arcEntity?.kind === "arc") {
          const shared = [arcEntity.a, arcEntity.b].find((id) => id === lineEntity.a || id === lineEntity.b);
          const at = shared ? r.point(shared) : null;
          if (at) {
            return [
              (x) => {
                const a = line.a(x);
                const b = line.b(x);
                const p = at(x);
                const centre = round.c(x);
                const dx = b[0] - a[0];
                const dy = b[1] - a[1];
                return ((p[0] - centre[0]) * dx + (p[1] - centre[1]) * dy) / Math.max(Math.hypot(dx, dy), MIN_LENGTH_MM);
              },
            ];
          }
        }
        return [(x) => sign * signedLineDistance(round.c(x), line.a(x), line.b(x)) - round.r(x)];
      }
      const c1 = r.round(r0);
      const c2 = r.round(r1);
      if (!c1 || !c2) return null;
      // sign +1: the circles touch from outside; −1: one inside the other.
      return [
        (x) => {
          const gap = distance(c1.c(x), c2.c(x));
          return sign >= 0 ? gap - (c1.r(x) + c2.r(x)) : gap - Math.abs(c1.r(x) - c2.r(x));
        },
      ];
    }
    case "equal": {
      const l1 = r.line(r0);
      const l2 = r.line(r1);
      if (l1 && l2) return [(x) => distance(l1.a(x), l1.b(x)) - distance(l2.a(x), l2.b(x))];
      const c1 = r.round(r0);
      const c2 = r.round(r1);
      if (c1 && c2) return [(x) => c1.r(x) - c2.r(x)];
      return null;
    }
    case "pointOn": {
      const p = r.point(r0);
      if (!p) return null;
      const line = r.line(r1);
      if (line) return [(x) => signedLineDistance(p(x), line.a(x), line.b(x))];
      const round = r.round(r1);
      if (round) return [(x) => distance(p(x), round.c(x)) - round.r(x)];
      return null;
    }
    case "concentric": {
      const c1 = r.round(r0);
      const c2 = r.round(r1);
      if (!c1 || !c2) return null;
      return [(x) => c1.c(x)[0] - c2.c(x)[0], (x) => c1.c(x)[1] - c2.c(x)[1]];
    }
    case "midpoint": {
      const p = r.point(r0);
      const line = r.line(r1);
      if (!p || !line) return null;
      return [
        (x) => p(x)[0] - (line.a(x)[0] + line.b(x)[0]) / 2,
        (x) => p(x)[1] - (line.a(x)[1] + line.b(x)[1]) / 2,
      ];
    }
    case "symmetric": {
      const p = r.point(r0);
      const q = r.point(r1);
      const line = r.line(r2);
      if (!p || !q || !line) return null;
      return [
        // The midpoint of p–q lies on the mirror line…
        (x) => {
          const pp = p(x);
          const qq = q(x);
          return signedLineDistance([(pp[0] + qq[0]) / 2, (pp[1] + qq[1]) / 2], line.a(x), line.b(x));
        },
        // …and p–q is perpendicular to it.
        (x) => {
          const pp = p(x);
          const qq = q(x);
          const a = line.a(x);
          const b = line.b(x);
          const dx = b[0] - a[0];
          const dy = b[1] - a[1];
          return ((qq[0] - pp[0]) * dx + (qq[1] - pp[1]) * dy) / Math.max(Math.hypot(dx, dy), MIN_LENGTH_MM);
        },
      ];
    }
    case "collinear": {
      const l1 = r.line(r0);
      const l2 = r.line(r1);
      if (!l1 || !l2) return null;
      return [
        (x) => signedLineDistance(l2.a(x), l1.a(x), l1.b(x)),
        (x) => signedLineDistance(l2.b(x), l1.a(x), l1.b(x)),
      ];
    }
    case "fix": {
      const p = r.point(r0);
      const at = c.at;
      if (!p || !at) return null;
      return [(x) => p(x)[0] - at[0], (x) => p(x)[1] - at[1]];
    }
    case "distance": {
      if (c.refs.length === 1) {
        const line = r.line(r0);
        if (!line) return null;
        return [(x) => distance(line.a(x), line.b(x)) - value];
      }
      const line = r.line(r1);
      const p = r.point(r0);
      if (p && line) return [(x) => sign * signedLineDistance(p(x), line.a(x), line.b(x)) - value];
      const q = r.point(r1);
      if (!p || !q) return null;
      return [(x) => distance(p(x), q(x)) - value];
    }
    case "distanceX":
    case "distanceY": {
      const axis = c.kind === "distanceX" ? 0 : 1;
      const p = r.point(r0);
      const q = r.point(r1);
      if (!p || !q) return null;
      return [(x) => sign * (q(x)[axis] - p(x)[axis]) - value];
    }
    case "radius":
    case "diameter": {
      const round = r.round(r0);
      if (!round) return null;
      const factor = c.kind === "diameter" ? 2 : 1;
      return [(x) => factor * round.r(x) - value];
    }
    case "angle": {
      const l1 = r.line(r0);
      const l2 = r.line(r1);
      if (!l1 || !l2) return null;
      const target = (value * Math.PI) / 180;
      return [
        (x) => {
          const a1 = l1.a(x);
          const b1 = l1.b(x);
          const a2 = l2.a(x);
          const b2 = l2.b(x);
          const d1: Vec = [b1[0] - a1[0], b1[1] - a1[1]];
          const d2: Vec = [b2[0] - a2[0], b2[1] - a2[1]];
          const angle = Math.atan2(d1[0] * d2[1] - d1[1] * d2[0], d1[0] * d2[0] + d1[1] * d2[1]);
          return wrapAngle(angle - target);
        },
      ];
    }
  }
}

/** Assemble the unknowns and residual rows of a sketch. */
export function buildSystem(sketch: SketchData): SketchSystem {
  const { layout, initial } = buildLayout(sketch);
  const resolver = makeResolver(sketch, layout);
  const rows: ResidualRow[] = [];
  const danglingConstraintIds: string[] = [];
  for (const entity of sketch.entities) {
    if (entity.kind !== "arc") continue;
    const c = resolver.point(entity.c);
    const a = resolver.point(entity.a);
    const b = resolver.point(entity.b);
    if (!c || !a || !b) continue;
    rows.push({ owner: `arc:${entity.id}`, evaluate: (x) => distance(a(x), c(x)) - distance(b(x), c(x)) });
  }
  for (const constraint of sketch.constraints) {
    const fns = constraintRows(constraint, resolver);
    if (!fns) {
      danglingConstraintIds.push(constraint.id);
      continue;
    }
    for (const evaluate of fns) rows.push({ owner: constraint.id, evaluate });
  }
  return { layout, initial, rows, danglingConstraintIds };
}

/** Write solved unknowns back into a copy of the sketch. */
export function applySolution(sketch: SketchData, layout: VariableLayout, x: Float64Array): SketchData {
  return {
    ...sketch,
    points: sketch.points.map((point) => {
      const index = layout.pointIndex.get(point.id);
      return index === undefined ? point : { ...point, x: x[index], y: x[index + 1] };
    }),
    entities: sketch.entities.map((entity) => {
      if (entity.kind !== "circle") return entity;
      const index = layout.radiusIndex.get(entity.id);
      return index === undefined ? entity : { ...entity, r: x[index] };
    }),
  };
}

// ---------------------------------------------------------------------------
// Creating constraints from a selection
// ---------------------------------------------------------------------------

type RefClass = "point" | "line" | "round";

/** What a selected id is, for deciding which constraints apply. */
export function classifyRef(sketch: SketchData, ref: string): RefClass | null {
  if (ref === ORIGIN_POINT_ID || sketch.points.some((p) => p.id === ref)) return "point";
  const entity = sketch.entities.find((e) => e.id === ref);
  if (!entity) return null;
  if (entity.kind === "point") return "point";
  if (entity.kind === "line") return "line";
  return "round";
}

function pattern(sketch: SketchData, refs: string[]): string {
  return refs.map((ref) => classifyRef(sketch, ref)?.[0] ?? "?").join("");
}

/**
 * Put the selection in the order a constraint kind expects, or null when the
 * kind does not apply to it. (The order of clicking should not matter.)
 */
export function orderRefs(sketch: SketchData, kind: SkConstraintKind, refs: string[]): string[] | null {
  const byClass = (cls: RefClass) => refs.filter((ref) => classifyRef(sketch, ref) === cls);
  const points = byClass("point");
  const lines = byClass("line");
  const rounds = byClass("round");
  const shape = pattern(sketch, refs).split("").sort().join("");
  switch (kind) {
    case "coincident":
      return shape === "pp" ? points : null;
    case "horizontal":
    case "vertical":
      return shape === "l" ? lines : shape === "pp" ? points : null;
    case "parallel":
    case "perpendicular":
    case "collinear":
    case "angle":
      return shape === "ll" ? refs : null;
    case "tangent":
      return shape === "lr" ? [lines[0], rounds[0]] : shape === "rr" ? rounds : null;
    case "equal":
      return shape === "ll" ? lines : shape === "rr" ? rounds : null;
    case "pointOn":
      return shape === "lp" ? [points[0], lines[0]] : shape === "pr" ? [points[0], rounds[0]] : null;
    case "concentric":
      return shape === "rr" ? rounds : null;
    case "midpoint":
      return shape === "lp" ? [points[0], lines[0]] : null;
    case "symmetric":
      return shape === "lpp" ? [points[0], points[1], lines[0]] : null;
    case "fix":
      return shape === "p" ? points : null;
    case "distance":
      if (shape === "l") return lines;
      if (shape === "pp") return points;
      if (shape === "lp") return [points[0], lines[0]];
      // Centre-to-centre and centre-to-line distances.
      if (shape === "rr") return rounds;
      if (shape === "pr") return [points[0], rounds[0]];
      if (shape === "lr") return [rounds[0], lines[0]];
      return null;
    case "distanceX":
    case "distanceY":
      if (shape === "pp") return points;
      if (shape === "rr") return rounds;
      if (shape === "pr") return [points[0], rounds[0]];
      if (shape === "l") {
        const line = sketch.entities.find((e) => e.id === lines[0]);
        return line && line.kind === "line" ? [line.a, line.b] : null;
      }
      return null;
    case "radius":
    case "diameter":
      return shape === "r" ? rounds : null;
  }
}

/** A constraint that already holds at the current geometry evaluates to this. */
function currentRows(sketch: SketchData, constraint: SkConstraint): number[] | null {
  const { layout, initial } = buildLayout(sketch);
  const fns = constraintRows(constraint, makeResolver(sketch, layout));
  return fns ? fns.map((f) => f(initial)) : null;
}

/** The value a dimension of this kind would measure right now. */
export function measureDimension(sketch: SketchData, kind: SkConstraintKind, orderedRefs: string[]): number | null {
  const probe: SkConstraint = { id: "probe", kind, refs: orderedRefs, value: 0, sign: 1 };
  const rows = currentRows(sketch, probe);
  if (!rows) return null;
  const raw = rows[0];
  if (kind === "angle") return (raw * 180) / Math.PI;
  return raw;
}

export type MakeConstraintResult = { ok: true; constraint: SkConstraint } | { ok: false; messageHe: string };

/**
 * Build a constraint for a selection: orders the references, records which
 * mirror solution the current geometry is on, and takes the current measured
 * value for a dimension when none is given.
 */
export function makeConstraint(
  sketch: SketchData,
  kind: SkConstraintKind,
  refs: string[],
  value?: number
): MakeConstraintResult {
  const ordered = orderRefs(sketch, kind, refs);
  if (!ordered) return { ok: false, messageHe: "האילוץ אינו מתאים לישויות שנבחרו." };
  if (new Set(ordered).size !== ordered.length) return { ok: false, messageHe: "נבחרה אותה ישות פעמיים." };
  const constraint: SkConstraint = { id: newSketchId("c"), kind, refs: ordered };

  if (kind === "fix") {
    const { layout, initial } = buildLayout(sketch);
    const getter = makeResolver(sketch, layout).point(ordered[0]);
    if (!getter) return { ok: false, messageHe: "הנקודה לא נמצאה." };
    constraint.at = getter(initial);
    return { ok: true, constraint };
  }

  // Constraints with two mirror solutions: remember the side the sketch is on now.
  const signed =
    kind === "tangent" ||
    kind === "distanceX" ||
    kind === "distanceY" ||
    (kind === "distance" && ordered.length === 2 && classifyRef(sketch, ordered[1]) === "line");
  if (signed) {
    if (kind === "tangent" && classifyRef(sketch, ordered[0]) === "round") {
      // Circle–circle: external or internal, whichever is closer to holding.
      const outside = currentRows(sketch, { ...constraint, sign: 1 });
      const inside = currentRows(sketch, { ...constraint, sign: -1 });
      if (!outside || !inside) return { ok: false, messageHe: "הישויות לא נמצאו." };
      constraint.sign = Math.abs(outside[0]) <= Math.abs(inside[0]) ? 1 : -1;
    } else {
      const measured = measureDimension(
        sketch,
        kind === "tangent" ? "distance" : kind,
        kind === "tangent" ? [ordered[1], ordered[0]] : ordered
      );
      if (measured === null) return { ok: false, messageHe: "הישויות לא נמצאו." };
      constraint.sign = measured < 0 ? -1 : 1;
    }
  }

  if (isDimensionKind(kind)) {
    let measured = value;
    if (measured === undefined) {
      const current = measureDimension(sketch, kind, ordered);
      if (current === null) return { ok: false, messageHe: "הישויות לא נמצאו." };
      measured = kind === "angle" ? current : Math.abs(current);
    }
    const invalid = dimensionValueError(kind, ordered.length, measured);
    if (invalid) return { ok: false, messageHe: invalid };
    constraint.value = measured;
  }
  if (currentRows(sketch, constraint) === null) return { ok: false, messageHe: "הישויות לא נמצאו." };
  return { ok: true, constraint };
}

/** Hebrew reason a dimension value is not acceptable, or null. */
export function dimensionValueError(kind: SkConstraintKind, refCount: number, value: number): string | null {
  if (!Number.isFinite(value)) return "הערך אינו מספר.";
  if (kind === "angle") return Math.abs(value) > 360 ? "זווית חייבת להיות בין ‎-360° ל‎-360°." : null;
  if (value < 0) return "מידה אינה יכולה להיות שלילית.";
  const strictlyPositive = kind === "radius" || kind === "diameter" || (kind === "distance" && refCount === 1);
  if (strictlyPositive && value <= 0) return "המידה חייבת להיות גדולה מאפס.";
  if (value > 100000) return "המידה גדולה מדי.";
  return null;
}
