"use client";

/**
 * The "result" step of the nesting module.
 *
 * `ResultPanel` is the frame: the summary, what was left out, the warnings,
 * the plan totals and the build tabs. `BuildDetails` is everything about the
 * ONE build on screen (density, quantities, area chart, height clip,
 * contents) and is passed in as children, so each keeps a short prop list.
 */

import { useState, type ReactNode } from "react";
import type { BuildQuantities } from "@/lib/mjf/cost";
import { HE } from "@/lib/mjf/hebrew";
import type { MjfNestSettings } from "@/lib/nesting/settings";
import type { BuildResult, NestResult } from "@/lib/nesting/types";
import { MobileActionBar, Notice, PrimaryButton, SecondaryButton } from "../ModuleShell";
import { AreaChart } from "./AreaChart";
import { DesktopOnlyLine } from "./DesktopOnlyLine";
import { heatWarnings } from "./HeatSection";
import { chamberLitres, machine } from "./shared";

/** Totals over every planned build. */
export interface PlanTotals {
  print: number;
  cool: number;
  fresh: number;
  fused: number;
  /** null while a price is missing. */
  cost: number | null;
}

export interface ResultPanelProps {
  result: NestResult;
  /** The build on screen, or null when nothing was placed. */
  build: BuildResult | null;
  activeBuild: number;
  onSelectBuild: (index: number) => void;
  nameOf: (partId: string) => string;
  /** Mandatory or urgent parts that did not all make the first build. */
  lateUrgent: string[];
  /** The step's messages, already rendered. */
  notes: ReactNode;
  /** The remedies for parts locked into a neighbour. */
  interlock: { editing: boolean; removalCount: number; onFix: (mode: "rearrange" | "remove") => void };
  plan: PlanTotals | null;
  formatMoney: (value: number) => string;
  onToExport: () => void;
  onToSettings: () => void;
  /** The debug-file actions, already rendered. */
  debugPanel: ReactNode;
  /** `BuildDetails` of the build on screen. */
  children?: ReactNode;
  /** One remedy for a part that was left out (release a lock, turn it…), already rendered. */
  unplacedAction?: (unplaced: NestResult["unplaced"][number]) => ReactNode;
  /** Shown under the build tabs: the way into manual editing (desktop). */
  editControls?: ReactNode;
}

