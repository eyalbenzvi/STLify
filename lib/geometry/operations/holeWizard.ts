/**
 * Hole wizard (F-22): through, blind, counterbored, countersunk and heat-set
 * insert holes for metric screws M2–M8, drilled perpendicular to a FLAT face.
 *
 * Three things here differ from "subtract a cylinder":
 *
 *  1. The hole polygon CIRCUMSCRIBES the nominal circle. A cylinder is a
 *     polygon; the usual tessellation puts its vertices on the circle, so its
 *     flats are inside it and a pin of the nominal diameter does not pass.
 *     Here the flats touch the circle and the vertices lie outside it.
 *  2. The position is a stored pick (point + normal) that is re-found on the
 *     body at every rebuild, refined by two numeric offsets in the face's own
 *     axes. If the face is gone or turned, the hole fails with a message.
 *  3. The hole is refused when it would leave less than the minimum wall, or
 *     break out of a side wall, anywhere along its depth.
 *
 * Tables: docs/ROADMAP-PLAN.md §8.4.
 */

import type { GeometryKernel, Solid } from "../kernel";
import {
  circumscribedRadius,
  classifyPlanarDisc,
  fmt,
  frameFromNormal,
  frameInverseMatrix,
  frameMatrix,
  frameToWorld,
  MECH_SETTINGS,
  MechRefusal,
  resolvePick,
  segmentsForSagitta,
  signedDistanceToSection,
  type Frame,
  type MechFix,
  type MechSettings,
  type V3,
} from "./mechCommon";

// ---------------------------------------------------------------------------
// Tables
// ---------------------------------------------------------------------------

export const HOLE_SIZES = ["M2", "M2.5", "M3", "M4", "M5", "M6", "M8"] as const;
export type MetricSize = (typeof HOLE_SIZES)[number];
export type HoleSize = MetricSize | "custom";

export const HOLE_TYPES = ["through", "blind", "counterbore", "countersink", "insert"] as const;
export type HoleType = (typeof HOLE_TYPES)[number];

export const HOLE_TYPE_NAMES_HE: Record<HoleType, string> = {
  through: "עובר",
  blind: "עיוור (עומק קבוע)",
  counterbore: "עם שקע לראש בורג",
  countersink: "עם קונוס 90°",
  insert: "לתותב חום",
};

/** Screw thread diameter, mm. */
export const THREAD_DIAMETER_MM: Record<MetricSize, number> = {
  M2: 2,
  "M2.5": 2.5,
  M3: 3,
  M4: 4,
  M5: 5,
  M6: 6,
  M8: 8,
};

/** Clearance hole, ISO 273 medium series. */
export const CLEARANCE_DIAMETER_MM: Record<MetricSize, number> = {
  M2: 2.4,
  "M2.5": 2.9,
  M3: 3.4,
  M4: 4.5,
  M5: 5.5,
  M6: 6.6,
  M8: 9.0,
};

/** Counterbore diameter for an ISO 4762 socket-head cap screw. */
export const COUNTERBORE_DIAMETER_MM: Partial<Record<MetricSize, number>> = {
  M3: 6.5,
  M4: 8,
  M5: 10,
  M6: 11,
  M8: 15,
};

/** Countersink diameter at the surface, 90° included angle. */
export const COUNTERSINK_DIAMETER_MM: Partial<Record<MetricSize, number>> = {
  M3: 6.72,
  M4: 8.96,
  M5: 11.2,
  M6: 13.44,
  M8: 17.92,
};

/**
 * Counterbore depth: the ISO 4762 head is as tall as the thread diameter;
 * this much more sinks it just below the surface (mm).
 */
export const COUNTERBORE_HEAD_ALLOWANCE_MM = 0.4;

/** Included angle of the countersink (°). */
export const COUNTERSINK_ANGLE_DEG = 90;

/** One row of a heat-set insert table. */
export interface InsertRow {
  /** Hole diameter the vendor asks for, before the process allowance (mm). */
  holeDiameterMm: number;
  /** Insert length (mm). The hole is made this much + the extra depth. */
  lengthMm: number;
}

