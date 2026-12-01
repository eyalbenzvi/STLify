"use client";

/**
 * Open shell (F-24): wall thickness and the face to leave open, from a list.
 * The proposal is accepted only when the thinnest measured wall is at least
 * the requested thickness and no sealed void is left.
 */

import { useState } from "react";
import type { ShellOpening } from "@/lib/geometry/operations/fillet";
import { MECH_SETTINGS } from "@/lib/geometry/operations/mechCommon";
import { MechNumber, MechSelect } from "./fields";
import { ProposalCard } from "./ProposalCard";
import type { MechToolProps } from "./toolProps";
import { useMechFeature } from "./useMechFeature";

const FACES: { value: Exclude<ShellOpening, "none">; label: string }[] = [
  { value: "top", label: "למעלה" },
  { value: "bottom", label: "למטה" },
  { value: "front", label: "קדימה" },
  { value: "back", label: "אחורה" },
  { value: "right", label: "ימין" },
  { value: "left", label: "שמאל" },
];

export function ShellTool({ target, document, dispatch, jobs }: MechToolProps) {
  const feature = useMechFeature({ target, document, dispatch, jobs });
  const [wall, setWall] = useState(2);
  const [face, setFace] = useState<Exclude<ShellOpening, "none">>("top");

  return (
    <div className="flex flex-col gap-2" data-testid="editor-shell">
      <MechNumber
        label="עובי דופן"
        testId="editor-shell-thickness"
        value={wall}
        min={MECH_SETTINGS.minWallMm}
        max={20}
        onChange={(value) => {
          setWall(value);
          feature.markChanged();
        }}
      />
      <MechSelect
        label="הפאה הפתוחה"
        testId="editor-shell-face"
        value={face}
        options={FACES}
        onChange={(value) => {
          setFace(value);
          feature.markChanged();
        }}
      />
      <p className="text-[11px] leading-snug text-slate-400">
        הפתח נחתך בצד שנבחר של תיבת הגבולות של הגוף: הגוף מתקצר שם בעובי הדופן (ההצעה מראה את המידות לפני ואחרי). כדי לשמור על הגובה, הגדילו את הגוף בעובי הדופן לפני הקליפה. הקליפה מתקבלת רק אם הדופן הדקה ביותר שנמדדת אינה דקה מהעובי המבוקש, ואין חלל סגור.
      </p>
      <ProposalCard
        prefix="editor-shell"
        feature={feature}
        blockedHe={null}
        onPreview={() => void feature.preview({ kind: "shell", wallThicknessMm: wall, opening: face })}
        onApply={() => feature.apply("קליפה פתוחה", (result) => result.notesHe.join(" "))}
        extraRows={(result) => [{ labelHe: "דופן נמדדת", before: "מלא", after: (result.notesHe[0] ?? "").replace("דופן נמדדת: ", "").replace(/\.$/, "") }]}
      />
    </div>
  );
}
