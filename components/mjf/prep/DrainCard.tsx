"use client";

/**
 * Drain holes: which sides to drill from, the planned and drilled holes as
 * an editable list, and the button that cuts them into the part.
 */

import type { RefObject } from "react";
import { DRAIN_SIDES, type DrainSide } from "@/lib/mjf/lighten";
import { DEFAULT_PREP } from "@/lib/mjf/profiles";
import { NumberInput, PrimaryButton, SecondaryButton } from "../ModuleShell";
import type { HoleSpec } from "./shared";
import { DesktopOnlyLine, useDesktop } from "./useDesktop";

export interface DrainCardProps {
  /** The card's element, so a note elsewhere can scroll to it. */
  cardRef: RefObject<HTMLElement | null>;
  /** The check found a cavity with powder locked in it. */
  trapped: boolean;
  drainSides: DrainSide[];
  onDrainSidesChange: (update: (sides: DrainSide[]) => DrainSide[]) => void;
  /** Diameter of holes added from now on, mm. */
  drainDiameter: number;
  onDrainDiameterChange: (value: number) => void;
  /** Nothing can be started: a calculation is running, or there is no part. */
  disabled: boolean;
  /** Clicks on the part add holes. */
  picking: boolean;
  onTogglePicking: () => void;
  /** Why the planner did not put a hole where it was asked to. */
  drainNotes: string[];
  holeSpecs: HoleSpec[];
  /** Holes are cut into the part (as opposed to only planned). */
  drilled: boolean;
  /** The list differs from what is cut into the part. */
  drainDirty: boolean;
  /** Plan automatic holes and show them on the part. */
  onPreview: () => void;
  /** Change a hole's diameter, or remove it (null). */
  onEditHole: (id: number, patch: { diameterMm?: number } | null) => void;
  /** Drill, or re-drill after the list changed. */
  onDrill: () => void;
}