export interface InsertVendor {
  id: string;
  nameHe: string;
  rows: Record<MetricSize, InsertRow>;
}

/**
 * Heat-set inserts, by vendor. The DEFAULT values follow a common brass
 * insert; they are editable in the editor (and stored there), because insert
 * dimensions differ between vendors. The modifier stores the two numbers it
 * was created with, so a design file does not depend on this table.
 */
export const DEFAULT_INSERT_VENDORS: InsertVendor[] = [
  {
    id: "generic",
    nameHe: "יצרן נפוץ (פליז, מחורץ)",
    rows: {
      M2: { holeDiameterMm: 3.2, lengthMm: 4.0 },
      "M2.5": { holeDiameterMm: 4.0, lengthMm: 5.7 },
      M3: { holeDiameterMm: 4.0, lengthMm: 5.7 },
      M4: { holeDiameterMm: 5.6, lengthMm: 8.1 },
      M5: { holeDiameterMm: 6.4, lengthMm: 9.5 },
      M6: { holeDiameterMm: 8.0, lengthMm: 12.7 },
      M8: { holeDiameterMm: 9.7, lengthMm: 12.7 },
    },
  },
];

/** Added to an insert hole diameter: holes print undersized in MJF (mm). */
export const INSERT_MJF_ALLOWANCE_MM = 0.1;
/** Added to the insert length to get the hole depth (mm). */
export const INSERT_EXTRA_DEPTH_MM = 1;

// ---------------------------------------------------------------------------
// Specification -> dimensions
// ---------------------------------------------------------------------------

export interface HoleSpec {
  holeType: HoleType;
  size: HoleSize;
  /** Used when `size` is "custom" (mm). */
  customDiameterMm: number;
  /**
   * Depth of a blind hole; for a counterbored or countersunk hole the depth
   * of the pilot, where 0 means "through all" (mm).
   */
  depthMm: number;
  /** Heat-set insert: the vendor's hole diameter, without allowance (mm). */
  insertDiameterMm: number;
  /** Heat-set insert length (mm). */
  insertLengthMm: number;
  /** Process allowance added to the insert hole diameter (mm). */
  allowanceMm: number;
}

export interface HoleDimensions {
  /** Diameter of the main bore (mm). */
  diameterMm: number;
  /** Depth of the main bore, or null for "through all" (mm). */
  depthMm: number | null;
  counterboreDiameterMm: number | null;
  counterboreDepthMm: number | null;
  countersinkDiameterMm: number | null;
  /** Depth of the countersink cone (mm). */
  countersinkDepthMm: number | null;
  /** One line for the panel and the modifier list. */
  summaryHe: string;
}

const sizeLabel = (spec: HoleSpec): string => (spec.size === "custom" ? `Ø${fmt(spec.customDiameterMm)}` : spec.size);

