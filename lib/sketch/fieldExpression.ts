/**
 * What a numeric field's text means: a plain number, or an expression over
 * the document's named parameters (lib/geometry/expression.ts — a parser,
 * never `eval`).
 */

import { ExpressionError, evaluateExpression, expressionDependencies } from "@/lib/geometry/expression";

export type FieldText =
  | { ok: true; value: number; /** Null for a plain number. */ expression: string | null }
  | { ok: false; messageHe: string; /** A parameter name the text uses that does not exist. */ unknownParameter?: string };

const PLAIN_NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)$/;

export function parseFieldText(text: string, parameters: ReadonlyMap<string, number>): FieldText {
  const trimmed = text.trim();
  if (!trimmed) return { ok: false, messageHe: "השדה ריק." };
  if (PLAIN_NUMBER.test(trimmed)) return { ok: true, value: Number(trimmed), expression: null };
  const unknown = expressionDependencies(trimmed).find((name) => !parameters.has(name));
  if (unknown) {
    return { ok: false, messageHe: `המשתנה '${unknown}' אינו קיים. יצירה?`, unknownParameter: unknown };
  }
  try {
    return { ok: true, value: evaluateExpression(trimmed, parameters), expression: trimmed };
  } catch (err) {
    const detail = err instanceof ExpressionError ? err.messageHe : String(err);
    return { ok: false, messageHe: `הביטוי לא מובן: ${detail}.` };
  }
}
