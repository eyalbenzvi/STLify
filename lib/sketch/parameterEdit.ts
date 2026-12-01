/**
 * Renaming and deleting a parameter without leaving expressions that point
 * at nothing (F-27).
 *
 * An expression is text: `width * 2`. If the parameter `width` is renamed or
 * deleted and the text is left alone, the field silently keeps its last
 * number and still reads "width * 2". So a rename rewrites every expression
 * that uses the name, and a delete turns every field that used it into the
 * plain number it currently has.
 *
 * Pure document logic (no kernel, no React).
 */

import type { DesignDocument, DesignLayer } from "@/types/design";
import { expressionDependencies, resolveBinding, resolveParameters } from "@/lib/geometry/expression";
import { readBindingPath, writeBindingPath } from "@/lib/geometry/bindingPaths";

const IDENTIFIER = /[A-Za-z_֐-׿][A-Za-z0-9_֐-׿]*/g;
const VALID_NAME = /^[A-Za-z_֐-׿][A-Za-z0-9_֐-׿]*$/;
/** Names the expression language keeps for itself. */
const RESERVED = new Set(["min", "max", "abs", "round", "floor", "ceil", "sqrt", "sin", "cos", "tan", "pi"]);

/** Why `name` cannot be a parameter name, or null when it can. */
export function parameterNameProblem(document: DesignDocument, name: string, exceptIndex: number): string | null {
  const trimmed = name.trim();
  if (!trimmed) return "לפרמטר חייב להיות שם.";
  if (!VALID_NAME.test(trimmed)) return "שם פרמטר: אותיות, ספרות וקו תחתון, בלי רווחים, ולא מתחיל בספרה.";
  if (RESERVED.has(trimmed.toLowerCase())) return `'${trimmed}' שמור לפונקציה או לקבוע של הביטויים.`;
  if ((document.parameters ?? []).some((p, i) => i !== exceptIndex && p.name === trimmed)) return `כבר יש פרמטר בשם '${trimmed}'.`;
  return null;
}

/** `expression` with every use of the parameter `from` renamed to `to`. */
export function renameInExpression(expression: string, from: string, to: string): string {
  return expression.replace(IDENTIFIER, (match, offset: number) => {
    if (match !== from) return match;
    // A function call keeps its name.
    const rest = expression.slice(offset + match.length);
    return /^\s*\(/.test(rest) ? match : to;
  });
}

const uses = (expression: string | undefined, name: string): boolean =>
  Boolean(expression && expression.trim()) && expressionDependencies(expression as string).includes(name);

export interface ParameterUsage {
  /** Fields of layers (dimensions, depths, modifier fields) bound to it. */
  fields: number;
  /** Other parameters whose expression uses it. */
  parameters: number;
  /** Names of the layers that have such a field, in document order. */
  layerNames: string[];
}

export function parameterUsage(document: DesignDocument, name: string): ParameterUsage {
  const usage: ParameterUsage = { fields: 0, parameters: 0, layerNames: [] };
  for (const layer of document.layers) {
    const count = Object.values(layer.bindings ?? {}).filter((expression) => uses(expression, name)).length;
    if (count > 0) {
      usage.fields += count;
      usage.layerNames.push(layer.name);
    }
  }
  for (const parameter of document.parameters ?? []) {
    if (parameter.name !== name && uses(parameter.expression, name)) usage.parameters++;
  }
  return usage;
}

/** Rename a parameter everywhere it is used. The caller validates the name. */
export function renameParameter(document: DesignDocument, from: string, to: string): DesignDocument {
  if (from === to) return document;
  const parameters = (document.parameters ?? []).map((parameter) => ({
    ...parameter,
    name: parameter.name === from ? to : parameter.name,
    expression: uses(parameter.expression, from) ? renameInExpression(parameter.expression, from, to) : parameter.expression,
  }));
  const layers = document.layers.map((layer) => {
    const bindings = layer.bindings;
    if (!bindings || !Object.values(bindings).some((expression) => uses(expression, from))) return layer;
    const next: Record<string, string> = {};
    for (const [path, expression] of Object.entries(bindings)) {
      next[path] = uses(expression, from) ? renameInExpression(expression, from, to) : expression;
    }
    return { ...layer, bindings: next } as DesignLayer;
  });
  const configurations = document.configurations?.map((configuration) => {
    if (!Object.prototype.hasOwnProperty.call(configuration.values, from)) return configuration;
    const values: Record<string, number> = {};
    for (const [key, value] of Object.entries(configuration.values)) values[key === from ? to : key] = value;
    return { ...configuration, values };
  });
  return { ...document, parameters, layers, ...(configurations ? { configurations } : {}) };
}

/**
 * Delete a parameter. Every field that used it becomes the plain number it
 * has right now; so does every parameter whose expression used it.
 */
export function deleteParameter(document: DesignDocument, name: string): DesignDocument {
  const table = resolveParameters(document.parameters ?? []).values;
  const parameters = (document.parameters ?? [])
    .filter((parameter) => parameter.name !== name)
    .map((parameter) =>
      uses(parameter.expression, name) ? { ...parameter, value: table.get(parameter.name) ?? parameter.value, expression: "" } : parameter
    );
  const layers = document.layers.map((layer) => {
    const bindings = layer.bindings;
    if (!bindings || !Object.values(bindings).some((expression) => uses(expression, name))) return layer;
    let patched = layer;
    const next: Record<string, string> = {};
    for (const [path, expression] of Object.entries(bindings)) {
      if (!uses(expression, name)) {
        next[path] = expression;
        continue;
      }
      const current = readBindingPath(patched, path);
      if (typeof current !== "number") continue;
      patched = writeBindingPath(patched, path, resolveBinding(expression, table, current).value);
    }
    return { ...patched, bindings: next } as DesignLayer;
  });
  const configurations = document.configurations?.map((configuration) => {
    if (!Object.prototype.hasOwnProperty.call(configuration.values, name)) return configuration;
    const values = { ...configuration.values };
    delete values[name];
    return { ...configuration, values };
  });
  return { ...document, parameters, layers, ...(configurations ? { configurations } : {}) };
}
