/**
 * Properties components of the extension layer kinds owned by this area
 * (lib/geometry/registry/areas/operations.ts). One line per kind:
 *
 *   loft: LoftLayerProps,
 *
 * See ./registry.ts. Only this area's owner edits this file.
 */

import { SnapshotLayerProps } from "@/components/editor/mech/SnapshotLayerProps";
import type { LayerKindPanels } from "./registry";

export const operationLayerPanels: LayerKindPanels = {
  // Sweep and loft keep a copy of their sketches: say so where the body is edited.
  sweep: SnapshotLayerProps,
  loft: SnapshotLayerProps,
};