/** Look the hole up in the tables. Throws when the table has no value. */
export function resolveHoleDimensions(spec: HoleSpec): HoleDimensions {
  const custom = spec.size === "custom";
  const base: HoleDimensions = {
    diameterMm: custom ? spec.customDiameterMm : CLEARANCE_DIAMETER_MM[spec.size as MetricSize],
    depthMm: null,
    counterboreDiameterMm: null,
    counterboreDepthMm: null,
    countersinkDiameterMm: null,
    countersinkDepthMm: null,
    summaryHe: "",
  };
  const pilotDepth = spec.depthMm > 0 ? spec.depthMm : null;
  const depthHe = (depth: number | null) => (depth === null ? "דרך הכול" : `בעומק ${fmt(depth)} מ״מ`);

  switch (spec.holeType) {
    case "through":
      base.summaryHe = `${sizeLabel(spec)} עובר: חור Ø${fmt(base.diameterMm)}, דרך הכול`;
      break;
    case "blind":
      base.depthMm = spec.depthMm;
      base.summaryHe = `${sizeLabel(spec)} עיוור: חור Ø${fmt(base.diameterMm)} בעומק ${fmt(spec.depthMm)} מ״מ`;
      break;
    case "counterbore": {
      const diameter = custom ? undefined : COUNTERBORE_DIAMETER_MM[spec.size as MetricSize];
      if (diameter === undefined) {
        throw new MechRefusal(
          "החור לא נוצר.",
          `בטבלת השקעים (ISO 4762) אין ערך ל-${sizeLabel(spec)}. הטבלה מכסה M3 עד M8.`,
          [{ labelHe: "בחר M3", patch: { size: "M3" } }],
          "hole/no-table"
        );
      }
      base.depthMm = pilotDepth;
      base.counterboreDiameterMm = diameter;
      base.counterboreDepthMm = THREAD_DIAMETER_MM[spec.size as MetricSize] + COUNTERBORE_HEAD_ALLOWANCE_MM;
      base.summaryHe = `${sizeLabel(spec)} עם שקע: חור Ø${fmt(base.diameterMm)} ${depthHe(pilotDepth)}, שקע Ø${fmt(diameter)} בעומק ${fmt(base.counterboreDepthMm)} מ״מ`;
      break;
    }
    case "countersink": {
      const diameter = custom ? undefined : COUNTERSINK_DIAMETER_MM[spec.size as MetricSize];
      if (diameter === undefined) {
        throw new MechRefusal(
          "החור לא נוצר.",
          `בטבלת הקונוסים (90°) אין ערך ל-${sizeLabel(spec)}. הטבלה מכסה M3 עד M8.`,
          [{ labelHe: "בחר M3", patch: { size: "M3" } }],
          "hole/no-table"
        );
      }
      base.depthMm = pilotDepth;
      base.countersinkDiameterMm = diameter;
      base.countersinkDepthMm =
        (diameter - base.diameterMm) / 2 / Math.tan((COUNTERSINK_ANGLE_DEG / 2) * (Math.PI / 180));
      base.summaryHe = `${sizeLabel(spec)} עם קונוס 90°: חור Ø${fmt(base.diameterMm)} ${depthHe(pilotDepth)}, קונוס Ø${fmt(diameter, 2)}`;
      break;
    }
    case "insert":
      base.diameterMm = spec.insertDiameterMm + spec.allowanceMm;
      base.depthMm = spec.insertLengthMm + INSERT_EXTRA_DEPTH_MM;
      base.summaryHe = `${sizeLabel(spec)} לתותב חום: חור Ø${fmt(base.diameterMm)} בעומק ${fmt(base.depthMm)} מ״מ`;
      break;
  }

  if (!(base.diameterMm >= 0.5 && base.diameterMm <= 100)) {
    throw new MechRefusal("החור לא נוצר.", "קוטר החור חייב להיות בין 0.5 ל-100 מ״מ.", [], "hole/diameter");
  }
  if (base.depthMm !== null && !(base.depthMm > 0)) {
    throw new MechRefusal("החור לא נוצר.", "עומק החור חייב להיות גדול מאפס.", [], "hole/depth");
  }
  return base;
}

// ---------------------------------------------------------------------------
// Drilling
// ---------------------------------------------------------------------------

export interface HolePlacement {
  /** The stored pick, in the layer's local frame. */
  point: V3;
  normal: V3;
  /** Offsets from the pick along the face's own axes (mm). */
  u: number;
  v: number;
}

export interface HoleOutcome {
  solid: Solid;
  dimensions: HoleDimensions;
  warningsHe: string[];
  volumeBeforeMm3: number;
  volumeAfterMm3: number;
  /** Segments of the main bore polygon. */
  segments: number;
  /** Hole centre and axis as resolved on the body (axis leaves the body). */
  center: V3;
  axis: V3;
}

/** Radius of the hole at a depth below the surface (depth >= 0). */
function radiusAtDepth(dims: HoleDimensions, depth: number): number {
  const bore = dims.diameterMm / 2;
  if (dims.counterboreDiameterMm !== null && dims.counterboreDepthMm !== null && depth < dims.counterboreDepthMm) {
    return dims.counterboreDiameterMm / 2;
  }
  if (dims.countersinkDiameterMm !== null && dims.countersinkDepthMm !== null && depth < dims.countersinkDepthMm) {
    const t = depth / dims.countersinkDepthMm;
    return dims.countersinkDiameterMm / 2 + (bore - dims.countersinkDiameterMm / 2) * t;
  }
  return bore;
}

