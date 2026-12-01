/**
 * The constraint-sketch layer kind ("csketch").
 *
 * A NEW kind next to the older filled-primitive "sketch" layer, which keeps
 * working unchanged. A constraint sketch is reference geometry: it has no
 * body of its own; extrude and revolve features (./featureLayers.ts) turn its
 * closed profile into one.
 *
 * Import rule (lib/geometry/registry/define.ts): helpers from registry/define
 * only; everything else from the geometry pipeline as types.
 */

import type { LayerCommon } from "@/types/design";
import { defineLayerKind } from "@/lib/geometry/registry/define";
import {
  isDimensionKind,
  type SkConstraint,
  type SkConstraintKind,
  type SkEntity,
  type SkPoint,
  type SketchData,
  type SketchPlane,
  CONSTRAINT_NAMES_HE,
  ORIGIN_POINT_ID,
} from "./types";

export const CSKETCH_TYPE = "csketch";

export interface ConstraintSketchLayer extends Omit<LayerCommon, "type"> {
  type: "csketch";
  /** Datum plane the sketch lies on. */
  plane: SketchPlane;
  /** Offset of the plane along its positive axis, mm. */
  planeOffsetMm: number;
  /** Entities, constraints, and the SOLVED point coordinates. */
  sketch: SketchData;
}

declare module "@/types/design" {
  interface ExtensionLayerMap {
    csketch: ConstraintSketchLayer;
  }
}

/** Caps for untrusted files: far above any hand-drawn sketch. */
const MAX_POINTS = 4000;
const MAX_ENTITIES = 2000;
const MAX_CONSTRAINTS = 4000;
const MAX_COORDINATE_MM = 1e6;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function idOf(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 && value.length <= 48 && /^[A-Za-z0-9_-]+$/.test(value)
    ? value
    : null;
}

function coordinate(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= MAX_COORDINATE_MM ? value : null;
}

/** Rebuild sketch data from untrusted input; anything malformed is dropped and counted. */
export function sanitizeSketchData(raw: unknown): { sketch: SketchData; dropped: number } {
  const sketch: SketchData = { points: [], entities: [], constraints: [] };
  let dropped = 0;
  if (!isRecord(raw)) return { sketch, dropped };

  const pointIds = new Set<string>();
  for (const item of Array.isArray(raw.points) ? raw.points.slice(0, MAX_POINTS) : []) {
    const id = isRecord(item) ? idOf(item.id) : null;
    const x = isRecord(item) ? coordinate(item.x) : null;
    const y = isRecord(item) ? coordinate(item.y) : null;
    if (!id || x === null || y === null || id === ORIGIN_POINT_ID || pointIds.has(id)) {
      dropped++;
      continue;
    }
    pointIds.add(id);
    sketch.points.push({ id, x, y } satisfies SkPoint);
  }
  const hasPoint = (value: unknown): value is string =>
    typeof value === "string" && (pointIds.has(value) || value === ORIGIN_POINT_ID);

  const entityIds = new Set<string>();
  for (const item of Array.isArray(raw.entities) ? raw.entities.slice(0, MAX_ENTITIES) : []) {
    const id = isRecord(item) ? idOf(item.id) : null;
    if (!isRecord(item) || !id || entityIds.has(id) || pointIds.has(id)) {
      dropped++;
      continue;
    }
    const construction = item.construction === true ? { construction: true } : {};
    let entity: SkEntity | null = null;
    if (item.kind === "point" && hasPoint(item.p)) entity = { id, kind: "point", p: item.p, ...construction };
    else if (item.kind === "line" && hasPoint(item.a) && hasPoint(item.b)) {
      entity = { id, kind: "line", a: item.a, b: item.b, ...construction };
    } else if (item.kind === "circle" && hasPoint(item.c)) {
      const r = coordinate(item.r);
      if (r !== null && r > 0) entity = { id, kind: "circle", c: item.c, r, ...construction };
    } else if (item.kind === "arc" && hasPoint(item.c) && hasPoint(item.a) && hasPoint(item.b)) {
      entity = { id, kind: "arc", c: item.c, a: item.a, b: item.b, ...construction };
    }
    if (!entity) {
      dropped++;
      continue;
    }
    entityIds.add(id);
    sketch.entities.push(entity);
  }

  const constraintIds = new Set<string>();
  for (const item of Array.isArray(raw.constraints) ? raw.constraints.slice(0, MAX_CONSTRAINTS) : []) {
    const id = isRecord(item) ? idOf(item.id) : null;
    const kind = isRecord(item) && typeof item.kind === "string" ? item.kind : "";
    const refs = isRecord(item) && Array.isArray(item.refs) ? item.refs : [];
    const validRefs =
      refs.length >= 1 &&
      refs.length <= 3 &&
      refs.every((ref) => typeof ref === "string" && (hasPoint(ref) || entityIds.has(ref)));
    if (!isRecord(item) || !id || constraintIds.has(id) || !(kind in CONSTRAINT_NAMES_HE) || !validRefs) {
      dropped++;
      continue;
    }
    const constraint: SkConstraint = { id, kind: kind as SkConstraintKind, refs: refs as string[] };
    if (isDimensionKind(kind)) {
      const value = coordinate(item.value);
      if (value === null) {
        dropped++;
        continue;
      }
      constraint.value = value;
    }
    if (item.sign === 1 || item.sign === -1) constraint.sign = item.sign;
    if (kind === "fix") {
      const at = Array.isArray(item.at) ? item.at : [];
      const x = coordinate(at[0]);
      const y = coordinate(at[1]);
      if (x === null || y === null) {
        dropped++;
        continue;
      }
      constraint.at = [x, y];
    }
    constraintIds.add(id);
    sketch.constraints.push(constraint);
  }
  return { sketch, dropped };
}

export const constraintSketchLayerKind = defineLayerKind<ConstraintSketchLayer>({
  type: "csketch",
  nameHe: "סקיצה במידות",
  icon: "✎",
  sanitize: (raw, common, helpers) => {
    const { sketch, dropped } = sanitizeSketchData(raw.sketch);
    if (dropped > 0) helpers.warningsHe.push(`${dropped} רכיבי סקיצה לא תקינים דולגו בשכבה "${common.name}"`);
    return {
      ...common,
      type: "csketch",
      plane: raw.plane === "xz" || raw.plane === "yz" ? raw.plane : "xy",
      planeOffsetMm: Math.max(-10000, Math.min(helpers.number(raw.planeOffsetMm, 0), 10000)),
      sketch,
    };
  },
  // Reference geometry: features built FROM the sketch make the bodies.
  build: () => null,
});

export function isConstraintSketchLayer(layer: { type: string }): layer is ConstraintSketchLayer {
  return layer.type === CSKETCH_TYPE;
}
