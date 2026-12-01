/**
 * Extension layer and modifier kinds owned by the parametric sketch core (WP-E1).
 * One line per kind; see ../layerKinds.ts and ../modifierKinds.ts for how to
 * define one, and ../define.ts for the import rule that keeps this free of
 * import cycles. Only this area's owner edits this file.
 */

import { extrudeFeatureLayerKind, revolveFeatureLayerKind } from "@/lib/sketch/featureLayers";
import { constraintSketchLayerKind } from "@/lib/sketch/sketchLayer";
import type { RegisteredLayerKind, RegisteredModifierKind } from "../define";

export const sketchLayerKinds: RegisteredLayerKind[] = [
  constraintSketchLayerKind,
  extrudeFeatureLayerKind,
  revolveFeatureLayerKind,
];

export const sketchModifierKinds: RegisteredModifierKind[] = [];
