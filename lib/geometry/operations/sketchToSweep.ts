/**
 * From the editor's sketches to what the sweep and the loft take: a closed
 * profile, a path of lines and arcs, and the second loft profile expressed
 * in the first one's plane.
 *
 * Runs in the geometry job (it needs the kernel to resolve a sketch into
 * contours); it is not reachable from the layer registry.
 */

import type { SketchEntity } from "@/types/design";
import type { Contour, GeometryKernel } from "../kernel";
import { sketchToContours } from "../sketch";
import { fmt, MechRefusal } from "./mechCommon";
import type { Pt, SweepPath, SweepSegment } from "./sweepLoft";

const WHAT = "הגוף לא נוצר.";

/** The closed contours of a sketch (outer outlines and holes). */
export function profileFromSketch(kernel: GeometryKernel, entities: SketchEntity[], roleHe: string): Contour[] {
  const contours = sketchToContours(kernel, entities);
  if (contours.length === 0) {
    throw new MechRefusal(WHAT, `${roleHe} ריק: אין בסקיצה צורה סגורה.`, [], "sketch/empty");
  }
  return contours;
}

/** One closed outline, for the loft. */
export function singleOutline(kernel: GeometryKernel, entities: SketchEntity[], roleHe: string): Pt[] {
  const contours = profileFromSketch(kernel, entities, roleHe);
  if (contours.length !== 1) {
    throw new MechRefusal(
      WHAT,
      `${roleHe} חייב להיות צורה סגורה אחת, בלי חורים ובלי חלקים נפרדים (נמצאו ${contours.length} קווי מתאר).`,
      [],
      "sketch/not-single"
    );
  }
  return contours[0];
}

const rotated = (x: number, y: number, cx: number, cy: number, degrees: number): Pt => {
  const a = (degrees * Math.PI) / 180;
  return [cx + x * Math.cos(a) - y * Math.sin(a), cy + x * Math.sin(a) + y * Math.cos(a)];
};

/** The path a sketch describes: it must hold exactly one line-like entity. */
export function pathFromSketch(entities: SketchEntity[]): SweepPath {
  if (entities.length !== 1) {
    throw new MechRefusal(
      WHAT,
      `המסלול חייב להיות קו אחד רציף; בסקיצה שנבחרה יש ${entities.length} צורות.`,
      [],
      "path/not-single"
    );
  }
  const entity = entities[0];
  const lines = (pts: Pt[], closed: boolean): SweepPath => {
    if (pts.length < 2) throw new MechRefusal(WHAT, "במסלול פחות משתי נקודות.", [], "path/empty");
    const segments: SweepSegment[] = pts.slice(1).map((to) => ({ kind: "line", to }));
    if (closed) segments.push({ kind: "line", to: pts[0] });
    return { start: pts[0], segments };
  };
  switch (entity.kind) {
    case "polyline":
      return lines(entity.points, entity.closed);
    case "bezier": {
      // Quadratic chain [p0, c0, p1, c1, p2…], sampled.
      const pts: Pt[] = [];
      const spans = Math.floor((entity.points.length - 1) / 2);
      for (let s = 0; s < spans; s++) {
        const [p0, c, p1] = [entity.points[s * 2], entity.points[s * 2 + 1], entity.points[s * 2 + 2]];
        for (let i = 0; i < 16; i++) {
          const t = i / 16;
          const m = 1 - t;
          pts.push([m * m * p0[0] + 2 * m * t * c[0] + t * t * p1[0], m * m * p0[1] + 2 * m * t * c[1] + t * t * p1[1]]);
        }
      }
      if (spans > 0) pts.push(entity.points[spans * 2]);
      return lines(pts, entity.closed);
    }
    case "circle": {
      const start: Pt = [entity.x + entity.radiusMm, entity.y];
      return { start, segments: [{ kind: "arc", to: start, center: [entity.x, entity.y], ccw: true }] };
    }
    case "polygon": {
      const pts: Pt[] = [];
      for (let i = 0; i < entity.sides; i++) {
        const a = (i / entity.sides) * Math.PI * 2;
        pts.push(rotated(entity.radiusMm * Math.cos(a), entity.radiusMm * Math.sin(a), entity.x, entity.y, entity.rotationDeg));
      }
      return lines(pts, true);
    }
    case "rectangle": {
      const hw = entity.widthMm / 2;
      const hh = entity.heightMm / 2;
      const r = Math.max(0, Math.min(entity.cornerRadiusMm, hw, hh));
      const at = (x: number, y: number) => rotated(x, y, entity.x, entity.y, entity.rotationDeg);
      if (r < 1e-6) return lines([at(-hw, -hh), at(hw, -hh), at(hw, hh), at(-hw, hh)], true);
      // Counter-clockwise: each side, then the arc round the next corner.
      const start = at(-hw + r, -hh);
      const segments: SweepSegment[] = [];
      const side = (x: number, y: number) => {
        const to = at(x, y);
        const last = segments.length > 0 ? segments[segments.length - 1].to : start;
        if (Math.hypot(to[0] - last[0], to[1] - last[1]) > 1e-6) segments.push({ kind: "line", to });
      };
      const corner = (x: number, y: number, cx: number, cy: number) => segments.push({ kind: "arc", to: at(x, y), center: at(cx, cy), ccw: true });
      side(hw - r, -hh);
      corner(hw, -hh + r, hw - r, -hh + r);
      side(hw, hh - r);
      corner(hw - r, hh, hw - r, hh - r);
      side(-hw + r, hh);
      corner(-hw, hh - r, -hw + r, hh - r);
      side(-hw, -hh + r);
      corner(-hw + r, -hh, -hw + r, -hh + r);
      segments[segments.length - 1].to = start;
      return { start, segments };
    }
    default:
      throw new MechRefusal(WHAT, "אליפסה אינה נתמכת כמסלול. נתמכים: קו שבור, מלבן (גם עם פינות מעוגלות), מעגל, מצולע.", [], "path/unsupported");
  }
}

/**
 * The second loft profile in the first one's frame. `relative` is the
 * column-major matrix taking the second sketch's coordinates to the first's.
 */
export function secondProfileInFirstPlane(outline: Pt[], relative: number[]): { outline: Pt[]; heightMm: number } {
  const m = relative;
  const zLength = Math.hypot(m[8], m[9], m[10]) || 1;
  const tilt = (Math.acos(Math.min(1, Math.abs(m[10]) / zLength)) * 180) / Math.PI;
  if (tilt > 0.5) {
    throw new MechRefusal(WHAT, `שני הפרופילים אינם על מישורים מקבילים (${fmt(tilt, tilt < 10 ? 1 : 0)}°).`, [], "loft/not-parallel");
  }
  let height = 0;
  const moved = outline.map(([x, y]): Pt => {
    height += m[2] * x + m[6] * y + m[14];
    return [m[0] * x + m[4] * y + m[12], m[1] * x + m[5] * y + m[13]];
  });
  return { outline: moved, heightMm: height / outline.length };
}
