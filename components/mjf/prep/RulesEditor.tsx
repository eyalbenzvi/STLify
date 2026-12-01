"use client";

/**
 * The thresholds of the design-rule checks, editable per material.
 *
 * Every rule is a setting: a bureau tunes it once to its own process rather
 * than learning to ignore a warning that fires on every part. A changed
 * value says so next to the field, and one button restores the defaults.
 */

import { defaultDesignRulesFor, type MjfDesignRules } from "@/lib/mjf/profiles";
import { NumberInput } from "../ModuleShell";

const FIELDS: { key: keyof MjfDesignRules; labelHe: string; unitHe: string; min: number; max: number; step: number }[] = [
  { key: "minWallErrorMm", labelHe: "דופן: חוסם מתחת ל-", unitHe: "מ״מ", min: 0.2, max: 5, step: 0.1 },
  { key: "minWallWarnMm", labelHe: "דופן: הערה מתחת ל-", unitHe: "מ״מ", min: 0.3, max: 8, step: 0.1 },
  { key: "minHoleDiameterMm", labelHe: "חור: עלול להיסתם מתחת ל-", unitHe: "מ״מ", min: 0.3, max: 5, step: 0.1 },
  { key: "minHoleClosedMm", labelHe: "חור: נסתם מתחת ל-", unitHe: "מ״מ", min: 0.1, max: 3, step: 0.1 },
  { key: "blindHoleDepthRatio", labelHe: "חור עיוור: עומק מעל פי", unitHe: "קטרים", min: 1, max: 20, step: 0.5 },
  { key: "minEmbossMm", labelHe: "פרט מובלט או מוטבע", unitHe: "מ״מ", min: 0.2, max: 3, step: 0.1 },
  { key: "minPinDiameterMm", labelHe: "פין: קוטר מינימלי", unitHe: "מ״מ", min: 0.3, max: 5, step: 0.1 },
  { key: "minLongPinDiameterMm", labelHe: "פין ארוך: קוטר מינימלי", unitHe: "מ״מ", min: 0.5, max: 8, step: 0.1 },
  { key: "longPinLengthMm", labelHe: "פין ארוך הוא מעל", unitHe: "מ״מ", min: 2, max: 100, step: 1 },
  { key: "shallowFaceAngleDeg", labelHe: "פאה כמעט שטוחה: מתחת ל-", unitHe: "°", min: 5, max: 45, step: 1 },
  { key: "minBodyClearanceMm", labelHe: "מרווח בין גופים וחלקים נעים", unitHe: "מ״מ", min: 0.2, max: 3, step: 0.1 },
  { key: "tinyPartMm", labelHe: "חלק זעיר: מתחת ל-", unitHe: "מ״מ", min: 1, max: 30, step: 1 },
  { key: "thickSectionWarnMm", labelHe: "אזור עבה: מעל", unitHe: "מ״מ", min: 4, max: 50, step: 1 },
];

export function RulesEditor({ materialId, materialNameHe, rules, onChange, onReset, disabled, open, onOpenChange }: {
  materialId: string;
  materialNameHe: string;
  /** The rules in force (defaults with the user's edits). */
  rules: MjfDesignRules;
  onChange: (key: keyof MjfDesignRules, value: number) => void;
  onReset: () => void;
  disabled: boolean;
  /** Held by the caller: the panel is rebuilt after every re-check, and the section must stay open. */
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const defaults = defaultDesignRulesFor(materialId);
  const changed = FIELDS.filter((f) => rules[f.key] !== defaults[f.key]).length;
  return (
    <details className="rounded-md border border-slate-200 p-3" data-testid="prep-rules" open={open}>
      {/* Opened by the click itself, not by the browser's later "toggle"
          event: a threshold edited right after opening starts a check, the
          panel is rebuilt, and a toggle that had not fired yet was lost —
          the editor came back closed. */}
      <summary
        className="cursor-pointer max-lg:py-2.5 text-sm font-bold text-slate-700"
        onClick={(e) => {
          e.preventDefault();
          onOpenChange(!open);
        }}
      >
        ספי הבדיקה ל-{materialNameHe}
        {changed > 0 && <span className="ms-2 text-xs font-normal text-blue-700">● שונה ({changed})</span>}
      </summary>
      <p className="mt-2 text-xs leading-relaxed text-slate-500">
        ברירות המחדל הן הנחיות התכן המקובלות ל-MJF וערכי ניסיון. שינוי סף מריץ את הבדיקה מחדש, ונשמר במכשיר הזה לכל חומר בנפרד.
      </p>
      <fieldset disabled={disabled} className="mt-2 grid grid-cols-2 gap-3 max-sm:grid-cols-1">
        {FIELDS.map((f) => (
          <NumberInput
            key={f.key}
            labelHe={f.labelHe}
            unitHe={f.unitHe}
            value={rules[f.key]}
            min={f.min}
            max={f.max}
            step={f.step}
            onChange={(v) => onChange(f.key, v)}
            testId={`prep-rule-${f.key}`}
            hintHe={rules[f.key] !== defaults[f.key] ? `שונה מברירת המחדל (${defaults[f.key]})` : undefined}
          />
        ))}
      </fieldset>
      <button
        type="button"
        className="mt-3 text-sm text-blue-700 underline disabled:text-slate-300 max-lg:min-h-11"
        data-testid="prep-rules-reset"
        disabled={disabled || changed === 0}
        onClick={onReset}
      >
        אפס לברירות המחדל
      </button>
    </details>
  );
}
