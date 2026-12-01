/**
 * Constraint sketch: the data model.
 *
 * A sketch is points, entities built on those points, and constraints
 * between them. Everything is plain JSON so it lives inside a layer and
 * round-trips through undo, the design file and the worker.
 *
 * Coordinates are millimetres in the sketch plane (u to the right, v up).
 * The stored point coordinates are the SOLVED ones: the solver runs when the
 * sketch is edited (lib/sketch/solver.ts) and its result is cached here, so
 * the document build never runs the solver.
 */

/** Id of the implicit, immovable origin point (0, 0). Never stored in `points`. */
export const ORIGIN_POINT_ID = "origin";

export interface SkPoint {
  id: string;
  x: number;
  y: number;
}

export type SkEntity =
  /** A stand-alone point (reference geometry; never part of a profile). */
  | { id: string; kind: "point"; p: string; construction?: boolean }
  | { id: string; kind: "line"; a: string; b: string; construction?: boolean }
  | { id: string; kind: "circle"; c: string; r: number; construction?: boolean }
  /** Counter-clockwise from `a` to `b` around `c`; radius is |a − c|. */
  | { id: string; kind: "arc"; c: string; a: string; b: string; construction?: boolean };

export type SkGeometricKind =
  | "coincident"
  | "horizontal"
  | "vertical"
  | "parallel"
  | "perpendicular"
  | "tangent"
  | "equal"
  | "pointOn"
  | "concentric"
  | "midpoint"
  | "symmetric"
  | "collinear"
  | "fix";

export type SkDimensionKind = "distance" | "distanceX" | "distanceY" | "radius" | "diameter" | "angle";

export type SkConstraintKind = SkGeometricKind | SkDimensionKind;

export const DIMENSION_KINDS: readonly SkDimensionKind[] = [
  "distance",
  "distanceX",
  "distanceY",
  "radius",
  "diameter",
  "angle",
];

export function isDimensionKind(kind: string): kind is SkDimensionKind {
  return (DIMENSION_KINDS as readonly string[]).includes(kind);
}

/**
 * A constraint or a dimension. `refs` are point ids and/or entity ids:
 *
 *  coincident [pt, pt] · horizontal/vertical [line] or [pt, pt] ·
 *  parallel/perpendicular/collinear [line, line] · equal [line, line] or
 *  [round, round] · tangent [line, round] or [round, round] ·
 *  pointOn [pt, line|round] · concentric [round, round] · midpoint [pt, line] ·
 *  symmetric [pt, pt, line] · fix [pt] ·
 *  distance [pt, pt] | [line] | [pt, line] · distanceX/Y [pt, pt] ·
 *  radius/diameter [round] · angle [line, line]
 *
 * ("round" = circle or arc; a circle or arc used where a point is expected
 * stands for its centre.)
 */
export interface SkConstraint {
  id: string;
  kind: SkConstraintKind;
  refs: string[];
  /** Dimensions: millimetres, or degrees for "angle". */
  value?: number;
  /**
   * Which of two mirror solutions the constraint was created on (side of a
   * line, internal/external tangency, left/right). Fixed when the constraint
   * is added so a later large change cannot flip the sketch to the other one.
   */
  sign?: number;
  /** fix: the pinned position. */
  at?: [number, number];
}

export interface SketchData {
  points: SkPoint[];
  entities: SkEntity[];
  constraints: SkConstraint[];
}

export function emptySketch(): SketchData {
  return { points: [], entities: [], constraints: [] };
}

export type SketchPlane = "xy" | "xz" | "yz";

/** Hebrew names of the constraint kinds, for lists and messages. */
export const CONSTRAINT_NAMES_HE: Record<SkConstraintKind, string> = {
  coincident: "חופף",
  horizontal: "אופקי",
  vertical: "אנכי",
  parallel: "מקביל",
  perpendicular: "ניצב",
  tangent: "משיק",
  equal: "שווה",
  pointOn: "נקודה־על",
  concentric: "קונצנטרי",
  midpoint: "אמצע",
  symmetric: "סימטרי",
  collinear: "קו־לינארי",
  fix: "קיבוע",
  distance: "מרחק",
  distanceX: "מרחק אופקי",
  distanceY: "מרחק אנכי",
  radius: "רדיוס",
  diameter: "קוטר",
  angle: "זווית",
};

export const ENTITY_NAMES_HE: Record<SkEntity["kind"], string> = {
  point: "נקודה",
  line: "קו",
  circle: "מעגל",
  arc: "קשת",
};

/** "קו 2", "מעגל 1" — the entity's ordinal among entities of its kind. */
export function entityLabelHe(sketch: SketchData, id: string): string {
  if (id === ORIGIN_POINT_ID) return "ראשית";
  const target = sketch.entities.find((e) => e.id === id);
  if (target) {
    let ordinal = 0;
    for (const entity of sketch.entities) {
      if (entity.kind === target.kind) ordinal++;
      if (entity.id === id) break;
    }
    return `${ENTITY_NAMES_HE[target.kind]} ${ordinal}`;
  }
  const pointIndex = sketch.points.findIndex((p) => p.id === id);
  if (pointIndex >= 0) return `נקודה ${pointIndex + 1}`;
  return "ישות שנמחקה";
}

/** "מקביל (קו 2, קו 5)" or "המידה 40 מ״מ (קו 1)". */
export function constraintLabelHe(sketch: SketchData, constraint: SkConstraint): string {
  const refs = constraint.refs.map((ref) => entityLabelHe(sketch, ref)).join(", ");
  if (isDimensionKind(constraint.kind)) {
    const unit = constraint.kind === "angle" ? "°" : " מ״מ";
    return `${CONSTRAINT_NAMES_HE[constraint.kind]} ${formatNumber(constraint.value ?? 0)}${unit} (${refs})`;
  }
  return `${CONSTRAINT_NAMES_HE[constraint.kind]} (${refs})`;
}

/** Up to 3 decimals, no trailing zeros. */
export function formatNumber(value: number): string {
  return String(Math.round(value * 1000) / 1000);
}

let sketchIdCounter = 0;

/** Ids unique within a sketch (and across sketches of one session). */
export function newSketchId(prefix: "p" | "e" | "c"): string {
  sketchIdCounter += 1;
  return `${prefix}${Date.now().toString(36)}${sketchIdCounter.toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`;
}
