/**
 * Properties-panel components of EXTENSION layer kinds.
 *
 * The data side of a kind (sanitize, build, validate) lives in
 * lib/geometry/registry/layerKinds.ts, which also runs in the geometry worker
 * and so cannot import React. The component that edits a layer of that kind
 * is registered here instead: one line in the area file that owns the kind
 * (./sketchPanels.ts or ./operationPanels.ts), keyed by the layer `type`.
 *
 * A kind with no entry simply shows the shared controls (pivot, material,
 * opacity, transform), like any layer.
 */

import type { ComponentType } from "react";
import type { DesignDocument, DesignLayer } from "@/types/design";
import { operationLayerPanels } from "./operationPanels";
import { sketchLayerPanels } from "./sketchPanels";

export interface LayerKindPanelProps {
  document: DesignDocument;
  /** The selected layer; the component narrows it to its own kind. */
  layer: DesignLayer;
  /** Patch the layer as one undoable step, labelled for the history list. */
  onUpdate: (patch: Partial<DesignLayer>, labelHe: string) => void;
}

export type LayerKindPanels = Record<string, ComponentType<LayerKindPanelProps>>;

/** Layer `type` -> its properties component. */
export const LAYER_KIND_PANELS: LayerKindPanels = { ...sketchLayerPanels, ...operationLayerPanels };
