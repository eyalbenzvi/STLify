"use client";

/**
 * The "export" step of part preparation: before and after, the cost
 * estimate, and the three ways out (back to the nesting list it came from,
 * into the nesting list as a new row, or an STL download).
 */

import type { ReactNode } from "react";
import type { PartReport } from "@/lib/mjf/checks";
import type { standalonePartEstimate } from "@/lib/mjf/cost";
import type { MjfCostRates } from "@/lib/mjf/profiles";
import { Notice, NumberInput, PrimaryButton, QuantityStepper, SecondaryButton } from "../ModuleShell";
import { g1 } from "./shared";

/** Rough cost of the part printed alone in a typical build, with the prices. */
export function CostEstimateCard({ estimate, rates, onRatesChange }: {
  estimate: ReturnType<typeof standalonePartEstimate>;
  rates: MjfCostRates;
  onRatesChange: (update: (rates: MjfCostRates) => MjfCostRates) => void;
}) {
  const rate = (key: "powderPricePerKg" | "agentsCostPerBuild" | "machineHourRate" | "laborCostPerBuild", labelHe: string, unitHe: string) => (
    <NumberInput labelHe={labelHe} unitHe={unitHe} value={rates[key] ?? Number.NaN} min={0} onChange={(v) => onRatesChange((r) => ({ ...r, [key]: v }))} hintHe={rates[key] === null ? "לא הוזן" : undefined} />
  );
  return (
    <div className="rounded-lg border border-slate-200 p-3 text-sm">
      <h3 className="mb-1 font-bold text-slate-700">הערכת עלות לחלק בודד</h3>
      <p className="text-slate-600">
        חלקו בעוגה טיפוסית (צפיפות 10%): {(estimate.shareOfBuild * 100).toFixed(2)}%.{" "}
        {estimate.cost.price === null
          ? "לא הוזנו כל המחירים, ולכן אין סכום."
          : `מחיר משוער: ${estimate.cost.price.toFixed(0)} ${rates.currencyHe}.`}
      </p>
      <p className="mt-1 text-xs text-slate-400">ההערכה תלויה בחלקים שיודפסו יחד איתו. המספר המדויק מתקבל במודול הקינון.</p>
      <details className="mt-2">
        <summary className="cursor-pointer text-slate-600">מחירים (נשמרים במכשיר, משותפים עם הקינון)</summary>
        <div className="mt-2 grid grid-cols-2 gap-3">
          {rate("powderPricePerKg", "מחיר אבקה", `${rates.currencyHe} לק״ג`)}
          {rate("agentsCostPerBuild", "אייג׳נטים", `${rates.currencyHe} לעוגה`)}
          {rate("machineHourRate", "שעת מכונה", `${rates.currencyHe} לשעה`)}
          {rate("laborCostPerBuild", "עבודה", `${rates.currencyHe} לעוגה`)}
          <NumberInput labelHe="תוספת על העלות" unitHe="%" value={rates.marginPct} min={0} max={500} onChange={(v) => onRatesChange((r) => ({ ...r, marginPct: v }))} />
        </div>
      </details>
    </div>
  );
}

export interface ExportPanelProps {
  /** Progress and message of the module, already rendered. */
  status: ReactNode;
  report: PartReport | null;
  /** Go back to the findings. */
  onSeeProblems: () => void;
  /** Weight of the part as loaded, grams. */
  beforeGrams: number;
  /** Weight now, grams. */
  afterGrams: number;
  /** What was done to the part, as one line. */
  changesHe: string;
  /** `CostEstimateCard`, already rendered (or nothing). */
  costCard: ReactNode;
  /** The part was opened from the nesting list and is saved back to its row. */
  fromNest: boolean;
  onSaveToNest: () => void;
  /** Copies to add to the nesting list. */
  nestQuantity: number;
  onNestQuantityChange: (value: number) => void;
  onAddToNest: () => void;
  /** Nothing can be handed on: a calculation is running, or there is no part. */
  disabled: boolean;
  canDownload: boolean;
  onDownload: () => void;
}

export function ExportPanel(props: ExportPanelProps) {
  const { status, report, onSeeProblems, beforeGrams, afterGrams, changesHe, costCard, fromNest, onSaveToNest } = props;
  const { nestQuantity, onNestQuantityChange, onAddToNest, disabled, canDownload, onDownload } = props;
  return (
    <div className="flex flex-col gap-3">
      {status}
      {report && !report.printable && (
        <Notice tone="error">
          {report.errorCount === 1 ? "נשארה בעיה חוסמת אחת" : `נשארו ${report.errorCount} בעיות חוסמות`}. אפשר להוריד את הקובץ, אבל הוא אינו מוכן להדפסה.{" "}
          <button type="button" className="font-bold underline" data-testid="prep-export-see-problems" onClick={onSeeProblems}>
            הצג את הבעיות
          </button>
        </Notice>
      )}
      <table className="w-full border-collapse text-sm" data-testid="prep-before-after">
        <thead>
          <tr className="bg-slate-50 text-xs text-slate-500">
            <th className="border border-slate-200 px-2 py-1.5 text-start" />
            <th className="border border-slate-200 px-2 py-1.5 text-start">לפני</th>
            <th className="border border-slate-200 px-2 py-1.5 text-start">אחרי</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td className="border border-slate-200 px-2 py-1.5">משקל</td>
            <td className="border border-slate-200 px-2 py-1.5">{g1(beforeGrams)} ג׳</td>
            <td className="border border-slate-200 px-2 py-1.5 font-bold">{g1(afterGrams)} ג׳</td>
          </tr>
          <tr>
            <td className="border border-slate-200 px-2 py-1.5">חיסכון</td>
            <td className="border border-slate-200 px-2 py-1.5">—</td>
            <td className="border border-slate-200 px-2 py-1.5">{beforeGrams > 0 ? `${(((beforeGrams - afterGrams) / beforeGrams) * 100).toFixed(0)}%` : "—"}</td>
          </tr>
          <tr>
            <td className="border border-slate-200 px-2 py-1.5">מה נעשה</td>
            <td className="border border-slate-200 px-2 py-1.5">—</td>
            <td className="border border-slate-200 px-2 py-1.5">{changesHe}</td>
          </tr>
        </tbody>
      </table>
      {costCard}
      {fromNest ? (
        <PrimaryButton onClick={onSaveToNest} disabled={disabled} testId="prep-save-to-nest">
          שמור וחזור לרשימת הקינון
        </PrimaryButton>
      ) : (
        <div className="rounded-lg border border-slate-200 p-3">
          <h3 className="mb-2 text-sm font-bold text-slate-700">המשך לקינון</h3>
          <div className="flex items-center gap-3">
            <span className="text-sm text-slate-600">כמות</span>
            <QuantityStepper value={nestQuantity} onChange={onNestQuantityChange} min={1} max={100000} ariaLabel="כמות לרשימת הקינון" testId="prep-nest-qty" />
            <div className="flex-1">
              <PrimaryButton onClick={onAddToNest} disabled={disabled} testId="prep-add-to-nest">
                הוסף לרשימת הקינון
              </PrimaryButton>
            </div>
          </div>
        </div>
      )}
      <SecondaryButton
        testId="prep-download"
        disabled={!canDownload}
        onClick={onDownload}
      >
        הורד STL (במילימטרים)
      </SecondaryButton>
    </div>
  );
}
