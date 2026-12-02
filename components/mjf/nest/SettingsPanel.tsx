"use client";

/**
 * The "settings" step of the nesting module: the four settings that matter,
 * what to plan, the pre-flight notes, the start button and the advanced
 * settings folded away.
 */

import type { ReactNode } from "react";
import { HE } from "@/lib/mjf/hebrew";
import type { MjfNestSettings } from "@/lib/nesting/settings";
import { MobileActionBar, Notice, NumberInput, PrimaryButton, SecondaryButton } from "../ModuleShell";
import type { PoolPart } from "../nestPool";
import { HeatSection } from "./HeatSection";
import { machine, type PlanScope } from "./shared";
import { ZonesSection, zoneError } from "./ZonesSection";

/** What the run is about to assume about the parts that take part in it. */
export interface NestPreflight {
  /** Rows with a quantity above zero. */
  includedCount: number;
  /** Of those, how many have no finished check (pending or failed). */
  unchecked: number;
  /** Of those, how many are still being checked. */
  pending: number;
  /** Parts whose check found blocking problems. */
  blocking: PoolPart[];
  /** Parts whose units were guessed and not confirmed. */
  unconfirmed: PoolPart[];
  /** Parts small enough to get lost outside a cage. */
  tinyCount: number;
  /** Kits of the run: name, member rows, copies. */
  kits?: { name: string; rows: number; copies: number }[];
}

export interface SettingsPanelProps {
  /** The step's messages, already rendered. */
  notes: ReactNode;
  settings: MjfNestSettings;
  /** Change one setting (and drop the result made with the old value). */
  onSet: <K extends keyof MjfNestSettings>(key: K, value: MjfNestSettings[K]) => void;
  scope: PlanScope;
  onScopeChange: (scope: PlanScope) => void;
  preflight: NestPreflight;
  /** Set the quantity of every blocking part to zero. */
  onExcludeBlocking: () => void;
  onBackToParts: () => void;
  hasParts: boolean;
  running: boolean;
  onStart: () => void;
  onResetDefaults: () => void;
  /** The templates row (F-17a), already rendered. */
  templatesBar?: ReactNode;
  /** The zones section was opened or closed. */
  onZonesToggle?: (open: boolean) => void;
  /** Further advanced sections (calibration, …), already rendered. */
  advancedExtra?: ReactNode;
  /** The sinter-cage options shown while caging is on, already rendered. */
  cageExtra?: ReactNode;
  /** A reason the run cannot start, shown above the button. */
  blockedHe?: string | null;
}