interface WallFinding {
  /** Material left beside the hole (mm); <= 0 means it breaks out. */
  remainingMm: number;
  depthMm: number;
}

/**
 * Walk down the hole axis through cross-sections of the body and find the
 * place where the least material is left beside the hole.
 *
 * In each section `s` is the signed distance from the axis to the outline
 * (positive inside material). With hole radius r and required wall w:
 *   s >= r + w   the hole is surrounded by enough material;
 *   s <= -r      the hole passes through air there (a cavity, or below the part);
 *   otherwise    the hole is only PARTLY in material.
 * Partly-in-material is normal where the hole enters or leaves through a
 * surface that crosses the axis (a slanted exit): there `s` changes quickly
 * with depth. Along a side wall `s` stays put — that is a breakout or a thin
 * wall, and it is refused.
 */
function findThinnestWall(
  local: Solid,
  dims: HoleDimensions,
  checkDepthMm: number,
  wallMm: number,
  settings: MechSettings
): WallFinding | null {
  const steps = Math.max(8, Math.min(64, Math.ceil(checkDepthMm / 0.25)));
  const step = checkDepthMm / steps;
  const s: number[] = [];
  for (let i = 0; i < steps; i++) {
    const depth = (i + 0.5) * step;
    s.push(signedDistanceToSection(local.slicePolygons(-depth), 0, 0));
  }
  const minSlope = 1 / Math.tan((settings.sideWallAngleDeg * Math.PI) / 180);
  let worst: WallFinding | null = null;
  for (let i = 0; i < steps; i++) {
    const depth = (i + 0.5) * step;
    const r = radiusAtDepth(dims, depth);
    if (s[i] >= r + wallMm - 1e-6 || s[i] <= -r) continue;
    // Is the outline sweeping across the hole here (an exit), or standing still?
    const next = i + 1 < steps ? s[i + 1] : -Infinity;
    const slope = Math.abs(s[i] - next) / step;
    if (slope >= minSlope * 0.9) continue;
    const remaining = s[i] - r;
    if (!worst || remaining < worst.remainingMm) worst = { remainingMm: remaining, depthMm: depth };
  }
  return worst;
}

/**
 * Drill one hole. CONSUMES `solid` on success; on a refusal the solid is left
 * alive for the caller (which owns it).
 */
