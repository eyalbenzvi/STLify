"use client";

/**
 * Shared frame of the two MJF modules (docs/MJF-PLAN.md §8א): a top bar that
 * switches between the three parts of the app, a numbered step bar that is
 * always visible, a side panel that shows the CURRENT step only, the 3D
 * view, and a summary line with the numbers that matter right now.
 *
 * Below the `lg` breakpoint (phones, small tablets) the frame is ONE column
 * that scrolls as a page: the top bar scrolls away, the step bar sticks to
 * the top, the numbers stick to the bottom as one swipeable line, and the
 * primary action of the step (see MobileActionBar) sits just above them. A
 * 3D view, when there is one, comes first at a fixed share of the screen; a
 * view that is not a canvas (a list, a placeholder) follows the panel at its
 * natural height. Nothing is rendered twice: the same markup re-flows.
 */

import { AppNav } from "@/components/ui/AppNav";
import { useEffect, useState, type ReactNode } from "react";

export interface StepDef {
  id: string;
  labelHe: string;
  /** Reachable only once its input exists. */
  enabled: boolean;
  done: boolean;
}

export function ModuleShell(props: {
  current: "/mjf-prep" | "/mjf-nest";
  titleHe: string;
  steps: StepDef[];
  activeStep: string;
  onStep: (id: string) => void;
  headerExtra?: ReactNode;
  panel: ReactNode;
  view: ReactNode;
  summary: ReactNode;
  /**
   * Files dropped ANYWHERE on the screen. Without this, a file dropped on
   * the big empty area — the natural target — makes the browser navigate to
   * it, and the work in progress is gone.
   */
  onDropFiles?: (files: File[]) => void;
  /**
   * Narrow screens only: "hide" drops the view from the page for a step
   * where it would only push the form away (default "show").
   */
  mobileView?: "show" | "hide";
}) {
  const [dragging, setDragging] = useState(false);
  const onDropFiles = props.onDropFiles;
  useEffect(() => {
    if (!onDropFiles) return;
    let depth = 0;
    const hasFiles = (e: DragEvent): boolean => !!e.dataTransfer && [...e.dataTransfer.types].includes("Files");
    const enter = (e: DragEvent): void => {
      if (!hasFiles(e)) return;
      depth++;
      setDragging(true);
    };
    const over = (e: DragEvent): void => {
      if (hasFiles(e)) e.preventDefault();
    };
    const leave = (e: DragEvent): void => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDragging(false);
    };
    const drop = (e: DragEvent): void => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setDragging(false);
      const files = [...(e.dataTransfer?.files ?? [])];
      if (files.length) onDropFiles(files);
    };
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragover", over);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragover", over);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", drop);
    };
  }, [onDropFiles]);
  return (
    // 16 px form text on narrow screens: anything smaller makes iOS zoom the
    // page on focus. Set here so every field inside either module gets it.
    // Tick boxes and radio buttons are drawn at 24 px there: the global
    // touch rule would blow them up to 40 px discs, and the row they label
    // is the thing a finger hits anyway.
    <div className="flex h-dvh flex-col bg-slate-100 text-slate-800 max-lg:overflow-y-auto max-lg:overflow-x-hidden max-lg:[&_input]:text-base max-lg:[&_input[type=checkbox]]:min-h-6! max-lg:[&_input[type=checkbox]]:min-w-6! max-lg:[&_input[type=radio]]:min-h-6! max-lg:[&_input[type=radio]]:min-w-6! max-lg:[&_select]:text-base max-lg:[&_textarea]:text-base">
      {dragging && (
        <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-blue-600/15" data-testid="drop-overlay">
          <p className="rounded-xl border-2 border-dashed border-blue-500 bg-white px-10 py-8 text-lg font-bold text-blue-700 shadow-lg">שחררו כאן</p>
        </div>
      )}
      <header className="flex flex-none flex-wrap items-center gap-x-3 gap-y-2 border-b border-slate-200 bg-white px-3 py-2 shadow-sm lg:px-4">
        <AppNav current={props.current} stretch />
        {/* A row of its own on a phone: the title gives way to the controls. */}
        <div className="flex min-w-0 items-center gap-x-3 gap-y-2 max-sm:w-full sm:contents">
          <h1 className="whitespace-nowrap text-sm text-slate-500 max-sm:min-w-0 max-sm:truncate max-sm:text-xs">{props.titleHe}</h1>
          <div className="ms-auto flex flex-wrap items-center justify-end gap-2 max-sm:min-w-0 max-sm:flex-1">{props.headerExtra}</div>
        </div>
      </header>

      <ol aria-label="שלבים" className="flex flex-none gap-1 overflow-x-auto border-b border-slate-200 bg-white px-4 py-2 max-lg:sticky max-lg:top-0 max-lg:z-20 max-sm:px-2 max-sm:py-1.5">
        {props.steps.map((s, i) => {
          const active = s.id === props.activeStep;
          return (
            <li key={s.id} className="flex-none max-sm:min-w-0 max-sm:flex-1">
              <button
                type="button"
                disabled={!s.enabled}
                aria-current={active ? "step" : undefined}
                data-testid={`step-${s.id}`}
                onClick={() => props.onStep(s.id)}
                className={`flex items-center gap-2 rounded-full px-3 py-1.5 text-sm transition-colors max-lg:min-h-11 max-sm:w-full max-sm:flex-col max-sm:justify-center max-sm:gap-0.5 max-sm:rounded-lg max-sm:px-1 max-sm:py-1 max-sm:text-xs ${
                  active
                    ? "bg-blue-600 text-white"
                    : s.enabled
                      ? "bg-slate-100 text-slate-700 hover:bg-slate-200"
                      : "cursor-not-allowed bg-slate-50 text-slate-300"
                }`}
              >
                <span
                  className={`flex h-5 w-5 flex-none items-center justify-center rounded-full text-xs font-bold ${
                    active ? "bg-white text-blue-700" : s.done ? "bg-emerald-500 text-white" : "bg-white text-slate-500"
                  }`}
                >
                  {s.done && !active ? "✓" : i + 1}
                </span>
                {s.labelHe}
              </button>
            </li>
          );
        })}
      </ol>

      <div className="flex flex-col max-lg:flex-[1_0_auto] max-lg:has-[[data-mobile-action]]:pb-[4.5rem] lg:min-h-0 lg:flex-1 lg:flex-row">
        <aside className="w-full flex-none border-b border-slate-200 bg-white p-3 lg:w-[400px] lg:overflow-y-auto lg:border-b-0 lg:border-e lg:p-4">
          {props.panel}
        </aside>
        <main
          className={`relative max-lg:grid max-lg:min-h-20 max-lg:flex-none max-lg:grid-cols-[minmax(0,1fr)] max-lg:has-[canvas]:order-first max-lg:has-[canvas]:h-[42dvh] max-lg:has-[canvas]:min-h-[260px] max-lg:has-[canvas]:border-b max-lg:has-[canvas]:border-slate-200 lg:min-h-[240px] lg:flex-1 ${
            props.mobileView === "hide" ? "max-lg:hidden" : ""
          }`}
        >
          {props.view}
        </main>
      </div>

      <footer className="flex flex-none items-center gap-x-6 gap-y-1 border-t border-slate-200 bg-white px-4 py-2 text-sm max-lg:sticky max-lg:bottom-0 max-lg:z-20 max-lg:h-10 max-lg:gap-x-4 max-lg:overflow-x-auto max-lg:whitespace-nowrap max-lg:px-3 max-lg:py-0 lg:flex-wrap">
        {props.summary}
      </footer>
    </div>
  );
}