export function SettingsPanel(props: SettingsPanelProps) {
  const { notes, settings, onSet: set, scope, onScopeChange, onExcludeBlocking, onBackToParts, hasParts, running, onStart, onResetDefaults } = props;
  const { includedCount, unchecked, pending, blocking, unconfirmed, tinyCount } = props.preflight;
  const zoneProblem = settings.zones.map(zoneError).find((e) => e !== null) ?? null;
  const blockedHe = props.blockedHe ?? (zoneProblem ? `אי אפשר לקנן: ${zoneProblem} תקנו את האזור ב״הגדרות מתקדמות״.` : null);
  return (
    <div className="flex flex-col gap-4">
      {notes}
      {props.templatesBar}
      <div className="grid grid-cols-2 gap-3">
        <NumberInput labelHe="מרחק בין חלקים" unitHe="מ״מ" value={settings.spacingMm} min={1} max={30} step={0.5} onChange={(v) => set("spacingMm", v)} testId="nest-spacing" />
        <NumberInput labelHe="שוליים מהדפנות" unitHe="מ״מ" value={settings.marginSideMm} min={0} max={50} onChange={(v) => set("marginSideMm", v)} hintHe="לחלקים מדויקים או קוסמטיים מומלץ 10–15 מ״מ" testId="nest-margin-side" />
        <NumberInput labelHe="צפיפות מרבית" unitHe="%" value={settings.maxDensityPct} min={1} max={100} onChange={(v) => set("maxDensityPct", v)} hintHe="100 = בלי תקרה" testId="nest-density" />
        <NumberInput labelHe="זמן חישוב מרבי" unitHe="שניות" value={settings.timeBudgetSec} min={0} max={900} step={10} onChange={(v) => set("timeBudgetSec", v)} hintHe="לכל העוגות יחד. אפשר לעצור בכל רגע" testId="nest-budget" />
      </div>
      <fieldset className="flex flex-col gap-1.5 text-sm">
        <legend className="mb-1 text-slate-600">מה לתכנן</legend>
        {([["all", "את כל הרשימה", "כמה עוגות שיידרשו"], ["next", "רק את העוגה הבאה", "כל הזמן מושקע בעוגה אחת; השאר נשאר בתור"]] as const).map(([value, labelHe, hintHe]) => (
          <label key={value} className="flex items-start gap-2 max-lg:min-h-11 max-lg:items-center max-lg:gap-3">
            <input
              type="radio"
              name="scope"
              className="mt-1"
              checked={scope === value}
              data-testid={`nest-scope-${value}`}
              onChange={() => onScopeChange(value)}
            />
            <span>{labelHe} <span className="text-xs text-slate-500">· {hintHe}</span></span>
          </label>
        ))}
      </fieldset>
      <p className="text-xs leading-relaxed text-slate-500">
        {settings.maxDensityPct >= 100
          ? `כל עוגה תמולא עד שלא ייכנס בה חלק נוסף. מעל ${settings.warnDensityPct}% צפיפות תוצג אזהרת איכות.`
          : `כל עוגה תיסגר ב-${settings.maxDensityPct}% צפיפות גם אם נשאר בה מקום.`}
      </p>

      {/* Pre-flight: what the run is about to assume. */}
      <div className="flex flex-col gap-2" data-testid="nest-preflight">
        {(props.preflight.kits ?? []).length > 0 && (
          <Notice tone="info" testId="nest-preflight-kits">
            {props.preflight.kits!.length === 1 ? "ערכה אחת" : `${props.preflight.kits!.length} ערכות`}:{" "}
            {props.preflight.kits!.map((k) => `${k.name} (${k.rows} חלקים, ${k.copies} עותקים)`).join(", ")}. כל ערכה מקוננת כגוש אחד ונשארת בעוגה אחת.
            {props.preflight.kits!.some((k) => k.rows < 2) && " ערכה עם חלק אחד תקונן כחלק רגיל."}
          </Notice>
        )}
        {unchecked > 0 && (
          <Notice tone={pending > 0 ? "info" : "warn"} testId="nest-preflight-checks">
            {pending > 0
              ? `הבדיקה ברקע עדיין רצה: נבדקו ${includedCount - unchecked} מתוך ${includedCount} חלקים. `
              : `${HE.parts(unchecked)} לא נבדקו. `}
            בלי תוצאת בדיקה, המרחק המוגדל לחלקים מסיביים לא יופעל עליהם.
          </Notice>
        )}
        {blocking.length > 0 && (
          <Notice tone="error" testId="nest-preflight-blocking">
            {blocking.length === 1 ? "לחלק אחד יש בעיות חוסמות והוא ייכנס לעוגה כמות שהוא:" : `ל-${blocking.length} חלקים יש בעיות חוסמות והם ייכנסו לעוגה כמות שהם:`} {blocking.slice(0, 4).map((p) => p.name).join(", ")}{blocking.length > 4 ? "…" : ""}.{" "}
            <button
              type="button"
              className="font-bold underline"
              data-testid="nest-exclude-blocking"
              onClick={onExcludeBlocking}
            >
              הוצא אותם מהקינון
            </button>
          </Notice>
        )}
        {unconfirmed.length > 0 && (
          <Notice tone="warn" testId="nest-preflight-units">
            ב-{HE.parts(unconfirmed.length)} היחידות זוהו אוטומטית ולא אושרו: {unconfirmed.slice(0, 4).map((p) => p.name).join(", ")}{unconfirmed.length > 4 ? "…" : ""}. יחידה שגויה פירושה חלק בגודל שגוי.{" "}
            <button type="button" className="font-bold underline" onClick={onBackToParts}>
              חזרה לרשימה לאישור
            </button>
          </Notice>
        )}
        {tinyCount > 0 && !settings.useCages && (
          <Notice tone="warn" testId="nest-preflight-tiny">
            {HE.parts(tinyCount)} קטנים מ-{settings.cageMaxPartMm} מ״מ ועלולים ללכת לאיבוד בפריקה ובהתזה.{" "}
            <label className="inline-flex items-center gap-1.5 font-bold">
              <input type="checkbox" checked={settings.useCages} data-testid="nest-cages-quick" onChange={(e) => set("useCages", e.target.checked)} />
              ארוז אותם בכלוב
            </label>
          </Notice>
        )}
      </div>

      {blockedHe && (
        <Notice tone="error" testId="nest-start-blocked">
          {blockedHe}
        </Notice>
      )}
      <MobileActionBar>
        <PrimaryButton onClick={onStart} disabled={!hasParts || running || pending > 0 || blockedHe !== null} testId="nest-start">
          {pending > 0 ? `ממתין לסיום הבדיקות (${includedCount - unchecked}/${includedCount})` : "התחל קינון"}
        </PrimaryButton>
      </MobileActionBar>
      {pending > 0 && (
        <SecondaryButton onClick={onStart} disabled={running || blockedHe !== null} testId="nest-start-now">
          התחל עכשיו בלי לחכות לבדיקות
        </SecondaryButton>
      )}

      <details className="rounded-md border border-slate-200 p-3" data-testid="nest-advanced">
        <summary className="cursor-pointer text-sm font-bold text-slate-700 max-lg:py-2.5">הגדרות מתקדמות</summary>
        <div className="mt-3 grid grid-cols-2 gap-3">
          <NumberInput labelHe="שוליים מהתחתית" unitHe="מ״מ" value={settings.marginBottomMm} min={0} max={50} onChange={(v) => set("marginBottomMm", v)} />
          <NumberInput labelHe="שוליים מלמעלה" unitHe="מ״מ" value={settings.marginTopMm} min={0} max={50} onChange={(v) => set("marginTopMm", v)} />
          <NumberInput labelHe="גובה בנייה מרבי" unitHe="מ״מ" value={settings.maxBuildHeightMm} min={0} max={machine.buildVolumeMm.z} step={10} onChange={(v) => set("maxBuildHeightMm", v)} hintHe="0 = כל גובה התא" />
          <NumberInput labelHe="מרחק לחלקים מסיביים" unitHe="מ״מ" value={settings.massiveSpacingMm} min={1} max={40} onChange={(v) => set("massiveSpacingMm", v)} hintHe={`חלק שעוביו מעל ${settings.massiveThicknessMm} מ״מ`} />
          <NumberInput labelHe="רזולוציית הקינון" unitHe="מ״מ" value={settings.voxelMm} min={1} max={6} step={0.5} onChange={(v) => set("voxelMm", v)} hintHe="קטן יותר = צפוף יותר ואיטי יותר" />
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-slate-600">כיוונים לחלק חופשי</span>
            <select className="rounded-md border border-slate-300 px-2 py-1.5 text-sm max-lg:min-h-11" value={settings.orientationSamples} onChange={(e) => set("orientationSamples", Number(e.target.value))}>
              <option value={6}>6 (מהיר)</option>
              <option value={12}>12</option>
              <option value={24}>24 (יסודי)</option>
            </select>
          </label>
        </div>
        <label className="mt-3 flex flex-col gap-1 text-sm">
          <span className="text-slate-600">כיוון אוטומטי (לחלק שכיוון ההדפסה שלו ״חופשי״)</span>
          <select className="rounded-md border border-slate-300 px-2 py-1.5 text-sm max-lg:min-h-11" value={settings.autoOrientation} data-testid="nest-auto-orientation" onChange={(e) => set("autoOrientation", e.target.value as MjfNestSettings["autoOrientation"])}>
            <option value="quality">לפי איכות הדפסה</option>
            <option value="density">לפי צפיפות בלבד</option>
          </select>
          <span className="text-xs leading-snug text-slate-400">
            איכות: הצלע הארוכה במישור XY (ציר Z פחות מדויק), וחלק שטוח מוטה מעט כדי שהפאות הגדולות לא יודפסו בדיוק במישור השכבות. צפיפות: הכיוון שנכנס הכי טוב, בלי התחשבות באיכות.
          </span>
        </label>
        {settings.autoOrientation === "quality" && (
          <div className="mt-3 grid grid-cols-2 gap-3">
            <NumberInput labelHe="הטיית חלק שטוח" unitHe="°" value={settings.tiltDeg} min={0} max={45} step={1} testId="nest-tilt-deg" onChange={(v) => set("tiltDeg", v)} />
            <NumberInput labelHe="חלק שטוח: עובי עד" unitHe="% מהרוחב" value={Math.round(settings.flatRatio * 100)} min={5} max={100} step={5} testId="nest-flat-ratio" onChange={(v) => set("flatRatio", v / 100)} />
          </div>
        )}
        <label className="mt-3 flex flex-col gap-1 text-sm">
          <span className="text-slate-600">זוויות ביניים</span>
          <select className="rounded-md border border-slate-300 px-2 py-1.5 text-sm max-lg:min-h-11" value={settings.diagonalMode} data-testid="nest-diagonal" onChange={(e) => set("diagonalMode", e.target.value as MjfNestSettings["diagonalMode"])}>
            <option value="blocked">רק לחלק שלא נכנס אחרת</option>
            <option value="slender">גם לחלקים צרים וארוכים</option>
            <option value="never">אף פעם</option>
          </select>
          <span className="text-xs leading-snug text-slate-400">סיבוב באלכסון משאיר מדרגות על פאות ישרות. נעלו כיוון לחלקים קוסמטיים.</span>
        </label>
        <label className="mt-3 flex items-center gap-2 text-sm max-lg:min-h-11 max-lg:gap-3">
          <input type="checkbox" checked={settings.useCages} data-testid="nest-cages" onChange={(e) => set("useCages", e.target.checked)} />
          ארוז חלקים זעירים בכלובים (Sinter box), כדי שלא יאבדו בניקוי
        </label>
        {settings.useCages && (
          <div className="mt-2 grid grid-cols-2 gap-3">
            <NumberInput labelHe="חלק נחשב זעיר מתחת ל-" unitHe="מ״מ" value={settings.cageMaxPartMm} min={5} max={60} onChange={(v) => set("cageMaxPartMm", v)} />
            <NumberInput labelHe="גודל כלוב מרבי" unitHe="מ״מ" value={settings.cageInnerMm} min={20} max={200} step={5} onChange={(v) => set("cageInnerMm", v)} />
            <NumberInput labelHe="עובי המוטות" unitHe="מ״מ" value={settings.cageBarMm} min={1} max={1.5} step={0.1} onChange={(v) => set("cageBarMm", v)} testId="nest-cage-bar" />
            <NumberInput labelHe="מרווח בין חלק לכלוב" unitHe="מ״מ" value={settings.cageGapMm} min={2} max={6} step={0.5} onChange={(v) => set("cageGapMm", v)} testId="nest-cage-gap" />
            <div className="col-span-2 flex flex-col gap-1 text-sm" data-testid="nest-cage-opening">
              <label className="flex items-center gap-2 max-lg:min-h-11 max-lg:gap-3">
                <input type="checkbox" checked={settings.cageOpeningManualMm > 0} data-testid="nest-cage-opening-manual-toggle" onChange={(e) => set("cageOpeningManualMm", e.target.checked ? 4 : 0)} />
                קבע את גודל הפתחים ידנית
              </label>
              {settings.cageOpeningManualMm > 0 ? (
                <NumberInput labelHe="גודל הפתחים" unitHe="מ״מ" value={settings.cageOpeningManualMm} min={3} max={20} step={0.5} onChange={(v) => set("cageOpeningManualMm", v)} testId="nest-cage-opening-manual" />
              ) : (
                <span className="text-xs text-slate-400">מחושב: הממד האמצעי של החלק הקטן פחות {settings.cageOpeningClearanceMm} מ״מ, ולפחות {settings.cageMinOpeningMm} מ״מ. חלק קטן מזה לא נכנס לכלוב.</span>
              )}
            </div>
            {props.cageExtra}
          </div>
        )}
        <label className="mt-3 flex items-center gap-2 text-sm max-lg:min-h-11 max-lg:gap-3">
          <input type="checkbox" checked={settings.allowNestingInside} onChange={(e) => set("allowNestingInside", e.target.checked)} />
          מותר למקם חלק בתוך חלל או חור של חלק אחר
        </label>
        <div className="mt-3 flex flex-col gap-2">
          <ZonesSection settings={settings} onSet={set} onToggle={props.onZonesToggle} />
          <HeatSection settings={settings} onSet={set} />
          {props.advancedExtra}
        </div>
        <div className="mt-3">
          <SecondaryButton
            onClick={onResetDefaults}
          >
            החזר ברירות מחדל
          </SecondaryButton>
        </div>
      </details>
    </div>
  );
}