export function drillHole(
  kernel: GeometryKernel,
  solid: Solid,
  spec: HoleSpec,
  placement: HolePlacement,
  settings: MechSettings = MECH_SETTINGS
): HoleOutcome {
  const dims = resolveHoleDimensions(spec);
  const warningsHe: string[] = [];

  // 1. Re-find the pick, then move to the hole centre inside the face.
  const hit = resolvePick(solid, placement.point, placement.normal, "חור", settings);
  const pickFrame = frameFromNormal(hit.point, hit.normal);
  const frame: Frame = { ...pickFrame, origin: frameToWorld(pickFrame, placement.u, placement.v) };

  // 2. The whole mouth of the hole must sit on one flat face.
  const mouthRadius = Math.max(dims.diameterMm, dims.counterboreDiameterMm ?? 0, dims.countersinkDiameterMm ?? 0) / 2;
  const flatness = classifyPlanarDisc(solid, frame, hit, mouthRadius, settings);
  if (flatness === "bent") {
    throw new MechRefusal(
      "החור לא נוצר.",
      "כאן הפאה אינה ישרה. חור נקדח רק בפאה ישרה, כדי שיהיה ניצב לה.",
      [{ labelHe: "בחר נקודה אחרת" }],
      "hole/not-planar"
    );
  }
  if (flatness === "miss") {
    throw new MechRefusal(
      "החור לא נוצר.",
      `פתח החור (Ø${fmt(mouthRadius * 2)}) חורג מגבול הפאה הישרה שנבחרה.`,
      [{ labelHe: "הזז את החור פנימה" }],
      "hole/off-face"
    );
  }

  // 3. Walls along the depth, in the hole's own frame (axis = Z, mouth at 0).
  const local = solid.duplicate().transform(frameInverseMatrix(frame));
  let cutDepth: number;
  try {
    const materialDepth = -local.boundingBox().min.z;
    const through = dims.depthMm === null;
    const checkDepth = through ? materialDepth : Math.min(dims.depthMm as number, materialDepth);
    const wallMm = spec.holeType === "insert" ? settings.insertWallMm : settings.minWallMm;
    const finding = checkDepth > 0 ? findThinnestWall(local, dims, checkDepth, wallMm, settings) : null;
    if (finding) {
      const remaining = Math.max(0, finding.remainingMm);
      const moveBy = Math.ceil((wallMm - finding.remainingMm) * 10) / 10;
      if (spec.holeType === "insert") {
        throw new MechRefusal(
          "החור לא נוצר.",
          `אין מספיק חומר סביב התותב: נדרשת דופן של ${fmt(wallMm)} מ״מ, ויש ${fmt(remaining)}.`,
          [{ labelHe: `הזז את החור ${fmt(moveBy)} מ״מ פנימה` }],
          "hole/thin-wall"
        );
      }
      const safeDepth = Math.floor((finding.depthMm - 0.5) * 10) / 10;
      const fixes: MechFix[] = [{ labelHe: `הזז את החור ${fmt(moveBy)} מ״מ פנימה` }];
      if (through && safeDepth >= 1) {
        fixes.push({ labelHe: `עומק קבוע ${fmt(safeDepth)} מ״מ`, patch: { holeType: "blind", depthMm: safeDepth } });
      }
      throw new MechRefusal(
        "החור לא נוצר.",
        finding.remainingMm <= 0
          ? `${through ? "חור עובר" : "החור"} יפרוץ את הדופן הצדדית בעומק ${fmt(finding.depthMm)} מ״מ. הזיזו אותו ${fmt(moveBy)} מ״מ פנימה${through ? ", או בחרו עומק קבוע" : ""}.`
          : `${through ? "חור עובר" : "החור"} יפרוץ את הדופן הצדדית (נשארים ${fmt(remaining)} מ״מ, המינימום ${fmt(wallMm)}). הזיזו אותו ${fmt(moveBy)} מ״מ פנימה${through ? ", או בחרו עומק קבוע" : ""}.`,
        fixes,
        finding.remainingMm <= 0 ? "hole/breakout" : "hole/thin-wall"
      );
    }

    if (through) {
      cutDepth = materialDepth + settings.overcutMm;
    } else {
      cutDepth = dims.depthMm as number;
      // What is left under a blind hole, measured on the axis.
      const below = signedBelow(local, cutDepth);
      if (cutDepth >= materialDepth || below === 0) {
        warningsHe.push("עומק החור גדול מעובי החומר: החור יוצא עובר.");
      } else if (below !== null && below < settings.minWallMm) {
        warningsHe.push(`מתחת לחור נשארים ${fmt(below, 2)} מ״מ בלבד (המינימום ${fmt(settings.minWallMm)}).`);
      }
    }
    // The seat of a screw head (counterbore or countersink) needs material
    // under it: with none it is just a wider hole, and the screw has nothing
    // to clamp on.
    const seatDepth = dims.counterboreDepthMm ?? dims.countersinkDepthMm;
    if (seatDepth !== null && seatDepth !== undefined) {
      const seatNameHe = dims.counterboreDepthMm !== null ? "השקע" : "הקונוס";
      const under = signedBelow(local, seatDepth);
      if (under === 0 || under === null) {
        throw new MechRefusal(
          "החור לא נוצר.",
          `${seatNameHe} בעומק ${fmt(seatDepth)} מ״מ עובר את כל עובי החומר כאן, ולא נשאר מושב לראש הבורג. בחרו בורג קטן יותר או פאה עבה יותר.`,
          [{ labelHe: "בחר גודל קטן יותר" }, { labelHe: "בחר נקודה אחרת" }],
          "hole/no-seat"
        );
      }
      if (under < settings.minWallMm) {
        warningsHe.push(`מתחת ל${seatNameHe.slice(1)} נשארים ${fmt(under, 2)} מ״מ בלבד (המינימום ${fmt(settings.minWallMm)}): מושב ראש הבורג דק.`);
      }
    }
  } finally {
    local.dispose();
  }

  // 4. The cutter, built around the origin and then moved onto the face.
  const segments = segmentsForSagitta(dims.diameterMm / 2, settings.sagittaMm);
  const over = settings.overcutMm;
  const ring = (radius: number, count: number) => circumscribedRadius(radius, count, settings.inscribedSafetyMm);
  let cutter = kernel
    .cylinder(ring(dims.diameterMm / 2, segments), cutDepth + over, segments)
    .translate(0, 0, -cutDepth);
  if (dims.counterboreDiameterMm !== null && dims.counterboreDepthMm !== null) {
    const count = segmentsForSagitta(dims.counterboreDiameterMm / 2, settings.sagittaMm);
    cutter = cutter.union(
      kernel
        .cylinder(ring(dims.counterboreDiameterMm / 2, count), dims.counterboreDepthMm + over, count)
        .translate(0, 0, -dims.counterboreDepthMm)
    );
  }
  if (dims.countersinkDiameterMm !== null && dims.countersinkDepthMm !== null) {
    const count = segmentsForSagitta(dims.countersinkDiameterMm / 2, settings.sagittaMm);
    // The cone continues past the surface at the same angle, so the overcut
    // does not put a step at the mouth.
    const slope = (dims.countersinkDiameterMm - dims.diameterMm) / 2 / dims.countersinkDepthMm;
    cutter = cutter.union(
      kernel
        .cone(
          ring(dims.diameterMm / 2, count),
          ring(dims.countersinkDiameterMm / 2 + over * slope, count),
          dims.countersinkDepthMm + over,
          count
        )
        .translate(0, 0, -dims.countersinkDepthMm)
    );
  }
  cutter = cutter.transform(frameMatrix(frame));

  const volumeBefore = solid.volumeMm3();
  const keep = solid.duplicate();
  const result = solid.subtract(cutter);
  if (result.status() !== "NoError" || result.isEmpty() || !(result.volumeMm3() < volumeBefore - 1e-9)) {
    result.dispose();
    // Hand the caller's body back in place of the consumed one.
    throw new HoleFailedKeep(keep);
  }
  keep.dispose();
  return {
    solid: result,
    dimensions: dims,
    warningsHe,
    volumeBeforeMm3: volumeBefore,
    volumeAfterMm3: result.volumeMm3(),
    segments,
    center: frame.origin,
    axis: frame.n,
  };
}

