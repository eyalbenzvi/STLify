/**
 * The design operations (hole, chamfer, rib, shell) of a layer and what the
 * last build made of each: shared by the mechanical-design panel and the
 * timeline, so both say the same thing about the same operation.
 */

import type { DesignLayer, ModelIssue } from "@/types/design";
import { describeModifier, MODIFIER_NAMES_HE, type Modifier } from "@/lib/geometry/modifiers";

/** Modifier kinds listed as "design operations" of a layer. */
export const MECH_KINDS: ReadonlySet<string> = new Set(["holeWizard", "edgeChamfer", "rib", "shell", "fillet"]);

export type MechOperationState = "ok" | "failed" | "off";

export const MECH_STATE_HE: Record<MechOperationState, string> = {
  ok: "תקינה",
  failed: "נכשלה",
  off: "כבויה",
};

export interface MechOperation {
  modifier: Modifier;
  nameHe: string;
  describeHe: string;
  state: MechOperationState;
  /** Why it failed, without the operation's name in front. */
  reasonHe: string | null;
}

/**
 * The failure of exactly this modifier. Issues carry the modifier's id; an
 * issue without one (an older cached build) is matched by layer and name.
 */
function failureOf(layer: DesignLayer, modifier: Modifier, issues: readonly ModelIssue[]): ModelIssue | undefined {
  const nameHe = MODIFIER_NAMES_HE[modifier.kind];
  return issues.find((issue) => {
    if (issue.code !== "modifier/failed") return false;
    if (issue.modifierId !== undefined) return issue.modifierId === modifier.id && (issue.layerId ?? layer.id) === layer.id;
    return issue.titleHe.includes(`"${layer.name}"`) && issue.detailHe.startsWith(`${nameHe}:`);
  });
}

export function mechOperationsOf(layer: DesignLayer, issues: readonly ModelIssue[]): MechOperation[] {
  const out: MechOperation[] = [];
  for (const modifier of layer.modifiers ?? []) {
    if (!MECH_KINDS.has(modifier.kind)) continue;
    const nameHe = MODIFIER_NAMES_HE[modifier.kind];
    const failure = modifier.enabled ? failureOf(layer, modifier, issues) : undefined;
    out.push({
      modifier,
      nameHe,
      describeHe: describeModifier(modifier),
      state: failure ? "failed" : modifier.enabled ? "ok" : "off",
      reasonHe: failure ? failure.detailHe.replace(`${nameHe}: `, "") : null,
    });
  }
  return out;
}