/**
 * The primary action(s) of a step. On a wide screen this is nothing: the
 * buttons sit in the panel where they are written. On a narrow one the same
 * buttons are pinned above the summary line, so "continue" never has to be
 * scrolled to. One element either way, so a test id stays unique.
 */
export function MobileActionBar(props: { children: ReactNode }) {
  return (
    <div
      data-mobile-action
      className="max-lg:fixed max-lg:inset-x-0 max-lg:bottom-10 max-lg:z-30 max-lg:flex max-lg:items-stretch max-lg:gap-2 max-lg:border-t max-lg:border-slate-200 max-lg:bg-white max-lg:px-3 max-lg:py-2 max-lg:shadow-[0_-4px_12px_rgba(15,23,42,0.08)] lg:contents"
    >
      {props.children}
    </div>
  );
}

export function Kpi(props: {
  labelHe: string;
  value: string;
  testId?: string;
  tone?: "ok" | "warn" | "error";
  /** Makes the figure a link to whatever explains it. */
  onClick?: () => void;
  titleHe?: string;
}) {
  const tone =
    props.tone === "error" ? "text-red-700" : props.tone === "warn" ? "text-amber-700" : props.tone === "ok" ? "text-emerald-700" : "text-slate-800";
  return (
    <span className="flex items-baseline gap-1.5 max-lg:flex-none">
      <span className="text-xs text-slate-500">{props.labelHe}</span>
      {props.onClick ? (
        <button
          type="button"
          onClick={props.onClick}
          title={props.titleHe}
          data-testid={props.testId}
          className={`font-bold underline decoration-dotted underline-offset-4 hover:decoration-solid ${tone}`}
        >
          {props.value}
        </button>
      ) : (
        <span className={`font-bold ${tone}`} data-testid={props.testId}>
          {props.value}
        </span>
      )}
    </span>
  );
}

