/**
 * Creating sketch and feature layers (used by the editor panels and tests).
 */

import { identityTransform, newId } from "@/types/design";
import type { ExtrudeDirection, ExtrudeFeatureLayer, RevolveFeatureLayer } from "./featureLayers";
import type { ConstraintSketchLayer } from "./sketchLayer";
import type { SketchData, SketchPlane } from "./types";

interface CommonOptions {
  name: string;
  materialSlotId: string;
}

function common(options: CommonOptions) {
  return {
    id: newId("layer"),
    name: options.name,
    visible: true,
    locked: false,
    materialSlotId: options.materialSlotId,
    transform: identityTransform(),
    previewOpacity: 1,
  };
}

export function makeSketchLayer(
  options: CommonOptions & { sketch: SketchData; plane?: SketchPlane; planeOffsetMm?: number; bindings?: Record<string, string> }
): ConstraintSketchLayer {
  return {
    ...common(options),
    type: "csketch",
    plane: options.plane ?? "xy",
    planeOffsetMm: options.planeOffsetMm ?? 0,
    sketch: options.sketch,
    ...(options.bindings ? { bindings: options.bindings } : {}),
  };
}

export interface FeatureTarget {
  /** The body to add to or cut from; omit for a new body (add only). */
  targetId?: string | null;
  mode: "add" | "cut";
}

function mergeFields(target: FeatureTarget): Pick<ExtrudeFeatureLayer, "mergeInto"> {
  return target.targetId ? { mergeInto: { layerId: target.targetId, mode: target.mode } } : {};
}

export function makeExtrudeLayer(
  options: CommonOptions &
    FeatureTarget & { sketchId: string; depthMm: number; direction?: ExtrudeDirection; throughAll?: boolean; bindings?: Record<string, string> }
): ExtrudeFeatureLayer {
  return {
    ...common(options),
    type: "extrudeFeature",
    inputs: [options.sketchId],
    ...mergeFields(options),
    depthMm: options.depthMm,
    direction: options.direction ?? "one",
    throughAll: options.throughAll ?? false,
    ...(options.bindings ? { bindings: options.bindings } : {}),
  };
}

export function makeRevolveLayer(
  options: CommonOptions & FeatureTarget & { sketchId: string; axis: string; angleDeg: number; bindings?: Record<string, string> }
): RevolveFeatureLayer {
  return {
    ...common(options),
    type: "revolveFeature",
    inputs: [options.sketchId],
    ...mergeFields(options),
    axis: options.axis,
    angleDeg: options.angleDeg,
    ...(options.bindings ? { bindings: options.bindings } : {}),
  };
}
