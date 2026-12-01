"use client";

/**
 * Dimension calibration (F-11a): the residual scale factors of the current
 * material, and the helper that derives them from a measured specimen.
 */

import { useState } from "react";
import { clampScale, isUnitScale, scaleLimit, suggestScale, type ScaleFactors, type ScaleSuggestion } from "@/lib/nesting/scale";
import { Notice, NumberInput, PrimaryButton, SecondaryButton } from "../ModuleShell";

const AXES = ["X", "Y", "Z"] as const;
export const SCALE_WARNING_HE =
  "פרופיל ההדפסה של HP כבר מפצה על התכווצות. הזינו כאן רק סטייה שנמדדה על חלק מודפס. מקדם שמועתק מתוכנה אחרת יגרום לפיצוי כפול.";

export function scaleTextHe(f: ScaleFactors): string {
  return `X ${f[0].toFixed(3)} · Y ${f[1].toFixed(3)} · Z ${f[2].toFixed(3)}`;
}

export function ScaleSection({ factors, materialId, materialNameHe, onChange }: { factors: ScaleFactors; materialId: string; materialNameHe: string; onChange: (factors: ScaleFactors) => void }) {
  const limit = scaleLimit(materialId);
  const [nominal, setNominal] = useState<(number | null)[]>([null, null, null]);
  const [measured, setMeasured] = useState<(number | null)[]>([null, null, null]);
  const [suggestion, setSuggestion] = useState<ScaleSuggestion | null>(null);
  const active = !isUnitScale(factors);
  const setAxis = (a: number, v: number): void => {
    const next = factors.slice() as ScaleFactors;
    next[a] = v;
    onChange(clampScale(next, materialId));
  };
  const put = (list: (number | null)[], a: number, v: number): (number | null)[] => list.map((x, i) => (i === a ? (Number.isFinite(v) ? v : null) : x));
  return (
    <details className="rounded-md border border-slate-200 p-3" data-testid="nest-scale">
      <summary className="cursor-pointer text-sm font-bold text-slate-700 max-lg:py-2.5">
        כיול מידות (תיקון שיורי) <span className="font-normal text-slate-500">· {active ? scaleTextHe(factors) : "כבוי"}</span>
        {active && <span className="ms-2 inline-flex items-center gap-1 text-xs font-normal text-blue-700"><span className="h-1.5 w-1.5 rounded-full bg-blue-600" />שונה</span>}
      </summary>
      <div className="mt-3 flex flex-col gap-3">
        <p className="text-xs text-slate-500">
          נשמר לחומר {materialNameHe}. תחום מותר: <span dir="ltr">{(1 - limit).toFixed(3)}–{(1 + limit).toFixed(3)}</span>. מוחל בקובצי הייצוא בלבד, על כל חלק סביב מרכזו.
        </p>
        <div className="grid grid-cols-3 gap-2">
          {AXES.map((axis, a) => (
            <NumberInput key={axis} labelHe={`מקדם ${axis}`} value={factors[a]} min={1 - limit} max={1 + limit} step={0.001} onChange={(v) => setAxis(a, v)} hintHe="1.000 = ללא שינוי" testId={`nest-scale-${axis.toLowerCase()}`} />
          ))}
        </div>
        <button type="button" className="self-start text-sm text-blue-700 underline disabled:text-slate-300 disabled:no-underline max-lg:min-h-11" disabled={!active} data-testid="nest-scale-reset" onClick={() => onChange([1, 1, 1])}>
          אפס ל-1.000
        </button>
        {active && (
          <Notice tone="warn" testId="nest-scale-warning">
            {SCALE_WARNING_HE}
          </Notice>
        )}
        <details className="rounded-md border border-slate-200 p-3" data-testid="nest-scale-helper">
          <summary className="cursor-pointer text-sm text-slate-700 max-lg:py-2.5">עוזר כיול: יש לי מדידות של דגם</summary>
          <p className="my-2 text-xs text-slate-500">מדדו דגם שהודפס עם מקדם 1.000. ציר שנשאר ריק לא ישתנה.</p>
          <div className="grid grid-cols-1 gap-2 lg:grid-cols-3">
            {AXES.map((axis, a) => (
              <fieldset key={axis} className="flex flex-col gap-2 rounded border border-slate-200 p-2">
                <legend className="px-1 text-xs font-bold text-slate-600">ציר {axis}</legend>
                <NumberInput labelHe="מידה בקובץ" unitHe="מ״מ" value={nominal[a] ?? Number.NaN} min={0} step={0.01} onChange={(v) => { setNominal(put(nominal, a, v)); setSuggestion(null); }} testId={`nest-scale-nominal-${axis.toLowerCase()}`} />
                <NumberInput labelHe="מידה שנמדדה" unitHe="מ״מ" value={measured[a] ?? Number.NaN} min={0} step={0.01} onChange={(v) => { setMeasured(put(measured, a, v)); setSuggestion(null); }} testId={`nest-scale-measured-${axis.toLowerCase()}`} />
              </fieldset>
            ))}
          </div>
          <div className="mt-2 flex flex-col gap-2">
            <SecondaryButton onClick={() => setSuggestion(suggestScale(nominal, measured, materialId))} testId="nest-scale-suggest">
              חשב מקדמים
            </SecondaryButton>
            {suggestion && suggestion.outOfRange.length > 0 && (
              <Notice tone="error" testId="nest-scale-refused">
                {suggestion.outOfRange
                  .map((a) => `המדידה בציר ${AXES[a]} נותנת מקדם ${(suggestion.raw[a] as number).toFixed(3)}, מחוץ לתחום המותר ל-${materialNameHe} (±${(limit * 100).toFixed(1)}%).`)
                  .join(" ")}{" "}
                סטייה כזאת אינה התכווצות שיורית; בדקו את המדידה או את כיול המכונה. המקדמים לא שונו.
              </Notice>
            )}
            {suggestion && suggestion.outOfRange.length === 0 && (
              <>
                <p className="text-sm" data-testid="nest-scale-suggestion">
                  הצעה: <span dir="ltr" className="font-bold">{scaleTextHe(suggestion.factors)}</span>
                </p>
                <PrimaryButton
                  onClick={() => {
                    onChange(clampScale(suggestion.factors, materialId));
                    setSuggestion(null);
                  }}
                  testId="nest-scale-apply"
                >
                  החל את המקדמים
                </PrimaryButton>
              </>
            )}
          </div>
        </details>
      </div>
    </details>
  );
}