export function ResultPanel(props: ResultPanelProps) {
  const { result, build, activeBuild, onSelectBuild, nameOf, lateUrgent, notes, interlock, plan, formatMoney, onToExport, onToSettings, debugPanel } = props;
  const anyViolation = result.builds.some((b) => b.spacingViolations.length > 0);
  const diagonalCount = result.builds.reduce((n, b) => n + b.placements.filter((p) => p.diagonal).length, 0);
  const tiltedCount = result.builds.reduce((n, b) => n + b.placements.filter((p) => p.tilted).length, 0);
  const waiting = result.unplaced.length > 0 && result.unplaced.every((u) => u.reason === "nextBuild" || u.reason === "filler");
  return (
    <div className="flex flex-col gap-3">
      {result.builds.length === 0 ? (
        <Notice tone="error" testId="nest-empty">אף חלק לא שובץ. הסיבות מפורטות מיד למטה; בדקו גם את השוליים והצפיפות בהגדרות.</Notice>
      ) : (
        <Notice tone={result.placed === result.requested ? "ok" : "warn"} testId="nest-summary">
          שובצו {result.placed} מתוך {result.requested} עותקים ב{result.builds.length === 1 ? "עוגה אחת" : `-${result.builds.length} עוגות`} ({(result.elapsedMs / 1000).toFixed(0)} שניות).
        </Notice>
      )}
      {result.unplaced.length > 0 && (
        <div>
          <h3 className="mb-1 text-sm font-bold text-slate-700">{waiting ? "נשארים בתור לעוגה הבאה" : "לא שובצו"}</h3>
          <ul className="flex flex-col gap-1 text-sm" data-testid="nest-unplaced">
            {result.unplaced.map((u) => (
              <li key={u.partId} className={`rounded border px-2 py-1 ${waiting ? "border-slate-200 bg-slate-50" : "border-amber-200 bg-amber-50"}`}>
                {nameOf(u.partId)} ×{u.count}: {u.reasonHe}
                {props.unplacedAction?.(u)}
              </li>
            ))}
          </ul>
        </div>
      )}
      {lateUrgent.length > 0 && (
        <Notice tone="error" testId="nest-late-urgent">
          חלקים שסומנו חובה או דחוף לא נכנסו במלואם לעוגה הראשונה: {lateUrgent.join("; ")}.
        </Notice>
      )}
      {notes}
      {tiltedCount > 0 && (
        <Notice tone="info" testId="nest-tilt-summary">
          {tiltedCount === 1 ? "חלק שטוח אחד הוטה" : `${tiltedCount} חלקים שטוחים הוטו`} מעט ממישור XY, כדי שהפאות הגדולות לא יודפסו בדיוק במישור השכבות. הצלע הארוכה נשארת במישור XY, שבו המכונה מדויקת יותר. לשינוי: ״כיוון אוטומטי״ בהגדרות המתקדמות, או ״שוכב״ בשורת החלק.
        </Notice>
      )}
      {diagonalCount > 0 && (
        <Notice tone="info" testId="nest-diagonal-summary">
          {diagonalCount === 1 ? "חלק אחד שובץ" : `${diagonalCount} חלקים שובצו`} באלכסון. סיבוב באלכסון משאיר מדרגות על פאות ישרות.
        </Notice>
      )}
      {build && build.interlocked.length > 0 && (
        <Notice tone="error" testId="nest-interlocked">
          {HE.parts(build.interlocked.length)} בעוגה הזו לכודים בתוך חלק אחר או שלובים בו, ולא ניתן יהיה להפריד אותם אחרי ההדפסה. אפשר לפתור את זה כאן:
          <span className="mt-2 flex flex-col gap-2">
            <SecondaryButton onClick={() => interlock.onFix("rearrange")} disabled={interlock.editing} testId="nest-interlock-rearrange">
              נסה לסדר מחדש את החלקים הלכודים
            </SecondaryButton>
            <SecondaryButton onClick={() => interlock.onFix("remove")} disabled={interlock.editing} testId="nest-interlock-remove">
              הוצא מהעוגה את המינימום הנדרש ({HE.parts(interlock.removalCount)})
            </SecondaryButton>
            <span className="text-xs">
              הסידור מחדש מזיז רק את החלקים הלכודים ומשאיר את כל השאר במקום. ההוצאה בוחרת את החלקים שהכי פחות יחסרו (לא חובה, עדיפות נמוכה, קטנים) ומחזירה אותם לתור. דרך שלישית: לבטל את ״מותר למקם חלק בתוך חלל״ בהגדרות המתקדמות ולקנן מחדש.
            </span>
          </span>
        </Notice>
      )}
      {anyViolation && <Notice tone="error">נמצאו חלקים קרובים מהמרחק המינימלי. אל תייצאו את העוגה לפני בדיקה.</Notice>}
      {plan && result.builds.length > 1 && (
        <div className="rounded-lg border border-slate-200 p-3 text-sm" data-testid="nest-plan">
          <h3 className="mb-1 font-bold text-slate-700">סיכום התוכנית · {HE.builds(result.builds.length)}</h3>
          <dl className="grid grid-cols-2 gap-x-4 gap-y-0.5">
            <dt className="text-slate-500">הדפסה (הערכה)</dt><dd>{plan.print.toFixed(1)} שעות</dd>
            <dt className="text-slate-500">קירור (הערכה)</dt><dd>{plan.cool.toFixed(1)} שעות</dd>
            <dt className="text-slate-500">משקל החלקים</dt><dd>{(plan.fused / 1000).toFixed(2)} ק״ג</dd>
            <dt className="text-slate-500">אבקה טרייה נצרכת</dt><dd>{(plan.fresh / 1000).toFixed(2)} ק״ג</dd>
            <dt className="text-slate-500">עלות</dt><dd>{plan.cost === null ? "הזינו מחירים בשלב הייצוא" : formatMoney(plan.cost)}</dd>
          </dl>
        </div>
      )}
      {result.builds.length > 1 && (
        <div role="tablist" aria-label="עוגות" className="flex flex-wrap gap-1 max-lg:-order-2 max-lg:flex-nowrap max-lg:overflow-x-auto">
          {result.builds.map((b, i) => (
            <button
              key={i}
              role="tab"
              type="button"
              aria-selected={i === activeBuild}
              data-testid={`nest-build-tab-${i}`}
              onClick={() => onSelectBuild(i)}
              className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm max-lg:min-h-11 max-lg:flex-none ${i === activeBuild ? "bg-slate-800 text-white" : "bg-slate-100 text-slate-700 hover:bg-slate-200"}`}
            >
              {(b.spacingViolations.length > 0 || b.interlocked.length > 0) && <span className="h-2 w-2 rounded-full bg-red-500" title="יש בעיה בעוגה הזו" />}
              עוגה {i + 1} · {b.placements.length}
            </button>
          ))}
        </div>
      )}
      {props.editControls}
      {props.children}
      <MobileActionBar>
        <PrimaryButton onClick={onToExport} disabled={result.builds.length === 0} testId="nest-to-export">
          המשך לייצוא
        </PrimaryButton>
      </MobileActionBar>
      <SecondaryButton onClick={onToSettings}>שנה הגדרות וקנן מחדש</SecondaryButton>
      {debugPanel}
    </div>
  );
}

export interface BuildDetailsProps {
  build: BuildResult;
  quantities: BuildQuantities;
  settings: MjfNestSettings;
  /** Height the 3D view is cut at, mm; null shows everything. */
  clip: number | null;
  onClipChange: (clip: number | null) => void;
  /** The one part shown in the 3D view, or null for all of them. */
  isolate: string | null;
  onIsolateChange: (partId: string | null) => void;
  /** What is in the build, one line per unique part. */
  contents: { partId: string; count: number }[];
  colorOf: (partId: string) => string;
  nameOf: (partId: string) => string;
  /** Lock / remove from the list, without entering the editor (F-09). */
  partActions?: PartActions;
  /** Extra tags per content row (kit, cage, diagonal…), already rendered. */
  tagsOf?: (partId: string) => ReactNode;
}

export interface PartActions {
  busy: boolean;
  /** How many copies of the part in this build are locked. */
  lockedOf: (partId: string) => number;
  onLock: (partId: string, locked: boolean) => void;
  onRemove: (partId: string) => void;
  /** Place every unlocked part again around the locked ones. */
  onRenest: () => void;
  lockedTotal: number;
  /** Narrow screen: moving and turning are not offered. */
  desktop: boolean;
}

export function BuildDetails(props: BuildDetailsProps) {
  const { build, quantities, settings, clip, onClipChange, isolate, onIsolateChange, contents, colorOf, nameOf, partActions, tagsOf } = props;
  const [sheetFor, setSheetFor] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const sheetPart = sheetFor !== null ? contents.find((c) => c.partId === sheetFor) : undefined;
  const closeSheet = (): void => {
    setSheetFor(null);
    setConfirmRemove(false);
  };
  return (
    <>
        <div className="rounded-lg border border-slate-200 bg-slate-50 p-3" data-testid="nest-density-card">
          <p className="flex items-baseline justify-between">
            <span className="text-sm text-slate-600">צפיפות העוגה</span>
            <span className={`text-2xl font-bold ${build.densityPct > settings.warnDensityPct ? "text-amber-700" : "text-slate-800"}`}>
              {build.densityPct.toFixed(1)}%
            </span>
          </p>
          <p className="mt-1 text-xs leading-relaxed text-slate-500">
            נפח החלקים ({(build.fusedVolumeMm3 / 1e6).toFixed(2)} ליטר) חלקי נפח התא המלא ({chamberLitres.toFixed(1)} ליטר).
          </p>
          {build.densityPct > settings.warnDensityPct && (
            <p className="mt-1 text-xs text-amber-800">מעל {settings.warnDensityPct}% איכות החלקים עלולה להיפגע. ודאו שזה מתאים לחומר ולמכונה.</p>
          )}
        </div>
        {build.closedBy && (
          <Notice tone="info" testId="nest-closed-by">
            {build.closedBy === "density"
              ? `העוגה הזו נסגרה בגלל תקרת הצפיפות שהוגדרה (${settings.maxDensityPct}%), ולא בגלל מקום. כדי למלא יותר, העלו את ״צפיפות מרבית״ בהגדרות.`
              : "העוגה הזו נסגרה כי לא נמצא בה מקום לחלקים שנותרו."}
          </Notice>
        )}
        <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
          <dt className="text-slate-500">גובה מנוצל</dt><dd>{build.heightMm.toFixed(0)} מ״מ · פנוי {Math.max(0, machine.buildVolumeMm.z - build.heightMm).toFixed(0)} מ״מ</dd>
          <dt className="text-slate-500">זמן הדפסה (הערכה)</dt><dd>{quantities.printHours.toFixed(1)} שעות</dd>
          <dt className="text-slate-500">קירור טבעי מינימלי (הערכה)</dt><dd>{quantities.coolingHours.toFixed(1)} שעות</dd>
          <dt className="text-slate-500">משקל החלקים</dt><dd>{(quantities.fusedGrams / 1000).toFixed(2)} ק״ג</dd>
          <dt className="text-slate-500">אבקה להעמסה (סה״כ)</dt><dd data-testid="nest-loaded-powder">{(quantities.loadedPowderGrams / 1000).toFixed(1)} ק״ג</dd>
          <dt className="text-slate-500">אבקה טרייה נצרכת</dt><dd>{(quantities.freshPowderGrams / 1000).toFixed(2)} ק״ג</dd>
        </dl>
        <AreaChart area={build.layerAreaMm2} stepMm={build.layerStepMm} chamberArea={machine.buildVolumeMm.x * machine.buildVolumeMm.y} cursorMm={clip} limitPct={settings.heatAreaWarnPct} />
        <HeatList build={build} settings={settings} onShow={(z) => onClipChange(Math.min(Math.ceil(build.heightMm), Math.ceil(z + build.layerStepMm)))} />
        {/* On a phone, directly under the 3D view it cuts. */}
        <label className="flex flex-col gap-1 text-sm max-lg:-order-1">
          <span className="flex items-center justify-between text-slate-600 max-lg:min-h-6">
            <span>הצג עד גובה: {clip === null ? "הכול" : `${clip.toFixed(0)} מ״מ`}</span>
            {clip !== null && (
              <button type="button" className="text-xs text-blue-700 underline" onClick={() => onClipChange(null)}>
                הצג הכול
              </button>
            )}
          </span>
          {/* Left-to-right like the chart above it, and no longer than the build. */}
          <input
            type="range"
            dir="ltr"
            min={0}
            max={Math.ceil(build.heightMm)}
            step={2}
            value={clip ?? Math.ceil(build.heightMm)}
            className="max-lg:h-11"
            data-testid="nest-clip"
            onChange={(e) => {
              const v = Number(e.target.value);
              onClipChange(v >= Math.ceil(build.heightMm) ? null : v);
            }}
          />
        </label>
        <details className="rounded-md border border-slate-200 p-3" open>
          <summary className="cursor-pointer text-sm font-bold text-slate-700 max-lg:py-2.5">מה בעוגה הזו ({contents.length === 1 ? "חלק אחד" : `${contents.length} חלקים שונים`})</summary>
          <ul className="mt-2 flex flex-col gap-1 text-sm" data-testid="nest-contents">
            {contents.map((c) => (
              <li key={c.partId} className="flex items-center gap-1">
                <button
                  type="button"
                  aria-pressed={isolate === c.partId}
                  title="הצג רק את החלק הזה בעוגה"
                  onClick={() => onIsolateChange(isolate === c.partId ? null : c.partId)}
                  className={`flex min-w-0 flex-1 items-center gap-2 rounded px-2 py-1 text-start hover:bg-slate-100 max-lg:min-h-11 ${isolate === c.partId ? "bg-blue-50 ring-1 ring-blue-300" : ""}`}
                >
                  <span className="h-3 w-3 flex-none rounded-sm" style={{ background: colorOf(c.partId) }} />
                  <span className="min-w-0 flex-1 truncate" dir="auto">{nameOf(c.partId)}</span>
                  {tagsOf?.(c.partId)}
                  {partActions && partActions.lockedOf(c.partId) > 0 && (
                    <span className="flex-none text-xs text-slate-600" data-testid={`nest-contents-locked-${c.partId}`}>
                      🔒 נעול{partActions.lockedOf(c.partId) < c.count ? ` (${partActions.lockedOf(c.partId)})` : ""}
                    </span>
                  )}
                  <span className="flex-none text-slate-500">×{c.count}</span>
                </button>
                {partActions && (
                  <button
                    type="button"
                    aria-label={`פעולות על ${nameOf(c.partId)}`}
                    title="נעילה והסרה"
                    data-testid={`nest-contents-actions-${c.partId}`}
                    onClick={() => (sheetFor === c.partId ? closeSheet() : (setSheetFor(c.partId), setConfirmRemove(false)))}
                    className="flex-none rounded px-2 py-1 text-slate-500 hover:bg-slate-100 max-lg:min-h-11 max-lg:min-w-11"
                  >
                    ⋯
                  </button>
                )}
              </li>
            ))}
          </ul>
          {isolate && (
            <button type="button" className="mt-1 text-xs text-blue-700 underline" onClick={() => onIsolateChange(null)}>
              הצג את כל החלקים
            </button>
          )}
          {partActions && (
            <div className="mt-2 flex flex-col gap-2">
              <SecondaryButton onClick={partActions.onRenest} disabled={partActions.busy || partActions.lockedTotal === 0 || partActions.lockedTotal === build.placements.length} testId="nest-renest-unlocked">
                קנן מחדש את הלא-נעולים
              </SecondaryButton>
              {partActions.lockedTotal === 0 && <p className="text-xs text-slate-400">נעלו חלקים (⋯) כדי לקנן מחדש רק את השאר סביבם.</p>}
              {!partActions.desktop && <DesktopOnlyLine whatHe="הזזה וסיבוב של חלקים בעוגה." testId="nest-edit-desktop-only" />}
            </div>
          )}
        </details>
        {partActions && sheetPart && (
          <div
            className="z-40 max-lg:fixed max-lg:inset-0 max-lg:flex max-lg:items-end max-lg:bg-slate-900/40"
            role="dialog"
            aria-label={`פעולות על ${nameOf(sheetPart.partId)}`}
            data-testid="nest-part-sheet"
            onClick={closeSheet}
          >
            <div className="flex w-full flex-col gap-2 rounded-md border border-slate-200 bg-white p-3 max-lg:rounded-b-none max-lg:rounded-t-2xl max-lg:border-0 max-lg:p-4 max-lg:shadow-xl" onClick={(e) => e.stopPropagation()}>
              <p className="truncate text-sm font-bold text-slate-800" dir="auto">
                {nameOf(sheetPart.partId)} ×{sheetPart.count}
              </p>
              <label className="flex items-center gap-2 text-sm max-lg:min-h-11 max-lg:gap-3">
                <input
                  type="checkbox"
                  className="max-lg:h-5 max-lg:w-5"
                  checked={partActions.lockedOf(sheetPart.partId) === sheetPart.count}
                  disabled={partActions.busy}
                  data-testid="nest-part-sheet-lock"
                  onChange={(e) => partActions.onLock(sheetPart.partId, e.target.checked)}
                />
                נעל במקום{sheetPart.count > 1 ? ` (${sheetPart.count} עותקים)` : ""}
              </label>
              {confirmRemove ? (
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <span>להסיר {sheetPart.count > 1 ? `${sheetPart.count} עותקים` : "את החלק"} מהעוגה? הם יחזרו לתור.</span>
                  <button
                    type="button"
                    className="rounded-md bg-red-600 px-3 py-1.5 text-sm font-bold text-white hover:bg-red-700 max-lg:min-h-11"
                    data-testid="nest-part-sheet-remove-confirm"
                    onClick={() => {
                      partActions.onRemove(sheetPart.partId);
                      closeSheet();
                    }}
                  >
                    כן, הסר
                  </button>
                  <SecondaryButton onClick={() => setConfirmRemove(false)}>ביטול</SecondaryButton>
                </div>
              ) : (
                <SecondaryButton onClick={() => setConfirmRemove(true)} disabled={partActions.busy} testId="nest-part-sheet-remove">
                  הסר מהעוגה
                </SecondaryButton>
              )}
              <SecondaryButton
                onClick={() => {
                  onIsolateChange(sheetPart.partId);
                  closeSheet();
                }}
                testId="nest-part-sheet-isolate"
              >
                הצג רק אותו
              </SecondaryButton>
              <SecondaryButton onClick={closeSheet} testId="nest-part-sheet-close">
                סגור
              </SecondaryButton>
            </div>
          </div>
        )}
    </>
  );
}

/** The fused-area warnings of a build: text first, the chart is the picture. */
function HeatList({ build, settings, onShow }: { build: BuildResult; settings: MjfNestSettings; onShow: (zMm: number) => void }) {
  const heat = build.heat;
  if (!heat) return null;
  const warnings = heatWarnings(heat, settings);
  if (warnings.length === 0) {
    return (
      <p className="text-xs text-slate-500" data-testid="nest-heat-ok">
        אין שכבה מעל {settings.heatAreaWarnPct}%. השכבה העמוסה ביותר: {heat.peakPct.toFixed(0)}% בגובה {heat.peakZMm.toFixed(0)} מ״מ.
      </p>
    );
  }
  return (
    <Notice tone="warn" testId="nest-heat-warnings">
      <span className="font-bold">עומס חום (הערכה, לא נתון של HP). האזהרה אינה חוסמת ייצוא.</span>
      <ul className="mt-1 flex flex-col gap-1">
        {warnings.slice(0, 3).map((w, i) => (
          <li key={w.kind} className="flex items-start justify-between gap-2">
            <span>{w.text}</span>
            <button type="button" className="flex-none font-bold underline max-lg:min-h-11" data-testid={`nest-heat-show-${i}`} onClick={() => onShow(w.zMm)}>
              הצג
            </button>
          </li>
        ))}
      </ul>
    </Notice>
  );
}