export function PrimaryButton(props: {
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  testId?: string;
}) {
  return (
    <button
      type="button"
      onClick={props.onClick}
      disabled={props.disabled}
      data-testid={props.testId}
      className="w-full rounded-md bg-blue-600 px-4 py-2.5 text-sm font-bold text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-slate-300 max-lg:min-h-12 max-lg:text-base"
    >
      {props.children}
    </button>
  );
}

export function SecondaryButton(props: {
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  testId?: string;
}) {
  return (
    <button
      type="button"
      onClick={props.onClick}
      disabled={props.disabled}
      data-testid={props.testId}
      className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:text-slate-300 max-lg:min-h-11"
    >
      {props.children}
    </button>
  );
}

/** Progress of a background job, with what is happening and a way out. */
export function JobProgress(props: {
  fraction: number;
  labelHe: string;
  onCancel?: () => void;
  cancelLabelHe?: string;
}) {
  const pct = Math.round(Math.min(1, Math.max(0, props.fraction)) * 100);
  return (
    <div role="status" aria-live="polite" className="rounded-md border border-blue-200 bg-blue-50 p-3" data-testid="job-progress">
      <div className="mb-1.5 flex items-center justify-between text-sm">
        <span>{props.labelHe}</span>
        <span className="font-bold">{pct}%</span>
      </div>
      <div className="h-2 overflow-hidden rounded-full bg-blue-100">
        <div className="h-full bg-blue-600 transition-all" style={{ width: `${pct}%` }} />
      </div>
      {props.onCancel && (
        <button
          type="button"
          onClick={props.onCancel}
          data-testid="job-cancel"
          className="mt-2 rounded border border-blue-300 bg-white px-3 py-1 text-xs text-blue-700 hover:bg-blue-100 max-lg:min-h-11 max-lg:text-sm"
        >
          {props.cancelLabelHe ?? "ביטול"}
        </button>
      )}
    </div>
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
    <div role={props.tone === "error" ? "alert" : "status"} data-testid={props.testId} className={`rounded-md border p-3 text-sm leading-relaxed ${cls}`}>
      {props.children}
    </div>
  );
}

/**
 * The typing behaviour every number field here shares.
 *
 * A number input that is clamped on every keystroke fights the person using
 * it: clearing the field snaps it back to the minimum, so "12" cannot be
 * typed into a field whose minimum is 5, and deleting a digit to correct it
 * leaves a stray "0" in front of what is typed next. So the field keeps what
 * was TYPED as a draft while it has focus, passes a value on only when it is
 * a valid one, and tidies up (clamp, or revert if unreadable) on blur or
 * Enter. Focusing selects the content, so typing replaces it.
 */
function useNumberDraft(options: {
  value: number;
  onChange: (v: number) => void;
  min?: number;
  max?: number;
  step?: number;
  integer?: boolean;
}) {
  const { value, onChange, min = -Infinity, max = Infinity, step = 1, integer } = options;
  const [draft, setDraft] = useState<string | null>(null);
  const parse = (text: string): number | null => {
    const v = Number(text.replace(",", ".").trim());
    if (text.trim() === "" || !Number.isFinite(v)) return null;
    return integer ? Math.round(v) : v;
  };
  const clamp = (v: number): number => Math.min(max, Math.max(min, v));
  const commit = (): void => {
    if (draft === null) return;
    const v = parse(draft);
    if (v !== null) onChange(clamp(v));
    setDraft(null);
  };
  const nudge = (direction: 1 | -1): void => {
    const base = draft !== null ? (parse(draft) ?? value) : value;
    // Round away float dust from repeated 0.1 steps.
    const next = clamp(Math.round((base + direction * step) * 1e6) / 1e6);
    setDraft(null);
    onChange(next);
  };
  return {
    nudge,
    inputProps: {
      type: "text" as const,
      inputMode: (integer ? "numeric" : "decimal") as "numeric" | "decimal",
      dir: "ltr" as const,
      autoComplete: "off",
      value: draft ?? (Number.isFinite(value) ? String(value) : ""),
      onFocus: (e: React.FocusEvent<HTMLInputElement>) => e.target.select(),
      onChange: (e: React.ChangeEvent<HTMLInputElement>) => {
        const text = e.target.value;
        // Digits, one separator, a leading minus: nothing else is a number.
        if (!/^-?\d*[.,]?\d*$/.test(text)) return;
        setDraft(text);
        const v = parse(text);
        // In range: apply at once, so totals follow the typing.
        if (v !== null && v >= min && v <= max) onChange(v);
      },
      onBlur: commit,
      onKeyDown: (e: React.KeyboardEvent<HTMLInputElement>) => {
        if (e.key === "Enter") {
          commit();
          e.currentTarget.select();
        } else if (e.key === "Escape") {
          setDraft(null);
        } else if (e.key === "ArrowUp") {
          e.preventDefault();
          nudge(1);
        } else if (e.key === "ArrowDown") {
          e.preventDefault();
          nudge(-1);
        }
      },
    },
  };
}

