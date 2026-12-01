/**
 * Editing sketch dimensions, with expressions.
 *
 * A dimension's value can be a number or an expression over the document's
 * parameters. The expression lives in the layer's `bindings` table under the
 * nested path of the dimension; the dimension itself always stores the last
 * SOLVED number, and the point coordinates stored next to it are the
 * solution for exactly that number.
 *
 * The solver therefore runs here — when a dimension is edited, and when a
 * parameter it depends on changes (`resolveDocumentSketches`) — and never
 * during the document build.
 */

import type { DesignDocument, DesignLayer } from "@/types/design";
import { resolveBinding, resolveParameters } from "@/lib/geometry/expression";
import { parseFieldText } from "./fieldExpression";
import { changeDimension, type SolverSettings, DEFAULT_SOLVER_SETTINGS } from "./solver";
import { constraintLabelHe, isDimensionKind, type SketchData } from "./types";

/** Binding path of a sketch dimension's value. */
export function dimensionBindingPath(constraintId: string): string {
  return `sketch.constraints.${constraintId}.value`;
}

export interface SketchCarrier {
  sketch: SketchData;
  bindings?: Record<string, string>;
}

export type DimensionEditResult =
  | { ok: true; sketch: SketchData; bindings: Record<string, string>; value: number }
  | { ok: false; messageHe: string; unknownParameter?: string };

/** Set a dimension from field text (a number or an expression) and re-solve. */
export function editDimension(
  carrier: SketchCarrier,
  constraintId: string,
  text: string,
  parameters: ReadonlyMap<string, number>,
  settings: SolverSettings = DEFAULT_SOLVER_SETTINGS
): DimensionEditResult {
  const parsed = parseFieldText(text, parameters);
  if (!parsed.ok) return parsed;
  const changed = changeDimension(carrier.sketch, constraintId, parsed.value, settings);
  if (!changed.ok) return { ok: false, messageHe: changed.messageHe };
  const bindings = { ...(carrier.bindings ?? {}) };
  const path = dimensionBindingPath(constraintId);
  if (parsed.expression) bindings[path] = parsed.expression;
  else delete bindings[path];
  return { ok: true, sketch: changed.sketch, bindings, value: parsed.value };
}

/** Drop the bindings of dimensions that no longer exist. */
export function pruneDimensionBindings(carrier: SketchCarrier): Record<string, string> {
  const alive = new Set(carrier.sketch.constraints.map((c) => dimensionBindingPath(c.id)));
  const out: Record<string, string> = {};
  for (const [path, expression] of Object.entries(carrier.bindings ?? {})) {
    if (path.startsWith("sketch.constraints.") && !alive.has(path)) continue;
    out[path] = expression;
  }
  return out;
}

export interface SketchResolveOutcome {
  sketch: SketchData;
  changed: boolean;
  /** Hebrew messages for dimensions whose bound value could not be solved. */
  failuresHe: string[];
}

/**
 * Bring a sketch up to date with the parameters: every dimension bound to an
 * expression whose value changed is re-solved. A value that cannot be solved
 * is reported and the previous one kept.
 */
export function resolveSketchBindings(
  carrier: SketchCarrier,
  parameters: ReadonlyMap<string, number>,
  settings: SolverSettings = DEFAULT_SOLVER_SETTINGS
): SketchResolveOutcome {
  let sketch = carrier.sketch;
  let changed = false;
  const failuresHe: string[] = [];
  for (const constraint of carrier.sketch.constraints) {
    if (!isDimensionKind(constraint.kind)) continue;
    const expression = carrier.bindings?.[dimensionBindingPath(constraint.id)];
    if (!expression || !expression.trim()) continue;
    const current = constraint.value ?? 0;
    const { value, errorHe } = resolveBinding(expression, parameters, current);
    if (errorHe || Math.abs(value - current) < 1e-12) continue;
    const result = changeDimension(sketch, constraint.id, value, settings);
    if (result.ok) {
      sketch = result.sketch;
      changed = true;
    } else {
      failuresHe.push(`${constraintLabelHe(carrier.sketch, constraint)}: ${result.messageHe}`);
    }
  }
  return { sketch, changed, failuresHe };
}

function isSketchLayer(layer: DesignLayer): layer is DesignLayer & SketchCarrier {
  return (layer as { type: string }).type === "csketch" && typeof (layer as { sketch?: unknown }).sketch === "object";
}

export interface DocumentResolveOutcome {
  /** The same object when nothing needed solving. */
  document: DesignDocument;
  changed: boolean;
  failuresHe: string[];
}

/** Re-solve every sketch of the document whose bound dimensions are stale. */
export function resolveDocumentSketches(document: DesignDocument): DocumentResolveOutcome {
  const parameters = resolveParameters(document.parameters ?? []).values;
  let changed = false;
  const failuresHe: string[] = [];
  const layers = document.layers.map((layer) => {
    if (!isSketchLayer(layer)) return layer;
    const outcome = resolveSketchBindings(layer, parameters);
    for (const failure of outcome.failuresHe) failuresHe.push(`'${layer.name}' — ${failure}`);
    if (!outcome.changed) return layer;
    changed = true;
    return { ...layer, sketch: outcome.sketch } as DesignLayer;
  });
  return { document: changed ? { ...document, layers } : document, changed, failuresHe };
}
