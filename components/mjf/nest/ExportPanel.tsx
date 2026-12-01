"use client";

/**
 * The "export" step of the nesting module.
 *
 * `ExportPanel` is the frame: job name, the warnings and the download
 * buttons. The two cards inside it are components of their own, passed in
 * already rendered: `TargetPicker` (which build software, hence which files)
 * and `RatesCard` (prices for the report).
 */

import type { ReactNode } from "react";
import type { MjfCostRates } from "@/lib/mjf/profiles";
import type { NestResult } from "@/lib/nesting/types";
import { MobileActionBar, Notice, NumberInput, PrimaryButton, SecondaryButton } from "../ModuleShell";
import { TARGETS, type Carriers, type ExportTarget } from "./shared";

export function TargetPicker({ target, carriers, copies, onPickTarget, onToggleCarrier }: {
  target: ExportTarget;
  carriers: Carriers;
  /** Placed copies over all builds: the number of STL files there would be. */
  copies: number;
  onPickTarget: (target: ExportTarget, carriers: Carriers) => void;
  /** A hand-picked file set; the target becomes "custom". */
  onToggleCarrier: (key: keyof Carriers, included: boolean) => void;
}) {
  return (
    <fieldset className="flex flex-col gap-2 rounded-md border border-slate-200 p-3 text-sm">
      <legend className="px-1 text-slate-600">לאיזו תוכנה טוענים</legend>
      {TARGETS.map((t) => (
        <label key={t.id} className="flex items-start gap-2 max-lg:min-h-11 max-lg:items-center max-lg:gap-3">
          <input
            type="radio"
            name="target"
            className="mt-1"
            checked={target === t.id}
            data-testid={`nest-target-${t.id}`}
            onChange={() => onPickTarget(t.id, t.carriers)}
          />
          <span>{t.labelHe} <span className="block text-xs text-slate-500">{t.hintHe}</span></span>
        </label>
      ))}
      <details>
        <summary className="cursor-pointer text-xs text-slate-500 max-lg:py-3 max-lg:text-sm">התאמה ידנית של הקבצים</summary>
        <div className="mt-2 flex flex-col gap-1.5">
          {([["instanced3mf", "3MF עם מיקומים"], ["flat3mf", "3MF שטוח (כל חלק כתוב במקומו)"], ["stlZip", `STL לכל עותק, כבר במקומו (${copies} קבצים)`]] as const).map(([key, labelHe]) => (
            <label key={key} className="flex items-center gap-2 max-lg:min-h-11 max-lg:gap-3">
              <input
                type="checkbox"
                checked={carriers[key]}
                onChange={(e) => onToggleCarrier(key, e.target.checked)}
              />
              {labelHe}
            </label>
          ))}
        </div>
      </details>
    </fieldset>
  );
}

export function RatesCard({ rates, onChange }: {
  rates: MjfCostRates;
  onChange: (update: (rates: MjfCostRates) => MjfCostRates) => void;
}) {
  const rate = (key: "powderPricePerKg" | "agentsCostPerBuild" | "machineHourRate" | "laborCostPerBuild", labelHe: string, unitHe: string) => (
    <NumberInput
      labelHe={labelHe}
      unitHe={unitHe}
      value={rates[key] ?? Number.NaN}
      min={0}
      onChange={(v) => onChange((r) => ({ ...r, [key]: v }))}
      hintHe={rates[key] === null ? "לא הוזן" : undefined}
    />
  );
  return (
    <details className="rounded-md border border-slate-200 p-3">
      <summary className="cursor-pointer text-sm font-bold text-slate-700 max-lg:py-2.5">מחירים לדוח (נשמרים במכשיר)</summary>
      <p className="my-2 text-xs text-slate-500">בלי מחירים הדוח מציג כמויות בלבד: ק״ג אבקה ושעות.</p>
      <div className="grid grid-cols-2 gap-3">
        {rate("powderPricePerKg", "מחיר אבקה", `${rates.currencyHe} לק״ג`)}
        {rate("agentsCostPerBuild", "אייג׳נטים (Fusing / Detailing)", `${rates.currencyHe} לעוגה`)}
        {rate("machineHourRate", "שעת מכונה", `${rates.currencyHe} לשעת הדפסה`)}
        {rate("laborCostPerBuild", "עבודה", `${rates.currencyHe} לעוגה`)}
        <NumberInput
          labelHe="תוספת על העלות"
          unitHe="%"
          value={rates.marginPct}
          min={0}
          max={500}
          onChange={(v) => onChange((r) => ({ ...r, marginPct: v }))}
          hintHe={rates.marginPct > 0 ? `רווח מהמחיר: ${((rates.marginPct / (100 + rates.marginPct)) * 100).toFixed(0)}%` : undefined}
        />
      </div>
    </details>
  );
}

