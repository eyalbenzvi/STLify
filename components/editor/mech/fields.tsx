"use client";

/**
 * Small form pieces shared by the mechanical-design tools: fields that carry
 * a `data-testid`, the "available on a computer" line, the refusal notice
 * ("not done, and this is why") and the before / after table.
 */

import { useState, useSyncExternalStore, type ReactNode } from "react";
import { Notice } from "@/components/mjf/ModuleShell";
import { parseNumericInput } from "@/lib/geometry/validation";

/** Tailwind's `lg` breakpoint: below it the editor is the phone layout. */
const DESKTOP_QUERY = "(min-width: 1024px)";

function subscribeDesktop(onChange: () => void): () => void {
  const query = window.matchMedia(DESKTOP_QUERY);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

/** True at 1024 px and wider. Renders as desktop on the server. */
export function useIsDesktop(): boolean {
  return useSyncExternalStore(
    subscribeDesktop,
    () => window.matchMedia(DESKTOP_QUERY).matches,
    () => true
  );
}

/** The one line that replaces a control which needs a mouse. */
export function DesktopOnlyLine({ testId, whatHe }: { testId: string; whatHe: string }) {
  return (
    <p data-testid={testId} className="flex items-center gap-1.5 text-xs text-slate-500">
      <svg aria-hidden="true" viewBox="0 0 16 16" className="h-3.5 w-3.5 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.3">
        <rect x="1.5" y="2.5" width="13" height="8.5" rx="1" />
        <path d="M5.5 13.5h5M8 11v2.5" />
      </svg>
      <span>זמין במחשב: {whatHe}</span>
    </p>
  );
}

export function MechNumber(props: {
  label: string;
  testId: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  unit?: string;
  disabled?: boolean;
  onChange: (value: number) => void;
}) {
  const { value, min, max } = props;
  const [raw, setRaw] = useState(String(value));
  const [focused, setFocused] = useState(false);
  const [lastValue, setLastValue] = useState(value);
  if (value !== lastValue && !focused) {
    setLastValue(value);
    setRaw(String(value));
  }
  const parsed = parseNumericInput(raw);
  const invalid = parsed === null || parsed < min || parsed > max;
  return (
    <label className="flex flex-col gap-0.5 text-sm">
      <span className="flex items-center justify-between gap-2">
        <span className="text-slate-600">{props.label}</span>
        <span className="flex items-center gap-1">
          <input
            type="number"
            dir="ltr"
            data-testid={props.testId}
            aria-label={props.label}
            aria-invalid={invalid || undefined}
            disabled={props.disabled}
            className={`w-24 rounded-md border px-2 py-1 text-end text-base outline-none focus:border-blue-500 disabled:opacity-50 lg:text-sm ${
              invalid ? "border-red-400 bg-red-50" : "border-slate-300 bg-white"
            }`}
            value={raw}
            min={min}
            max={max}
            step={props.step ?? 0.1}
            onChange={(e) => {
              setRaw(e.target.value);
              const next = parseNumericInput(e.target.value);
              if (next !== null && next >= min && next <= max) props.onChange(next);
            }}
            onFocus={() => setFocused(true)}
            onBlur={() => {
              setFocused(false);
              if (invalid) setRaw(String(value));
            }}
          />
          <span className="w-8 text-xs text-slate-400">{props.unit ?? "מ״מ"}</span>
        </span>
      </span>
      {invalid && (
        <span className="text-xs text-red-700" dir="rtl">
          ערך בין <span dir="ltr">{min}</span> ל-<span dir="ltr">{max}</span>
        </span>
      )}
    </label>
  );
}

export function MechSelect<T extends string>(props: {
  label: string;
  testId: string;
  value: T;
  options: readonly { value: T; label: string; disabled?: boolean }[];
  disabled?: boolean;
  onChange: (value: T) => void;
}) {
  return (
    <label className="flex items-center justify-between gap-2 text-sm">
      <span className="text-slate-600">{props.label}</span>
      <select
        data-testid={props.testId}
        aria-label={props.label}
        disabled={props.disabled}
        className="min-h-[36px] max-w-[60%] rounded-md border border-slate-300 bg-white px-2 py-1 text-base disabled:opacity-50 lg:text-sm"
        value={props.value}
        onChange={(e) => props.onChange(e.target.value as T)}
      >
        {props.options.map((option) => (
          <option key={option.value} value={option.value} disabled={option.disabled}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}

export function MechButton(props: {
  testId: string;
  children: ReactNode;
  primary?: boolean;
  disabled?: boolean;
  pressed?: boolean;
  title?: string;
  onClick: () => void;
}) {
  const tone = props.primary
    ? "border-blue-600 bg-blue-600 text-white hover:bg-blue-700"
    : props.pressed
      ? "border-blue-500 bg-blue-50 text-blue-800"
      : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50";
  return (
    <button
      type="button"
      data-testid={props.testId}
      title={props.title}
      aria-pressed={props.pressed}
      disabled={props.disabled}
      className={`min-h-[36px] rounded-md border px-3 py-1 text-sm transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500 disabled:cursor-not-allowed disabled:opacity-40 ${tone}`}
      onClick={props.onClick}
    >
      {props.children}
    </button>
  );
}

export interface RefusalView {
  whatHe: string;
  whyHe: string;
  fixes: { labelHe: string; patch?: Record<string, number | string> }[];
}

/** "Not done, and this is why": what, why with a number, and a way out. */
export function RefusalNotice(props: {
  testId: string;
  refusal: RefusalView;
  /** Test id of the fix buttons (default: `<testId>-fix-<i>`). */
  fixTestId?: string;
  onFix?: (patch: Record<string, number | string>) => void;
}) {
  const { refusal } = props;
  return (
    <Notice tone="error" testId={props.testId}>
      <p className="font-bold">{refusal.whatHe}</p>
      <p>{refusal.whyHe}</p>
      <p className="mt-1 text-xs">החלק נשאר כפי שהיה.</p>
      {refusal.fixes.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {refusal.fixes.map((fix, index) =>
            fix.patch && props.onFix ? (
              <button
                key={index}
                type="button"
                data-testid={props.fixTestId ?? `${props.testId}-fix-${index}`}
                className="rounded-md border border-red-300 bg-white px-2 py-1 text-xs text-red-800 hover:bg-red-100"
                onClick={() => props.onFix?.(fix.patch as Record<string, number | string>)}
              >
                {fix.labelHe}
              </button>
            ) : (
              <span key={index} className="rounded-md bg-white/70 px-2 py-1 text-xs">
                {fix.labelHe}
              </span>
            )
          )}
        </div>
      )}
    </Notice>
  );
}

/** Three columns: measure / before / after. */
export function BeforeAfterTable(props: { testId: string; rows: { labelHe: string; before: string; after: string }[] }) {
  return (
    <table data-testid={props.testId} className="w-full text-xs">
      <thead>
        <tr className="text-slate-500">
          <th className="py-0.5 text-start font-normal">מדד</th>
          <th className="py-0.5 text-start font-normal">לפני</th>
          <th className="py-0.5 text-start font-normal">אחרי</th>
        </tr>
      </thead>
      <tbody>
        {props.rows.map((row) => (
          <tr key={row.labelHe} className="border-t border-slate-100">
            <td className="py-0.5 text-slate-600">{row.labelHe}</td>
            <td className="py-0.5" dir="ltr">{row.before}</td>
            <td className="py-0.5 font-medium" dir="ltr">{row.after}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Cubic centimetres, one digit. */
export const cm3 = (mm3: number): string => `${(mm3 / 1000).toFixed(1)} סמ״ק`;
