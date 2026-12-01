/**
 * A constraint sketch as 3D polylines, for showing it in the viewport when
 * its layer is selected. A sketch has no body, so without this it is
 * invisible outside sketch mode.
 */

import { planeMatrix } from "./plane";
import type { ConstraintSketchLayer } from "./sketchLayer";
import { ORIGIN_POINT_ID } from "./types";

export type Point3 = [number, number, number];

const CIRCLE_STEPS = 48;

export interface SketchPolyline {
  points: Point3[];
  construction: boolean;
}

export function sketchPolylines(layer: ConstraintSketchLayer): SketchPolyline[] {
  const m = planeMatrix(layer.plane, layer.planeOffsetMm);
  const t = layer.transform;
  const to3 = (u: number, v: number): Point3 => [
    m[0] * u + m[4] * v + m[12] + (t?.x ?? 0),
    m[1] * u + m[5] * v + m[13] + (t?.y ?? 0),
    m[2] * u + m[6] * v + m[14] + (t?.z ?? 0),
  ];
  const points = new Map(layer.sketch.points.map((p) => [p.id, [p.x, p.y] as [number, number]]));
  points.set(ORIGIN_POINT_ID, [0, 0]);
  const out: SketchPolyline[] = [];
  for (const entity of layer.sketch.entities) {
    const construction = entity.construction === true;
    if (entity.kind === "line") {
      const a = points.get(entity.a);
      const b = points.get(entity.b);
      if (a && b) out.push({ points: [to3(a[0], a[1]), to3(b[0], b[1])], construction });
    } else if (entity.kind === "circle") {
      const c = points.get(entity.c);
      if (!c) continue;
      const ring: Point3[] = [];
      for (let i = 0; i <= CIRCLE_STEPS; i++) {
        const angle = (i / CIRCLE_STEPS) * Math.PI * 2;
        ring.push(to3(c[0] + entity.r * Math.cos(angle), c[1] + entity.r * Math.sin(angle)));
      }
      out.push({ points: ring, construction });
    } else if (entity.kind === "arc") {
      const c = points.get(entity.c);
      const a = points.get(entity.a);
      const b = points.get(entity.b);
      if (!c || !a || !b) continue;
      const r = Math.hypot(a[0] - c[0], a[1] - c[1]);
      const start = Math.atan2(a[1] - c[1], a[0] - c[0]);
      let sweep = Math.atan2(b[1] - c[1], b[0] - c[0]) - start;
      // Counter-clockwise from a to b, as the profile extraction reads it.
      if (sweep <= 0) sweep += Math.PI * 2;
      const steps = Math.max(2, Math.ceil((sweep / (Math.PI * 2)) * CIRCLE_STEPS));
      const arc: Point3[] = [];
      for (let i = 0; i <= steps; i++) {
        const angle = start + (sweep * i) / steps;
        arc.push(to3(c[0] + r * Math.cos(angle), c[1] + r * Math.sin(angle)));
      }
      out.push({ points: arc, construction });
    }
  }
  return out;
}