export interface ExportPanelProps {
  /** The step's messages, already rendered. */
  notes: ReactNode;
  result: NestResult;
  activeBuild: number;
  jobName: string;
  /** The name used when the field is left empty. */
  jobNamePlaceholder: string;
  onJobNameChange: (name: string) => void;
  /** `TargetPicker`, already rendered. */
  targetPicker: ReactNode;
  /** `RatesCard`, already rendered. */
  ratesCard: ReactNode;
  /** No file type is selected: there is nothing to download. */
  nothing: boolean;
  /** The operator ticked "checked, export anyway" for a build with problems. */
  exportAnyway: boolean;
  onExportAnywayChange: (value: boolean) => void;
  exporting: boolean;
  onExport: (buildIndices: number[]) => void;
  /** Open the build sheet of the build on screen in a new tab. */
  onOpenReport: () => void;
  exportedCount: number;
  /** Keep in the list only what was not sent to print. */
  onRemoveExported: () => void;
  /** Shown above the target picker (order completeness). */
  beforeTargets?: ReactNode;
  /** Shown after the prices (identifiers per copy). */
  afterRates?: ReactNode;
  /** Shown right above the export button (calibration line, blocking checks). */
  aboveExport?: ReactNode;
  /** The export is refused for a reason shown in `aboveExport`. */
  blocked?: boolean;
}

export function ExportPanel(props: ExportPanelProps) {
  const { notes, result, activeBuild, jobName, jobNamePlaceholder, onJobNameChange, targetPicker, ratesCard, nothing } = props;
  const { exportAnyway, onExportAnywayChange, exporting, onExport, onOpenReport, exportedCount, onRemoveExported } = props;
  const risky = result.builds.some((b) => b.spacingViolations.length > 0 || b.interlocked.length > 0);
  return (
    <div className="flex flex-col gap-3">
      {notes}
      <label className="flex flex-col gap-1 text-sm">
        <span className="text-slate-600">שם העבודה (מופיע בשמות הקבצים ובדף העוגה)</span>
        <input
          className="rounded-md border border-slate-300 px-2 py-1.5 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-200 max-lg:min-h-11"
          dir="ltr"
          value={jobName}
          placeholder={jobNamePlaceholder}
          data-testid="nest-job-name"
          onChange={(e) => onJobNameChange(e.target.value.replace(/[\\/:*?"<>|]+/g, "-"))}
        />
      </label>
      {props.beforeTargets}
      {targetPicker}
      {ratesCard}
      {props.afterRates}
      <Notice tone="warn">
        לא נבדק אם תוכנת ההעמסה שלכם שומרת על המיקומים בקובץ מיובא. בעוגה הראשונה השוו את מה שנטען מול הדוח לפני ההדפסה.
      </Notice>
      {risky && (
        <Notice tone="error" testId="nest-export-guard">
          באחת העוגות יש חלקים קרובים מדי או חלקים לכודים זה בזה.{" "}
          <label className="inline-flex items-center gap-1.5 font-bold">
            <input type="checkbox" checked={exportAnyway} onChange={(e) => onExportAnywayChange(e.target.checked)} />
            בדקתי, ייצא בכל זאת
          </label>
        </Notice>
      )}
      {props.aboveExport}
      <MobileActionBar>
        <PrimaryButton onClick={() => onExport(result.builds.map((_, i) => i))} disabled={exporting || nothing || props.blocked === true || (risky && !exportAnyway)} testId="nest-export-all">
          {exporting ? "מכין קבצים…" : nothing ? "בחרו לפחות קובץ אחד" : result.builds.length > 1 ? `הורד את כל ${result.builds.length} העוגות` : "הורד את העוגה"}
        </PrimaryButton>
      </MobileActionBar>
      {result.builds.length > 1 && (
        <SecondaryButton onClick={() => onExport([activeBuild])} disabled={exporting || nothing || props.blocked === true || (risky && !exportAnyway)}>
          הורד רק את עוגה {activeBuild + 1}
        </SecondaryButton>
      )}
      <SecondaryButton
        testId="nest-open-report"
        onClick={onOpenReport}
      >
        פתח את דף עוגה {activeBuild + 1} (להדפסה או PDF)
      </SecondaryButton>
      {exportedCount > 0 && (
        <Notice tone="ok" testId="nest-exported">
          {exportedCount === 1 ? "העוגה ירדה. אם היא נשלחת להדפסה:" : `${exportedCount} עוגות ירדו. אם הן נשלחות להדפסה:`}{" "}
          <button type="button" className="font-bold underline" data-testid="nest-remove-exported" onClick={onRemoveExported}>
            השאר ברשימה רק את מה שעוד לא הודפס
          </button>
        </Notice>
      )}
    </div>
  );
}
