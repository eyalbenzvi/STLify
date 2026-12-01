/**
 * How an extension layer kind or modifier kind is DEFINED: the definition
 * types and the two `define…` helpers.
 *
 * Kept free of any import of the composed registries (./layerKinds.ts,
 * ./modifierKinds.ts, ./areas/*): a kind's file imports its helper from HERE,
 * and the registries import the kind's file — importing the helper from the
 * registry instead would be an import cycle that fails at start-up.
 *
 * For the same reason a kind's file must import ../modifiers,
 * ../solids, ../buildDocument and lib/serialization/designFile as TYPES only
 * (`import type`): those modules import the registries.
 */

import type { CombineMode, DesignDocument, LayerCommon } from "@/types/design";
import type { GeometryKernel, Solid } from "../kernel";
import type { ExtensionModifierMap, ModifierContext } from "../modifiers";
import type { ValidationIssue } from "../types";

// ---------------------------------------------------------------------------
// Layer kinds
// ---------------------------------------------------------------------------

/** A layer of an extension kind: the common fields plus its own `type`. */
export type ExtensionLayerShape = Omit<LayerCommon, "type"> & { type: string };

/** Helpers handed to `sanitize`, the same ones the built-in kinds use. */
export interface LayerSanitizeHelpers {
  /** A finite number from untrusted input, or the fallback. */
  number: (value: unknown, fallback: number) => number;
  /** A string from untrusted input, cut to `maxLength`, or the fallback. */
  string: (value: unknown, fallback: string, maxLength?: number) => string;
  /** The file's `combine` value, already validated. */
  combine: CombineMode;
  /** Mesh ids in the file -> ids in this session's mesh store. */
  meshIdMap: ReadonlyMap<string, string>;
  /** Push a Hebrew message to tell the user something was dropped or fixed. */
  warningsHe: string[];
}

export interface LayerBuildContext {
  /** How the layer joins the base, already resolved for the document's mode. */
  effectiveCombine: "raised" | "engraved" | "inlay" | "standalone";
}

export interface LayerKindDefinition<L extends ExtensionLayerShape> {
  /** The layer's `type` discriminant. Must not collide with a built-in type. */
  type: L["type"];
  /** Name shown in the layer list. */
  nameHe: string;
  /** One glyph for the layer list. */
  icon?: string;
  /**
   * Rebuild a layer of this kind from UNTRUSTED file content. `common` holds
   * the already-sanitized shared fields (id, name, transform, modifiers…).
   * Return null to drop the layer (push the reason to `helpers.warningsHe`).
   */
  sanitize: (raw: Record<string, unknown>, common: Omit<LayerCommon, "type">, helpers: LayerSanitizeHelpers) => L | null;
  /** The layer's body in its local space, or null for "nothing to build". */
  build: (kernel: GeometryKernel, layer: L, context: LayerBuildContext) => Promise<Solid | null> | Solid | null;
  /** Document-validation issues for a visible layer of this kind. */
  validate?: (layer: L, document: DesignDocument) => ValidationIssue[];
}

/** A definition with its layer type erased, as the registry stores it. */
export type RegisteredLayerKind = LayerKindDefinition<ExtensionLayerShape>;

/** Type-checks a definition against its own layer type, then erases it. */
export function defineLayerKind<L extends ExtensionLayerShape>(definition: LayerKindDefinition<L>): RegisteredLayerKind {
  return definition as unknown as RegisteredLayerKind;
}

// ---------------------------------------------------------------------------
// Modifier kinds
// ---------------------------------------------------------------------------

/** The parameters of a modifier of an extension kind (without id/enabled). */
export type ExtensionModifierShape = { kind: string };

export interface ModifierKindDefinition<P extends ExtensionModifierShape> {
  kind: P["kind"];
  /** Name shown in the stack and in the "add modifier" menu. */
  nameHe: string;
  /** Parameters of a freshly added modifier. */
  createDefault: () => P;
  /** A short Hebrew summary of the settings, for the stack list. */
  describe: (modifier: P) => string;
  /**
   * Apply to the layer's body. CONSUMES `solid` and returns a new one; throw
   * an OpError (or any Error) to report a failure — the stack then continues
   * from the last good body. Push non-fatal notes to `warningsHe`.
   */
  apply: (kernel: GeometryKernel, solid: Solid, modifier: P, warningsHe: string[], context: ModifierContext) => Solid;
}

export type RegisteredModifierKind = ModifierKindDefinition<ExtensionModifierShape>;

/** Type-checks a definition against its declared parameters, then erases them. */
export function defineModifierKind<K extends keyof ExtensionModifierMap>(
  definition: ExtensionModifierMap[K] extends ExtensionModifierShape ? ModifierKindDefinition<ExtensionModifierMap[K]> : never
): RegisteredModifierKind {
  return definition as unknown as RegisteredModifierKind;
}
