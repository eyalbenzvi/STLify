"use client";

/**
 * Small shared pieces of the parametric editor panels (sketch mode,
 * timeline, configurations): the message box, the "available on desktop"
 * line, the desktop/mobile switch, and the number-or-expression field.
 */

import { useState, useSyncExternalStore, type ReactNode } from "react";
import { parseFieldText } from "@/lib/sketch/fieldExpression";
import { formatNumber } from "@/lib/sketch/types";

/** Same breakpoint as the editor's panel column (Tailwind `lg`). */
const DESKTOP_QUERY = "(min-width: 1024px)";

function subscribeDesktop(listener: () => void): () => void {
  const query = window.matchMedia(DESKTOP_QUERY);
  query.addEventListener("change", listener);
  return () => query.removeEventListener("change", listener);
}

/** True on screens wide enough for drawing and picking (≥ 1024 px). */
export function useIsDesktop(): boolean {
  return useSyncExternalStore(
    subscribeDesktop,
    () => window.matchMedia(DESKTOP_QUERY).matches,
    () => true
  );
}

export function Notice(props: { tone: "error" | "warn" | "info" | "ok"; children: ReactNode; testId?: string }) {
  const cls = {
    error: "border-red-200 bg-red-50 text-red-800",
    warn: "border-amber-200 bg-amber-50 text-amber-900",
    info: "border-slate-200 bg-slate-50 text-slate-700",
    ok: "border-emerald-200 bg-emerald-50 text-emerald-800",
  }[props.tone];
  return (
    <div
      role={props.tone === "error" ? "alert" : "status"}
      data-testid={props.testId}
      className={`rounded-md border p-2 text-xs leading-relaxed ${cls}`}
    >
      {props.children}
    </div>
  );
}

/** Stands in for a control that needs a mouse and a large screen. */
export function DesktopOnlyLine(props: { testId: string; what: string }) {
  return (
    <p data-testid={props.testId} className="flex items-center gap-1.5 text-xs text-slate-500">
      <span aria-hidden>🖥</span>
      <span>זמין במחשב: {props.what}</span>
    </p>
  );
}

export const smallButton =
  "rounded-md border border-slate-300 bg-white px-2 py-1 text-xs text-slate-700 transition-colors hover:bg-slate-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500 disabled:cursor-not-allowed disabled:opacity-40";

export const primaryButton =
  "rounded-md bg-blue-600 px-3 py-1.5 text-sm font-medium text-white transition-colors hover:bg-blue-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-500 disabled:cursor-not-allowed disabled:opacity-40";

export interface ExpressionFieldProps {
  /** Accessible name. */
  label: string;
  /** The stored number. */
  value: number;
  /** The expression bound to the field, if any. */
  expression?: string;
  parameters: ReadonlyMap<string, number>;
  unit?: string;
  testId?: string;
  /** Number-only keyboard and no expression affordances (phones). */
  numericOnly?: boolean;
  disabled?: boolean;
  /**
   * Called with what was typed when the field is committed (Enter or blur).
   * Return a Hebrew message to refuse the value; the field then shows it and
   * goes back to the previous value on blur.
   */
  onCommit: (text: string) => string | null | void;
  /** Offered when the text uses a parameter that does not exist. */
  onCreateParameter?: (name: string) => void;
}

/**
 * A field that takes a number or an expression over the document's
 * parameters. Shows the expression as typed, and its result underneath.
 */
export function ExpressionField(props: ExpressionFieldProps) {
  const shown = props.expression?.trim() ? props.expression : formatNumber(props.value);
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const text = draft ?? shown;
  const parsed = draft !== null ? parseFieldText(draft, props.parameters) : null;
  const unit = props.unit ?? "מ״מ";

  const commit = () => {
    if (draft === null || draft.trim() === shown) {
      setDraft(null);
      setError(null);
      return;
    }
    const refused = props.onCommit(draft);
    if (refused) {
      setError(refused);
      return;
    }
    setDraft(null);
    setError(null);
  };

  const showsExpression = draft === null ? Boolean(props.expression?.trim()) : parsed?.ok === true && parsed.expression !== null;
  const resultValue = draft === null ? props.value : parsed?.ok ? parsed.value : null;
  // A stored expression that no longer evaluates (its parameter is gone from
  // a loaded file) must not read as if it still drove the field.
  const stored = draft === null && props.expression?.trim() ? parseFieldText(props.expression, props.parameters) : null;
  const staleHe =
    stored && !stored.ok ? `${stored.messageHe.replace(/ יצירה\?$/, "")} השדה נשאר ${formatNumber(props.value)} ${unit}.` : null;
  const liveError = error ?? (parsed && !parsed.ok ? parsed.messageHe : null) ?? staleHe;
  const unknown = parsed && !parsed.ok ? parsed.unknownParameter : undefined;

  return (
    <span className="flex min-w-0 flex-col items-stretch gap-0.5">
      <span className="flex items-center gap-1">
        <input
          type="text"
          dir="ltr"
          inputMode={props.numericOnly ? "decimal" : "text"}
          aria-label={props.label}
          aria-invalid={liveError ? true : undefined}
          data-testid={props.testId}
          disabled={props.disabled}
          className={`w-24 min-w-0 rounded-md border px-2 py-1 text-end text-sm outline-none focus:border-blue-500 ${
            liveError ? "border-red-400 bg-red-50" : "border-slate-300 bg-white"
          }`}
          value={text}
          onChange={(e) => {
            setDraft(e.target.value);
            setError(null);
          }}
          onFocus={(e) => e.target.select()}
          onBlur={() => {
            commit();
            // A refused value does not linger after the field is left.
            setDraft(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              commit();
            } else if (e.key === "Escape") {
              setDraft(null);
              setError(null);
            }
          }}
        />
        <span className="w-7 shrink-0 text-xs text-slate-400">{unit}</span>
      </span>
      {showsExpression && resultValue !== null && !liveError && (
        <span data-testid="editor-field-result" dir="ltr" className="text-end text-[11px] text-slate-400">
          = {formatNumber(resultValue)} {unit}
        </span>
      )}
      {liveError && <span className="text-[11px] leading-snug text-red-700">{liveError}</span>}
      {unknown && props.onCreateParameter && (
        <button
          type="button"
          data-testid="editor-param-create-inline"
          className="self-start rounded border border-slate-300 px-1.5 py-0.5 text-[11px] text-slate-600 hover:bg-slate-50"
          // The blur that follows a click would discard the draft first.
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => props.onCreateParameter?.(unknown)}
        >
          צור את &apos;{unknown}&apos; = 10
        </button>
      )}
    </span>
  );
}