export function DrainCard(props: DrainCardProps) {
  const desktop = useDesktop();
  const { cardRef, trapped, drainSides, onDrainSidesChange, drainDiameter, onDrainDiameterChange, disabled, picking, onTogglePicking } = props;
  const { drainNotes, holeSpecs, drilled, drainDirty, onPreview, onEditHole, onDrill } = props;
  const DrainButton = trapped || drilled ? PrimaryButton : SecondaryButton;
  return (
    <section className="rounded-lg border border-slate-200 p-3" data-testid="prep-drain-card" ref={cardRef}>
      <h3 className="mb-2 text-sm font-bold text-slate-700">חורי ניקוז</h3>
      <p className="mb-3 text-xs leading-relaxed text-slate-500">
        {trapped
          ? "יש בחלק חלל שהאבקה כלואה בו. חורי הניקוז משמשים לניקוי האבקה אחרי ההדפסה, בהתזה ובאוויר דחוס: שני חורים בצדדים מנוגדים מאפשרים לנשוף מצד אחד ולהוציא מהשני. בחרו צדדים שאינם פאות נראות; הצדדים מתייחסים לחלק כפי שהוא מוצג כאן."
          : `לא נמצא כרגע חלל שהאבקה כלואה בו. ${desktop ? "אפשר עדיין להוסיף חור ידנית בלחיצה על החלק." : "חור ידני אפשר להוסיף במחשב."}`}
      </p>
      <fieldset className="mb-3">
        <legend className="mb-1 text-sm text-slate-600">מאילו צדדים לקדוח</legend>
        <div className="grid grid-cols-2 gap-x-3 gap-y-1">
          {DRAIN_SIDES.map((side) => (
            <label key={side.id} className="flex items-center gap-2 text-sm max-lg:min-h-10">
              <input
                type="checkbox"
                checked={drainSides.includes(side.id)}
                data-testid={`prep-drain-side-${side.id}`}
                onChange={(e) => {
                  onDrainSidesChange((list) => (e.target.checked ? [...list, side.id] : list.filter((x) => x !== side.id)));
                }}
              />
              {side.labelHe}
            </label>
          ))}
        </div>
      </fieldset>
      <NumberInput
        labelHe="קוטר לחורים חדשים"
        unitHe="מ״מ"
        value={drainDiameter}
        min={DEFAULT_PREP.minDrainHoleDiameterMm}
        max={20}
        step={0.5}
        onChange={onDrainDiameterChange}
      />
      <div className="mt-3 flex flex-wrap gap-2">
        <SecondaryButton onClick={onPreview} disabled={disabled || drainSides.length === 0} testId="prep-drain-preview">
          הצע חורים והצג על החלק
        </SecondaryButton>
        {desktop && (
          <SecondaryButton onClick={onTogglePicking} disabled={disabled} testId="prep-drain-pick">
            {picking ? "סיום הוספה ידנית" : "הוסף חור בלחיצה על החלק"}
          </SecondaryButton>
        )}
      </div>
      {!desktop && (
        <div className="mt-2">
          <DesktopOnlyLine testId="prep-drain-pick-desktop-only" whatHe="הוספת חור בלחיצה על החלק." />
        </div>
      )}
      {picking && (
        <p className="mt-2 rounded bg-blue-50 px-2 py-1.5 text-xs text-blue-800" data-testid="prep-drain-picking">
          לחצו על החלק במקום שבו רוצים חור. החור נקדח בניצב למשטח, בעומק הדופן באותה נקודה.
        </p>
      )}
      {drainNotes.map((note, i) => (
        <p key={i} className="mt-2 rounded bg-amber-50 px-2 py-1.5 text-xs text-amber-900" data-testid="prep-drain-note">
          {note}
        </p>
      ))}
      {holeSpecs.length > 0 && (
        <>
          <p className="mt-3 text-xs text-slate-500" data-testid="prep-drain-status">
            {!drilled
              ? "החורים מתוכננים ועדיין לא נקדחו."
              : drainDirty
                ? "הרשימה שונתה. לחצו ״עדכן״ כדי להחיל את השינוי על החלק."
                : "החורים האלה קדוחים בחלק. אפשר לשנות קוטר או להסיר חור בכל רגע."}
          </p>
          <ul className="mt-1 flex flex-col gap-1 text-sm" data-testid="prep-drain-list">
            {holeSpecs.map((h, i) => (
              <li key={h.id} className="flex items-center gap-2 rounded bg-slate-50 px-2 py-1.5">
                <span className="flex-1">
                  {h.kind === "auto"
                    ? `חור אוטומטי ${DRAIN_SIDES.find((d) => d.id === h.hole.side)?.labelHe ?? ""}`
                    : `חור ידני ${holeSpecs.slice(0, i + 1).filter((x) => x.kind === "manual").length}`}
                </span>
                <label className="flex items-center gap-1 text-xs text-slate-500">
                  <span>קוטר</span>
                  <select
                    aria-label={`קוטר חור ${i + 1}`}
                    className="rounded border border-slate-300 bg-white px-1 py-0.5 text-xs"
                    value={h.diameterMm}
                    data-testid="prep-drain-hole-diameter"
                    onChange={(e) => onEditHole(h.id, { diameterMm: Number(e.target.value) })}
                  >
                    {[...new Set([2, 3, 4, 5, 6, 8, 10, h.diameterMm])].sort((a, b) => a - b).map((d) => (
                      <option key={d} value={d}>{d} מ״מ</option>
                    ))}
                  </select>
                </label>
                <button type="button" className="text-xs text-red-600 underline" data-testid="prep-drain-hole-remove" onClick={() => onEditHole(h.id, null)}>
                  הסר
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      {drilled && holeSpecs.length === 0 && (
        <p className="mt-3 text-xs text-amber-700" data-testid="prep-drain-status">
          כל החורים הוסרו מהרשימה. לחצו ״עדכן״ כדי להחזיר את החלק למצבו לפני הקידוח.
        </p>
      )}
      <div className="mt-3">
        <DrainButton
          onClick={onDrill}
          disabled={disabled || (drilled ? !drainDirty : drainSides.length === 0 && holeSpecs.length === 0)}
          testId="prep-drain"
        >
          {!drilled ? "קדח חורי ניקוז" : drainDirty ? "עדכן את החורים בחלק" : "החורים מעודכנים"}
        </DrainButton>
      </div>
    </section>
  );
}