/** Material thickness on the axis below `depth`, or null when there is none. */
function signedBelow(local: Solid, depth: number): number | null {
  const box = local.boundingBox();
  const hits = local.rayCast({ x: 0, y: 0, z: -depth }, { x: 0, y: 0, z: box.min.z - 1 });
  if (hits.length === 0) return 0;
  // Odd number of crossings below the bottom = the bottom is in material.
  return hits.length % 2 === 1 ? hits[0].distance : null;
}

/**
 * Internal: the boolean itself failed after consuming the body. Carries a
 * live copy so `drillHoleSafe` can give the body back.
 */
class HoleFailedKeep extends Error {
  constructor(readonly keep: Solid) {
    super("hole boolean failed");
  }
}

/**
 * `drillHole` with the modifier contract: CONSUMES `solid` whatever happens,
 * and throws a MechRefusal when the hole is refused.
 */
export function drillHoleConsuming(
  kernel: GeometryKernel,
  solid: Solid,
  spec: HoleSpec,
  placement: HolePlacement,
  settings: MechSettings = MECH_SETTINGS
): HoleOutcome {
  try {
    return drillHole(kernel, solid, spec, placement, settings);
  } catch (err) {
    solid.dispose();
    if (err instanceof HoleFailedKeep) {
      err.keep.dispose();
      throw new MechRefusal("החור לא נוצר.", "החור אינו נוגע בגוף, ולכן לא ישנה דבר.", [], "hole/no-effect");
    }
    throw err;
  }
}
