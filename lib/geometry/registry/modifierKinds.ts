/**
 * Registry of EXTENSION modifier kinds.
 *
 * The ten built-in modifiers (fillet, shell, twist, …) are handled by the
 * switches in ../modifiers.ts and stay there. Those switches, the design-file
 * sanitizer and the modifier menu all fall through to this registry for a
 * kind they do not know, so a NEW modifier is one file plus one line:
 *
 *  1. In the modifier's own file, declare its parameters and register the
 *     type with the modifier union by declaration merging:
 *
 *       declare module "@/lib/geometry/modifiers" {
 *         interface ExtensionModifierMap { draft: { kind: "draft"; angleDeg: number } }
 *       }
 *       // import { defineModifierKind } from "@/lib/geometry/registry/define";
 *       export const draftModifierKind = defineModifierKind<"draft">({
 *         kind: "draft", nameHe: "שיפוע שליפה",
 *         createDefault: () => ({ kind: "draft", angleDeg: 2 }),
 *         describe: (m) => `${m.angleDeg}°`,
 *         apply: (kernel, solid, m) => ...,   // consumes `solid`, returns a new one
 *       });
 *
 *  2. Add `draftModifierKind` to the `modifierKinds` array of the area file
 *     that owns it (./areas/sketch.ts or ./areas/operations.ts).
 *
 * Nothing else: the modifier appears in the "add modifier" menu, is saved and
 * loaded (numeric and string parameters are copied over the defaults, like
 * the built-in ones), and its parameters are editable in the generic dialog.
 *
 * This module runs in the geometry worker too: it must not import React.
 */

import { operationModifierKinds } from "./areas/operations";
import { sketchModifierKinds } from "./areas/sketch";
import type { RegisteredModifierKind } from "./define";

export {
  defineModifierKind,
  type ExtensionModifierShape,
  type ModifierKindDefinition,
  type RegisteredModifierKind,
} from "./define";

/** Every extension modifier kind, composed from the per-area lists. */
export const MODIFIER_KINDS: readonly RegisteredModifierKind[] = [...sketchModifierKinds, ...operationModifierKinds];

const byKind = new Map(MODIFIER_KINDS.map((kind) => [kind.kind, kind]));

/** The extension kind for a modifier `kind`, or undefined (built-in or unknown). */
export function findModifierKind(kind: string): RegisteredModifierKind | undefined {
  return byKind.get(kind);
}
