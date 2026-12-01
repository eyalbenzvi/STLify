/**
 * Extrude and revolve features: a closed sketch profile turned into a body
 * through the existing kernel.extrude / kernel.revolve.
 *
 * A feature layer names its sketch in `inputs[0]`; the document build hands
 * it the resolved sketch (lib/sketch/timeline.ts). With `mergeInto` the
 * feature's body is added to or cut from another layer's body; without it,
 * it is a part of its own.
 *
 * Nothing is repaired on the way: an open or self-crossing profile, a
 * profile across the revolve axis, or an axis line that no longer exists
 * stops the feature with the reason.
 *
 * Import rule (lib/geometry/registry/define.ts): helpers from registry/define
 * only; everything else from the geometry pipeline as types.
 */

import type { LayerCommon } from "@/types/design";
import type { GeometryKernel, Solid } from "@/lib/geometry/kernel";
import { defineLayerKind } from "@/lib/geometry/registry/define";
import { planeMatrix } from "./plane";
import { DEFAULT_PROFILE_SETTINGS, circleSegments, extractProfile, type Contour2 } from "./profile";
import { isConstraintSketchLayer, type ConstraintSketchLayer } from "./sketchLayer";
import { FeatureError, resolvedInputsOf } from "./timeline";

/**
 * Length of a "through all" cut, each way from the sketch plane. Far larger
 * than any build volume the app knows (the MJF chamber is 380 mm).
 */
export const THROUGH_ALL_SPAN_MM = 2000;

export const EXTRUDE_DEPTH_RANGE_MM = { min: 0.1, max: 1000 } as const;
export const REVOLVE_ANGLE_RANGE_DEG = { min: 1, max: 360 } as const;

export type ExtrudeDirection = "one" | "symmetric" | "reverse";

export interface ExtrudeFeatureLayer extends Omit<LayerCommon, "type"> {
  type: "extrudeFeature";
  depthMm: number;
  /** "one": along the plane normal; "reverse": against it; "symmetric": half each way. */
  direction: ExtrudeDirection;
  /** Cut only: ignore the depth and cut through everything. */
  throughAll: boolean;
}

export interface RevolveFeatureLayer extends Omit<LayerCommon, "type"> {
  type: "revolveFeature";
  /** "u" / "v": the sketch's own axes through its origin; otherwise the id of a line in the sketch. */
  axis: string;
  angleDeg: number;
}

declare module "@/types/design" {
  interface ExtensionLayerMap {
    extrudeFeature: ExtrudeFeatureLayer;
    revolveFeature: RevolveFeatureLayer;
  }
}

export type SketchFeatureLayer = ExtrudeFeatureLayer | RevolveFeatureLayer;

export function isSketchFeatureLayer(layer: { type: string }): layer is SketchFeatureLayer {
  return layer.type === "extrudeFeature" || layer.type === "revolveFeature";
}

/** The feature's sketch, as resolved by the document build. */
function sketchOf(layer: SketchFeatureLayer): ConstraintSketchLayer {
  const input = resolvedInputsOf(layer)[0];
  if (!input || !input.layer) {
    throw new FeatureError(`הסקיצה ש"${layer.name}" נבנה ממנה כבר אינה קיימת בעיצוב.`);
  }
  if (!isConstraintSketchLayer(input.layer)) {
    throw new FeatureError(`"${layer.name}" מפנה לשכבה שאינה סקיצה במידות.`);
  }
  return input.layer;
}

function closedProfile(sketch: ConstraintSketchLayer): Contour2[] {
  const profile = extractProfile(sketch.sketch, DEFAULT_PROFILE_SETTINGS);
  if (!profile.ok) throw new FeatureError(profile.messageHe);
  return profile.contours;
}

export function buildExtrudeFeature(kernel: GeometryKernel, layer: ExtrudeFeatureLayer): Solid {
  const sketch = sketchOf(layer);
  const contours = closedProfile(sketch);
  const cutsThrough = layer.throughAll && layer.mergeInto?.mode === "cut";
  if (!cutsThrough && !(layer.depthMm >= EXTRUDE_DEPTH_RANGE_MM.min && layer.depthMm <= EXTRUDE_DEPTH_RANGE_MM.max)) {
    throw new FeatureError(
      `עומק ההוצאה חייב להיות בין ${EXTRUDE_DEPTH_RANGE_MM.min} ל־${EXTRUDE_DEPTH_RANGE_MM.max} מ״מ (הערך כעת: ${layer.depthMm}).`
    );
  }
  let solid: Solid;
  if (cutsThrough) {
    solid = kernel.extrude(contours, THROUGH_ALL_SPAN_MM * 2).translate(0, 0, -THROUGH_ALL_SPAN_MM);
  } else {
    solid = kernel.extrude(contours, layer.depthMm);
    if (layer.direction === "symmetric") solid = solid.translate(0, 0, -layer.depthMm / 2);
    else if (layer.direction === "reverse") solid = solid.translate(0, 0, -layer.depthMm);
  }
  return solid.transform(planeMatrix(sketch.plane, sketch.planeOffsetMm));
}

