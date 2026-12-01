"use client";

/**
 * Stiffening rib (F-23): two clicks on one flat face, thickness, height.
 * Desktop only — it needs two picks on the model.
 */

import { useEffect, useState } from "react";
import { RIB_DEFAULTS, type RibParams } from "@/lib/geometry/operations/mechKinds";
import { DesktopOnlyLine, MechButton, MechNumber } from "./fields";
import { subscribeMechPick } from "./pickBus";
import { clearPickMarkers, setPickMarkers } from "./pickMarkers";
import { ProposalCard } from "./ProposalCard";
import type { MechToolProps } from "./toolProps";
import { pickToLocal, useMechFeature } from "./useMechFeature";

const round = (value: number): number => Math.round(value * 1e5) / 1e5;

export function RibTool({ target, document, dispatch, jobs, pickArmed, isDesktop }: MechToolProps) {
  const feature = useMechFeature({ target, document, dispatch, jobs });
  const [form, setForm] = useState<RibParams>(RIB_DEFAULTS);
  /** How many of the two points are set. */
  const [points, setPoints] = useState(0);
  const [marks, setMarks] = useState<[number, number, number][]>([]);
  useEffect(() => {
    setPickMarkers(marks, true);
  }, [marks]);
  useEffect(() => clearPickMarkers, []);
  const [waiting, setWaiting] = useState(false);
  const [noteHe, setNoteHe] = useState<string | null>(null);
  const armed = waiting && pickArmed;

  useEffect(() => {
    if (!armed) return;
    return subscribeMechPick((pick) => {
      if (pick.primaryLayerId !== target.part.primaryLayerId) {
        setNoteHe("הנקודה שנבחרה אינה על השכבה הנבחרת.");
        return;
      }
      setNoteHe(null);
      const { point, normal } = pickToLocal(target.part, pick);
      if (points === 0) {
        setForm((current) => ({
          ...current,
          ax: round(point.x),
          ay: round(point.y),
          az: round(point.z),
          nx: round(normal.x),
          ny: round(normal.y),
          nz: round(normal.z),
        }));
        setPoints(1);
        setMarks([[pick.point.x, pick.point.y, pick.point.z]]);
      } else {
        setForm((current) => ({ ...current, bx: round(point.x), by: round(point.y), bz: round(point.z) }));
        setPoints(2);
        setMarks((current) => [...current.slice(0, 1), [pick.point.x, pick.point.y, pick.point.z]]);
        setWaiting(false);
        dispatch({ type: "ui/setTool", tool: "select" });
      }
      feature.markChanged();
    });
  }, [armed, points, target, dispatch, feature]);

  if (!isDesktop) {
    return <DesktopOnlyLine testId="editor-rib-desktop-only" whatHe="הוספת צלע חיזוק." />;
  }

  const change = (patch: Partial<RibParams>) => {
    setForm((current) => ({ ...current, ...patch }));
    feature.markChanged();
  };
  const coords = (x: number, y: number, z: number) => `(${x.toFixed(1)}, ${y.toFixed(1)}, ${z.toFixed(1)})`;

  return (
    <div className="flex flex-col gap-2" data-testid="editor-rib">
      <div className="flex flex-col gap-1.5 rounded-md border border-slate-200 p-2">
        <div className="flex flex-wrap items-center gap-2">
          <MechButton
            testId="editor-rib-pick"
            pressed={armed}
            onClick={() => {
              if (armed) {
                setWaiting(false);
                dispatch({ type: "ui/setTool", tool: "select" });
              } else {
                setPoints(0);
                setMarks([]);
                setWaiting(true);
                feature.markChanged();
                dispatch({ type: "ui/setTool", tool: "opPick" });
              }
            }}
          >
            {armed ? (points === 0 ? "לחצו על הנקודה הראשונה…" : "לחצו על הנקודה השנייה…") : points === 2 ? "בחר שתי נקודות מחדש" : "בחר שתי נקודות על פאה ישרה"}
          </MechButton>
        </div>
        <p className="text-xs text-slate-500" data-testid="editor-rib-points" dir="ltr">
          {points >= 1 ? coords(form.ax, form.ay, form.az) : ""}
          {points === 2 ? ` → ${coords(form.bx, form.by, form.bz)}` : ""}
        </p>
        {noteHe && <p className="text-xs text-red-700">{noteHe}</p>}
      </div>
      <MechNumber label="עובי" testId="editor-rib-thickness" value={form.thicknessMm} min={0.2} max={20} onChange={(thicknessMm) => change({ thicknessMm })} />
      <MechNumber label="גובה" testId="editor-rib-height" value={form.heightMm} min={1} max={200} onChange={(heightMm) => change({ heightMm })} />
      <p className="text-[11px] leading-snug text-slate-400">
        הצלע שוקעת 1 מ״מ לתוך הגוף ומתאחדת איתו. קצה שנמצא עד 2 מ״מ מדופן נמשך אל תוכה. בלי רדיוס בשורש.
      </p>
      <ProposalCard
        prefix="editor-rib"
        feature={feature}
        blockedHe={points < 2 ? "בחרו שתי נקודות על פאה ישרה" : null}
        onPreview={() => void feature.preview({ ...form })}
        onApply={() => {
          setMarks([]);
          feature.apply("הוספת צלע", () => "הצלע אוחדה לגוף.");
        }}
        onFix={(patch) => change(patch as Partial<RibParams>)}
      />
    </div>
  );
}
