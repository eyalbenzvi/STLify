/**
 * Constraint sketch: creating entities.
 *
 * Pure functions used by the sketch mode and by tests. An endpoint is either
 * a position (a new point is created) or the id of an existing point, which
 * is then SHARED — two lines that share a point are joined by construction
 * and need no coincident constraint.
 */

import { newSketchId, type SkConstraint, type SkEntity, type SkPoint, type SketchData } from "./types";

export type PointSpec = string | [number, number];

interface Draft {
  points: SkPoint[];
  entities: SkEntity[];
  constraints: SkConstraint[];
}

function draftOf(sketch: SketchData): Draft {
  return { points: [...sketch.points], entities: [...sketch.entities], constraints: [...sketch.constraints] };
}

function place(draft: Draft, spec: PointSpec): string {
  if (typeof spec === "string") return spec;
  const id = newSketchId("p");
  draft.points.push({ id, x: spec[0], y: spec[1] });
  return id;
}

export function addPoint(sketch: SketchData, at: PointSpec): { sketch: SketchData; entityId: string; pointId: string } {
  const draft = draftOf(sketch);
  const pointId = place(draft, at);
  const entityId = newSketchId("e");
  draft.entities.push({ id: entityId, kind: "point", p: pointId });
  return { sketch: draft, entityId, pointId };
}

export function addLine(
  sketch: SketchData,
  from: PointSpec,
  to: PointSpec
): { sketch: SketchData; entityId: string; a: string; b: string } {
  const draft = draftOf(sketch);
  const a = place(draft, from);
  const b = place(draft, to);
  const entityId = newSketchId("e");
  draft.entities.push({ id: entityId, kind: "line", a, b });
  return { sketch: draft, entityId, a, b };
}

export function addCircle(
  sketch: SketchData,
  centre: PointSpec,
  radiusMm: number
): { sketch: SketchData; entityId: string; c: string } {
  const draft = draftOf(sketch);
  const c = place(draft, centre);
  const entityId = newSketchId("e");
  draft.entities.push({ id: entityId, kind: "circle", c, r: radiusMm });
  return { sketch: draft, entityId, c };
}

/**
 * An arc counter-clockwise from `start` to `end` around `centre`. A new end
 * point is projected onto the start's radius so the arc is valid as created.
 */
export function addArc(
  sketch: SketchData,
  centre: PointSpec,
  start: PointSpec,
  end: PointSpec
): { sketch: SketchData; entityId: string; c: string; a: string; b: string } {
  const draft = draftOf(sketch);
  const c = place(draft, centre);
  const a = place(draft, start);
  const centrePoint = draft.points.find((p) => p.id === c);
  const startPoint = draft.points.find((p) => p.id === a);
  let endSpec = end;
  if (typeof endSpec !== "string" && centrePoint && startPoint) {
    const radius = Math.hypot(startPoint.x - centrePoint.x, startPoint.y - centrePoint.y);
    const dx = endSpec[0] - centrePoint.x;
    const dy = endSpec[1] - centrePoint.y;
    const length = Math.hypot(dx, dy);
    if (length > 1e-9) endSpec = [centrePoint.x + (dx / length) * radius, centrePoint.y + (dy / length) * radius];
  }
  const b = place(draft, endSpec);
  const entityId = newSketchId("e");
  draft.entities.push({ id: entityId, kind: "arc", c, a, b });
  return { sketch: draft, entityId, c, a, b };
}

/**
 * A rectangle as four lines sharing their corner points, constrained
 * horizontal / vertical — so it stays a rectangle while its size and
 * position remain free (4 degrees of freedom).
 */
export function addRectangle(
  sketch: SketchData,
  corner: [number, number],
  opposite: [number, number]
): { sketch: SketchData; lineIds: [string, string, string, string]; pointIds: [string, string, string, string] } {
  const draft = draftOf(sketch);
  const x0 = Math.min(corner[0], opposite[0]);
  const x1 = Math.max(corner[0], opposite[0]);
  const y0 = Math.min(corner[1], opposite[1]);
  const y1 = Math.max(corner[1], opposite[1]);
  const p0 = place(draft, [x0, y0]);
  const p1 = place(draft, [x1, y0]);
  const p2 = place(draft, [x1, y1]);
  const p3 = place(draft, [x0, y1]);
  const corners: [string, string, string, string] = [p0, p1, p2, p3];
  const lineIds = [0, 1, 2, 3].map((i) => {
    const id = newSketchId("e");
    draft.entities.push({ id, kind: "line", a: corners[i], b: corners[(i + 1) % 4] });
    draft.constraints.push({ id: newSketchId("c"), kind: i % 2 === 0 ? "horizontal" : "vertical", refs: [id] });
    return id;
  }) as [string, string, string, string];
  return { sketch: draft, lineIds, pointIds: corners };
}
