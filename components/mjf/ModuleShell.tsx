"use client";

/**
 * Shared frame of the two MJF modules (docs/MJF-PLAN.md §8א): a top bar that
 * switches between the three parts of the app, a numbered step bar that is
 * always visible, a side panel that shows the CURRENT step only, the 3D
 * view, and a summary line with the numbers that matter right now.
 */

import Link from "next/link";
import type { ReactNode } from "react";

export interface StepDef {
  id: string;
  labelHe: string;
  /** Reachable only once its input exists. */
  enabled: boolean;
  done: boolean;
}

const NAV = [
  { href: "/", labelHe: "עורך" },
  { href: "/mjf-prep", labelHe: "הכנת חלק" },
  { href: "/mjf-nest", labelHe: "קינון עוגות" },
];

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
}) {
  return (
    <div className="flex h-dvh flex-col bg-slate-100 text-slate-800">
      <header className="flex flex-wrap items-center gap-3 border-b border-slate-200 bg-white px-4 py-2">
        <h1 className="text-base font-bold">{props.titleHe}</h1>
        <nav aria-label="חלקי התוכנה" className="flex gap-1">
          {NAV.map((n) => (
            <Link
              key={n.href}
              href={n.href}
              aria-current={n.href === props.current ? "page" : undefined}
              className={`rounded-md px-3 py-1.5 text-sm ${
                n.href === props.current ? "bg-slate-800 text-white" : "text-slate-600 hover:bg-slate-100"
              }`}
            >
              {n.labelHe}
            </Link>
          ))}
        </nav>
        <div className="ms-auto flex items-center gap-2">{props.headerExtra}</div>
      </header>

      <ol aria-label="שלבים" className="flex gap-1 overflow-x-auto border-b border-slate-200 bg-white px-4 py-2">
        {props.steps.map((s, i) => {
          const active = s.id === props.activeStep;
          return (
            <li key={s.id} className="flex-none">
              <button
                type="button"
                disabled={!s.enabled}
                aria-current={active ? "step" : undefined}
                data-testid={`step-${s.id}`}
                onClick={() => props.onStep(s.id)}
                className={`flex items-center gap-2 rounded-full px-3 py-1.5 text-sm transition-colors ${
                  active
                    ? "bg-blue-600 text-white"
                    : s.enabled
                      ? "bg-slate-100 text-slate-700 hover:bg-slate-200"
                      : "cursor-not-allowed bg-slate-50 text-slate-300"
                }`}
              >
                <span
                  className={`flex h-5 w-5 items-center justify-center rounded-full text-xs font-bold ${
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

      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <aside className="max-h-[48dvh] w-full flex-none overflow-y-auto border-b border-slate-200 bg-white p-4 lg:max-h-none lg:w-[400px] lg:border-b-0 lg:border-e">
          {props.panel}
        </aside>
        <main className="relative min-h-[240px] flex-1">{props.view}</main>
      </div>

      <footer className="flex flex-wrap items-center gap-x-6 gap-y-1 border-t border-slate-200 bg-white px-4 py-2 text-sm">
        {props.summary}
      </footer>
    </div>
  );
}

export function Kpi(props: { labelHe: string; value: string; testId?: string; tone?: "ok" | "warn" | "error" }) {
  const tone =
    props.tone === "error" ? "text-red-700" : props.tone === "warn" ? "text-amber-700" : props.tone === "ok" ? "text-emerald-700" : "text-slate-800";
  return (
    <span className="flex items-baseline gap-1.5">
      <span className="text-xs text-slate-500">{props.labelHe}</span>
      <span className={`font-bold ${tone}`} data-testid={props.testId}>
        {props.value}
      </span>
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
      className="w-full rounded-md bg-blue-600 px-4 py-2.5 text-sm font-bold text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-slate-300"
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
      className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:text-slate-300"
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
          className="mt-2 rounded border border-blue-300 bg-white px-3 py-1 text-xs text-blue-700 hover:bg-blue-100"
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
  return (
    <label className="flex flex-col gap-1 text-sm">
      <span className="text-slate-600">{props.labelHe}</span>
      <span className="flex items-center gap-2">
        <input
          type="number"
          dir="ltr"
          className="w-28 rounded-md border border-slate-300 px-2 py-1.5 text-sm"
          value={Number.isFinite(props.value) ? props.value : ""}
          min={props.min}
          max={props.max}
          step={props.step ?? 1}
          data-testid={props.testId}
          onChange={(e) => {
            const v = Number(e.target.value);
            if (!Number.isFinite(v)) return;
            props.onChange(Math.min(props.max ?? Infinity, Math.max(props.min ?? -Infinity, v)));
          }}
        />
        {props.unitHe && <span className="text-xs text-slate-500">{props.unitHe}</span>}
      </span>
      {props.hintHe && <span className="text-xs leading-snug text-slate-400">{props.hintHe}</span>}
    </label>
  );
}

/** Large drop target; also a button, so it works from the keyboard. */
export function DropZone(props: {
  titleHe: string;
  hintHe: string;
  multiple?: boolean;
  onFiles: (files: File[]) => void;
  testId?: string;
}) {
  return (
    <label
      className="flex cursor-pointer flex-col items-center gap-2 rounded-lg border-2 border-dashed border-slate-300 bg-slate-50 p-6 text-center hover:border-blue-400 hover:bg-blue-50"
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => {
        e.preventDefault();
        const files = [...e.dataTransfer.files];
        if (files.length) props.onFiles(files);
      }}
    >
      <span className="text-sm font-bold text-slate-700">{props.titleHe}</span>
      <span className="text-xs text-slate-500">{props.hintHe}</span>
      <input
        type="file"
        accept=".stl,model/stl"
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
