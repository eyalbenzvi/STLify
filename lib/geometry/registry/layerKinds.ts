/**
 * Registry of EXTENSION layer kinds.
 *
 * The eight built-in layer types (base, text, svg, …) are handled by
 * explicit switches in designFile.ts, solids.ts, documentValidation.ts and
 * the properties panel, and stay there. Every one of those switches falls
 * through to this registry for a type it does not know, so a NEW layer kind
 * is one file plus one line — no shared switch is edited:
 *
 *  1. In the kind's own file, declare its layer type and register the type
 *     with the document model by declaration merging:
 *
 *       export interface LoftLayer extends Omit<LayerCommon, "type"> { type: "loft"; heightMm: number }
 *       declare module "@/types/design" {
 *         interface ExtensionLayerMap { loft: LoftLayer }
 *       }
 *       // import { defineLayerKind } from "@/lib/geometry/registry/define";
 *       export const loftLayerKind = defineLayerKind<LoftLayer>({
 *         type: "loft", nameHe: "לופט", icon: "◭",
 *         sanitize: (raw, common, h) => ({ ...common, type: "loft", heightMm: h.number(raw.heightMm, 10) }),
 *         build: (kernel, layer) => kernel.cube(...),
 *       });
 *
 *  2. Add `loftLayerKind` to the `layerKinds` array of the area file that
 *     owns it (./areas/sketch.ts or ./areas/operations.ts).
 *
 *  3. Optional UI: a properties component, one line in
 *     components/editor/kinds/ (see registry.ts there).
 *
 * This module runs in the geometry worker too: it must not import React.
 */

import { operationLayerKinds } from "./areas/operations";
import { sketchLayerKinds } from "./areas/sketch";
import type { RegisteredLayerKind } from "./define";

export {
  defineLayerKind,
  type ExtensionLayerShape,
  type LayerBuildContext,
  type LayerKindDefinition,
  type LayerSanitizeHelpers,
  type RegisteredLayerKind,
} from "./define";

/** Every extension layer kind, composed from the per-area lists. */
export const LAYER_KINDS: readonly RegisteredLayerKind[] = [...sketchLayerKinds, ...operationLayerKinds];

const byType = new Map(LAYER_KINDS.map((kind) => [kind.type, kind]));

/** The extension kind for a layer `type`, or undefined (built-in or unknown). */
export function findLayerKind(type: string): RegisteredLayerKind | undefined {
  return byType.get(type);
}
