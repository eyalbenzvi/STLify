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
import { g1, type GeometryApproval } from "./shared";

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
        <summary className="cursor-pointer max-lg:py-2.5 text-slate-600">מחירים (נשמרים במכשיר, משותפים עם הקינון)</summary>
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
  /** Changes made here to the customer's geometry, each with its numbers. */
  customerChanges: string[];
  /** True when one of them blocks the hand-over to nesting until signed off. */
  mustSign: boolean;
  /** The pricer's sign-off on them (gate G1b); null until given. */
  approval: GeometryApproval | null;
  onApprovalChange: (approval: GeometryApproval | null) => void;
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
  const { customerChanges, approval, onApprovalChange, mustSign } = props;
  const signed = !!approval && approval.initials.trim().length >= 2 && approval.reference.trim().length >= 2;
  const approved = !mustSign || signed;
  return (
    <div className="flex flex-col gap-3">
      {status}
      {!report && (
        <Notice tone="warn" testId="prep-export-unchecked">
          בדיקת החלק לא הושלמה, ולכן אין כאן משקל ומצב עדכניים.{" "}
          <button type="button" className="font-bold underline" onClick={onSeeProblems}>
            עבור לבדיקה
          </button>
        </Notice>
      )}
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
            <td className="border border-slate-200 px-2 py-1.5 font-bold">{report ? `${g1(afterGrams)} ג׳` : "—"}</td>
          </tr>
          <tr>
            <td className="border border-slate-200 px-2 py-1.5">חיסכון</td>
            <td className="border border-slate-200 px-2 py-1.5">—</td>
            <td className="border border-slate-200 px-2 py-1.5">{report && beforeGrams > 0 ? `${(((beforeGrams - afterGrams) / beforeGrams) * 100).toFixed(0)}%` : "—"}</td>
          </tr>
          <tr>
            <td className="border border-slate-200 px-2 py-1.5">מה נעשה</td>
            <td className="border border-slate-200 px-2 py-1.5">—</td>
            <td className="border border-slate-200 px-2 py-1.5">{changesHe}</td>
          </tr>
        </tbody>
      </table>
      {costCard}
      {customerChanges.length > 0 && (
        <div className={`rounded-lg border p-3 text-sm ${signed ? "border-emerald-200 bg-emerald-50" : "border-amber-200 bg-amber-50"}`} data-testid="prep-g1b">
          <h3 className="font-bold text-slate-800">שינוי בגאומטריה של הלקוח</h3>
          <p className="mt-1 text-slate-700">
            החלק שונה כאן. {mustSign ? "לפני שהוא נכנס לרשימת הקינון נדרש אישור של מי שמתמחר מול הלקוח:" : "רשמו את האישור של מי שמתמחר מול הלקוח לשינויים האלה:"}
          </p>
          <ul className="mt-1 list-disc ps-5 text-slate-700">
            {customerChanges.map((c, i) => (
              <li key={i}>{c}</li>
            ))}
          </ul>
          <div className="mt-2 grid grid-cols-2 gap-2 max-sm:grid-cols-1">
            <label className="flex flex-col gap-1">
              <span className="text-slate-600">אושר ע״י (ראשי תיבות)</span>
              <input
                className="rounded-md border border-slate-300 px-2 py-1.5 max-lg:min-h-11"
                value={approval?.initials ?? ""}
                maxLength={6}
                data-testid="prep-g1b-initials"
                onChange={(e) => onApprovalChange({ initials: e.target.value, reference: approval?.reference ?? "" })}
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-slate-600">אסמכתה (מייל, הזמנה)</span>
              <input
                className="rounded-md border border-slate-300 px-2 py-1.5 max-lg:min-h-11"
                value={approval?.reference ?? ""}
                maxLength={60}
                data-testid="prep-g1b-reference"
                onChange={(e) => onApprovalChange({ initials: approval?.initials ?? "", reference: e.target.value })}
              />
            </label>
          </div>
          <p className="mt-1 text-xs text-slate-500">
            {signed ? "האישור נרשם ועובר עם החלק." : mustSign ? "בלי אישור אפשר להוריד את הקובץ, אבל לא להוסיף אותו לרשימת הקינון." : "השינויים נרשמים עם החלק גם בלי אישור; מומלץ לאשר לפני ההדפסה."}
          </p>
        </div>
      )}
      {fromNest ? (
        <PrimaryButton onClick={onSaveToNest} disabled={disabled || !approved} testId="prep-save-to-nest">
          שמור וחזור לרשימת הקינון
        </PrimaryButton>
      ) : (
        <div className="rounded-lg border border-slate-200 p-3">
          <h3 className="mb-2 text-sm font-bold text-slate-700">המשך לקינון</h3>
          <div className="flex items-center gap-3">
            <span className="text-sm text-slate-600">כמות</span>
            <QuantityStepper value={nestQuantity} onChange={onNestQuantityChange} min={1} max={100000} ariaLabel="כמות לרשימת הקינון" testId="prep-nest-qty" />
            <div className="flex-1">
              <PrimaryButton onClick={onAddToNest} disabled={disabled || !approved} testId="prep-add-to-nest">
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
