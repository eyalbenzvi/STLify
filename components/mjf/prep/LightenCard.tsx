"use client";

/**
 * Weight reduction: hollow the part or fill it with a lattice, with a rough
 * forecast before the wait and a solver for a target weight.
 */

import { HONEYCOMB_DEFAULTS, type LatticeKind } from "@/lib/mjf/lighten";
import { DEFAULT_DESIGN_RULES } from "@/lib/mjf/profiles";
import { NumberInput, PrimaryButton, SecondaryButton } from "../ModuleShell";
import { g1 } from "./shared";

export type LightenMode = "hollow" | "lattice";

export interface LightenCardProps {
  mode: LightenMode;
  onModeChange: (mode: LightenMode) => void;
  /** Outer wall thickness, mm. */
  shellMm: number;
  onShellMmChange: (value: number) => void;
  /** Lattice cell size, mm. */
  cellMm: number;
  onCellMmChange: (value: number) => void;
  /** Lattice wall thickness, mm. */
  latticeWallMm: number;
  onLatticeWallMmChange: (value: number) => void;
  latticeKind: LatticeKind;
  onLatticeKindChange: (kind: LatticeKind) => void;
  /** Honeycomb: the axis the cells run along. */
  latticeAxis: "x" | "y" | "z";
  onLatticeAxisChange: (axis: "x" | "y" | "z") => void;
  /** Rough weight after the operation, grams; null before the first check. */
  forecast: number | null;
  /** Weight now, grams. */
  weight: number;
  busy: boolean;
  hasMesh: boolean;
  onLighten: () => void;
  targetGrams: number;
  onTargetGramsChange: (value: number) => void;
  /** Find the wall thickness that gives `targetGrams`. */
  onSolveTarget: () => void;
}

export function LightenCard(props: LightenCardProps) {
  const { mode, onModeChange, shellMm, onShellMmChange, cellMm, onCellMmChange, latticeWallMm, onLatticeWallMmChange } = props;
  const { forecast, weight, busy, hasMesh, onLighten, targetGrams, onTargetGramsChange, onSolveTarget } = props;
  const { latticeKind, onLatticeKindChange, latticeAxis, onLatticeAxisChange } = props;
  const honeycomb = latticeKind === "honeycomb";
  const lightenLabel = mode === "lattice" ? "בנה שריג פנימי" : "רוקן את החלק";
  return (
    <section className="rounded-lg border border-slate-200 p-3">
      <h3 className="mb-2 text-sm font-bold text-slate-700">הפחתת משקל</h3>
      <div role="radiogroup" aria-label="שיטה" className="mb-3 flex gap-1">
        {([["hollow", "ריקון (Hollow)"], ["lattice", "שריג פנימי (Lattice)"]] as const).map(([value, labelHe]) => (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={mode === value}
            data-testid={`prep-mode-${value}`}
            onClick={() => onModeChange(value)}
            className={`flex-1 rounded-md px-3 py-1.5 text-sm max-lg:min-h-11 ${mode === value ? "bg-slate-800 text-white" : "bg-slate-100 text-slate-700 hover:bg-slate-200"}`}
          >
            {labelHe}
          </button>
        ))}
      </div>
      <p className="mb-3 text-xs leading-relaxed text-slate-500">
        {mode === "hollow"
          ? "מרוקן את פנים החלק ומשאיר דופן חיצונית. חוסך הכי הרבה חומר, ומחליש את החלק."
          : honeycomb
            ? "תאים משושים לאורך ציר אחד. קשיח מאוד בכיוון התאים, חלש יותר לרוחב."
            : "ממלא את הפנים במבנה גירואיד. חוסך פחות, והחלק נשאר קשיח יותר מחלק מרוקן."}
      </p>
      <div className="grid grid-cols-2 gap-3">
        <NumberInput labelHe="עובי דופן חיצונית" unitHe="מ״מ" value={shellMm} min={0.8} max={20} step={0.5} onChange={onShellMmChange} testId="prep-shell" />
        {mode === "lattice" && (
          <>
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-slate-600">סוג השריג</span>
              <select className="rounded-md border border-slate-300 px-2 py-1.5 text-sm max-lg:min-h-11" value={latticeKind} data-testid="prep-lattice-type" onChange={(e) => onLatticeKindChange(e.target.value as LatticeKind)}>
                <option value="honeycomb">כוורת</option>
                <option value="gyroid">גירואיד</option>
              </select>
            </label>
            <NumberInput labelHe="גודל תא" unitHe="מ״מ" value={cellMm} min={honeycomb ? 6 : 4} max={40} onChange={onCellMmChange} testId="prep-lattice-cell" />
            <NumberInput
              labelHe={honeycomb ? "עובי דופן התא" : "עובי דופן השריג (מינימלי)"}
              unitHe="מ״מ"
              value={latticeWallMm}
              min={honeycomb ? HONEYCOMB_DEFAULTS.minWallMm : 0.5}
              max={5}
              step={0.1}
              onChange={onLatticeWallMmChange}
              testId="prep-lattice-wall"
            />
            {honeycomb && (
              <label className="flex flex-col gap-1 text-sm">
                <span className="text-slate-600">כיוון התאים</span>
                <select className="rounded-md border border-slate-300 px-2 py-1.5 text-sm max-lg:min-h-11" value={latticeAxis} data-testid="prep-lattice-axis" onChange={(e) => onLatticeAxisChange(e.target.value as "x" | "y" | "z")}>
                  <option value="x">X</option>
                  <option value="y">Y</option>
                  <option value="z">Z</option>
                </select>
              </label>
            )}
          </>
        )}
      </div>
      {forecast !== null && (
        <p className="mt-2 text-xs text-slate-500" data-testid="prep-forecast">
          משקל צפוי: כ-{g1(forecast)} ג׳ במקום {g1(weight)} ג׳ (הערכה גסה לפני החישוב).
        </p>
      )}
      {mode === "lattice" && honeycomb && (
        <p className="mt-2 text-xs text-slate-500" data-testid="prep-lattice-holes">
          בין התאים נפתחים חורי מעבר של {HONEYCOMB_DEFAULTS.crossHoleMm} מ״מ כדי שהאבקה תצא. תא שחורי המעבר אינם מגיעים אליו נשאר מלא.
        </p>
      )}
      {mode === "lattice" && !honeycomb && cellMm / 2 - latticeWallMm < DEFAULT_DESIGN_RULES.minPowderPassageMm && (
        <p className="mt-2 text-xs text-amber-700">
          המעבר בין דפנות השריג ({(cellMm / 2 - latticeWallMm).toFixed(1)} מ״מ) צר מ-{DEFAULT_DESIGN_RULES.minPowderPassageMm} מ״מ, והאבקה עלולה להיתקע בו.
        </p>
      )}
      <div className="mt-3">
        <PrimaryButton onClick={onLighten} disabled={busy || !hasMesh} testId="prep-lighten">
          {lightenLabel}
        </PrimaryButton>
      </div>
      <details className="mt-3">
        <summary className="cursor-pointer max-lg:py-2.5 text-sm text-slate-600">יש לי משקל יעד</summary>
        <div className="mt-2 flex items-end gap-2">
          <NumberInput labelHe="משקל רצוי" unitHe="גרם" value={targetGrams} min={0} max={100000} onChange={onTargetGramsChange} testId="prep-target" />
          <SecondaryButton onClick={onSolveTarget} disabled={busy || !(targetGrams > 0)} testId="prep-target-solve">
            מצא עובי דופן
          </SecondaryButton>
        </div>
      </details>
    </section>
  );
}