/** A labelled number input with its unit shown, per the "numbers with units" rule. */
export function NumberInput(props: {
  labelHe: string;
  unitHe?: string;
  value: number;
  onChange: (v: number) => void;
  min?: number;
  max?: number;
  step?: number;
  hintHe?: string;
  testId?: string;
}) {
  const { inputProps } = useNumberDraft(props);
  return (
    <label className="flex flex-col gap-1 text-sm">
      <span className="text-slate-600">{props.labelHe}</span>
      <span className="flex items-center gap-2">
        <input
          {...inputProps}
          className="w-28 rounded-md border border-slate-300 px-2 py-1.5 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-200 max-lg:min-h-11 max-lg:min-w-0 max-lg:flex-1"
          data-testid={props.testId}
        />
        {props.unitHe && <span className="text-xs text-slate-500 max-lg:w-12 max-lg:flex-none">{props.unitHe}</span>}
      </span>
      {props.hintHe && <span className="text-xs leading-snug text-slate-400">{props.hintHe}</span>}
    </label>
  );
}

/**
 * Whole-number field with − and + buttons: the control for "how many".
 * The buttons are big enough to hit and the field in the middle still takes
 * typing, so both "three more" and "make it 250" are one gesture.
 */
export function QuantityStepper(props: {
  value: number;
  onChange: (v: number) => void;
  min?: number;
  max?: number;
  ariaLabel: string;
  testId?: string;
}) {
  const { inputProps, nudge } = useNumberDraft({ ...props, integer: true, step: 1 });
  const min = props.min ?? 0;
  const max = props.max ?? Infinity;
  const button = "flex h-8 w-8 flex-none items-center justify-center text-lg leading-none text-slate-600 hover:bg-slate-100 disabled:text-slate-300 disabled:hover:bg-transparent max-lg:h-11 max-lg:w-11 max-lg:text-2xl";
  return (
    <span className="inline-flex items-stretch overflow-hidden rounded-md border border-slate-300 bg-white focus-within:border-blue-500 focus-within:ring-2 focus-within:ring-blue-200" dir="ltr">
      <button type="button" className={button} aria-label={`הפחת: ${props.ariaLabel}`} disabled={props.value <= min} onClick={() => nudge(-1)}>
        −
      </button>
      <input
        {...inputProps}
        aria-label={props.ariaLabel}
        data-testid={props.testId}
        className="w-14 border-x border-slate-200 text-center text-sm font-bold focus:outline-none max-lg:w-16"
      />
      <button type="button" className={button} aria-label={`הוסף: ${props.ariaLabel}`} disabled={props.value >= max} onClick={() => nudge(1)}>
        +
      </button>
    </span>
  );
}

/** Large drop target; also a button, so it works from the keyboard. */
export function DropZone(props: {
  titleHe: string;
  hintHe: string;
  multiple?: boolean;
  onFiles: (files: File[]) => void;
  testId?: string;
  /** File types the picker offers (default: STL only). */
  accept?: string;
  /** One-line form, for when the list below it is what matters. */
  compact?: boolean;
}) {
  return (
    <label
      className={`flex cursor-pointer flex-col items-center gap-2 rounded-lg border-2 border-dashed border-slate-300 bg-slate-50 text-center hover:border-blue-400 hover:bg-blue-50 focus-within:border-blue-500 focus-within:ring-2 focus-within:ring-blue-200 max-lg:min-h-11 max-lg:justify-center ${props.compact ? "p-3" : "p-6"}`}
    >
      <span className="text-sm font-bold text-slate-700">{props.titleHe}</span>
      {!props.compact && <span className="text-xs text-slate-500">{props.hintHe}</span>}
      <input
        type="file"
        accept={props.accept ?? ".stl,model/stl"}
        multiple={props.multiple}
        className="sr-only"
        data-testid={props.testId}
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          if (files.length) props.onFiles(files);
          e.target.value = "";
        }}
      />
    </label>
  );
}