/** The revolve axis in sketch coordinates: a point on it and its unit direction. */
function revolveAxis(layer: RevolveFeatureLayer, sketch: ConstraintSketchLayer): { origin: [number, number]; direction: [number, number] } {
  if (layer.axis === "u") return { origin: [0, 0], direction: [1, 0] };
  if (layer.axis === "v") return { origin: [0, 0], direction: [0, 1] };
  const entity = sketch.sketch.entities.find((e) => e.id === layer.axis);
  if (!entity || entity.kind !== "line") {
    // Never fall back to some other line: the part would silently change.
    throw new FeatureError(
      `"${layer.name}" נכשל: הקו ששימש ציר סיבוב כבר אינו קיים בסקיצה "${sketch.name}". בחרו ציר מחדש.`
    );
  }
  const a = sketch.sketch.points.find((p) => p.id === entity.a) ?? { x: 0, y: 0 };
  const b = sketch.sketch.points.find((p) => p.id === entity.b) ?? { x: 0, y: 0 };
  const length = Math.hypot(b.x - a.x, b.y - a.y);
  if (length < 1e-9) throw new FeatureError("לקו ששימש ציר סיבוב אין אורך.");
  return { origin: [a.x, a.y], direction: [(b.x - a.x) / length, (b.y - a.y) / length] };
}

/** How far the profile may reach across the axis before it counts as crossing it, mm. */
const AXIS_TOLERANCE_MM = 1e-6;

export function buildRevolveFeature(kernel: GeometryKernel, layer: RevolveFeatureLayer): Solid {
  const sketch = sketchOf(layer);
  if (!(layer.angleDeg >= REVOLVE_ANGLE_RANGE_DEG.min && layer.angleDeg <= REVOLVE_ANGLE_RANGE_DEG.max)) {
    throw new FeatureError(
      `זווית הסיבוב חייבת להיות בין ${REVOLVE_ANGLE_RANGE_DEG.min}° ל־${REVOLVE_ANGLE_RANGE_DEG.max}° (הערך כעת: ${layer.angleDeg}).`
    );
  }
  const axis = revolveAxis(layer, sketch);
  // The axis line itself must not be part of the profile it revolves.
  const profileSketch =
    layer.axis === "u" || layer.axis === "v"
      ? sketch
      : {
          ...sketch,
          sketch: {
            ...sketch.sketch,
            entities: sketch.sketch.entities.map((e) => (e.id === layer.axis ? { ...e, construction: true } : e)),
          },
        };
  const contours = closedProfile(profileSketch);

  const [dx, dy] = axis.direction;
  // Radial direction: to the right of the axis; flipped below if the profile is on the left.
  let nx = dy;
  let ny = -dx;
  let min = Infinity;
  let max = -Infinity;
  for (const contour of contours) {
    for (const [x, y] of contour) {
      const radial = (x - axis.origin[0]) * nx + (y - axis.origin[1]) * ny;
      min = Math.min(min, radial);
      max = Math.max(max, radial);
    }
  }
  if (min < -AXIS_TOLERANCE_MM && max > AXIS_TOLERANCE_MM) {
    throw new FeatureError("הפרופיל חוצה את ציר הסיבוב. הזיזו אותו לצד אחד של הציר.");
  }
  const flipped = max <= AXIS_TOLERANCE_MM;
  if (flipped) {
    nx = -nx;
    ny = -ny;
  }
  const radius = Math.max(Math.abs(min), Math.abs(max));
  if (radius < AXIS_TOLERANCE_MM) throw new FeatureError("הפרופיל מונח כולו על ציר הסיבוב.");

  const mapped = contours.map((contour) => {
    const points = contour.map(([x, y]): [number, number] => [
      Math.max(0, (x - axis.origin[0]) * nx + (y - axis.origin[1]) * ny),
      (x - axis.origin[0]) * dx + (y - axis.origin[1]) * dy,
    ]);
    // Mirroring the radial direction reverses the winding; restore it.
    return flipped ? points.reverse() : points;
  });

  const solid = kernel.revolve(mapped, layer.angleDeg, circleSegments(radius, DEFAULT_PROFILE_SETTINGS));
  // The kernel revolves around its Z with the radius along X. Place that
  // frame on the sketch: X → radial direction, Z → the axis, Y = Z × X.
  const cross = dx * ny - dy * nx;
  const toSketch = [nx, ny, 0, 0, 0, 0, cross, 0, dx, dy, 0, 0, axis.origin[0], axis.origin[1], 0, 1];
  return solid.transform(toSketch).transform(planeMatrix(sketch.plane, sketch.planeOffsetMm));
}

export const extrudeFeatureLayerKind = defineLayerKind<ExtrudeFeatureLayer>({
  type: "extrudeFeature",
  nameHe: "הוצאה",
  icon: "⇪",
  sanitize: (raw, common, helpers) => ({
    ...common,
    type: "extrudeFeature",
    depthMm: Math.max(0, Math.min(helpers.number(raw.depthMm, 10), 100000)),
    direction: raw.direction === "symmetric" || raw.direction === "reverse" ? raw.direction : "one",
    throughAll: raw.throughAll === true,
  }),
  build: (kernel, layer) => buildExtrudeFeature(kernel, layer),
});

export const revolveFeatureLayerKind = defineLayerKind<RevolveFeatureLayer>({
  type: "revolveFeature",
  nameHe: "סיבוב",
  icon: "⟳",
  sanitize: (raw, common, helpers) => ({
    ...common,
    type: "revolveFeature",
    axis: helpers.string(raw.axis, "v", 48),
    angleDeg: Math.max(0, Math.min(helpers.number(raw.angleDeg, 360), 360)),
  }),
  build: (kernel, layer) => buildRevolveFeature(kernel, layer),
});
