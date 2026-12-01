/**
 * Extension layer and modifier kinds owned by the editor operations (WP-E2).
 * One line per kind; see ../layerKinds.ts and ../modifierKinds.ts for how to
 * define one, and ../define.ts for the import rule that keeps this free of
 * import cycles. Only this area's owner edits this file.
 */

import { edgeChamferModifierKind, holeWizardModifierKind, ribModifierKind } from "../../operations/mechKinds";
import type { RegisteredLayerKind, RegisteredModifierKind } from "../define";

export const operationLayerKinds: RegisteredLayerKind[] = [];

export const operationModifierKinds: RegisteredModifierKind[] = [
  holeWizardModifierKind,
  edgeChamferModifierKind,
  ribModifierKind,
];
