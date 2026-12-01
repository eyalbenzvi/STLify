/**
 * Properties components of the extension layer kinds owned by this area
 * (lib/geometry/registry/areas/sketch.ts). One line per kind:
 *
 *   loft: LoftLayerProps,
 *
 * See ./registry.ts. Only this area's owner edits this file.
 */

import { FeatureLayerProps } from "@/components/editor/sketch/FeatureForms";
import { SketchLayerProps } from "@/components/editor/sketch/SketchLayerProps";
import type { LayerKindPanels } from "./registry";

export const sketchLayerPanels: LayerKindPanels = {
  csketch: SketchLayerProps,
  extrudeFeature: FeatureLayerProps,
  revolveFeature: FeatureLayerProps,
};
