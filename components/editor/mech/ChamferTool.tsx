"use client";

/**
 * Edge chamfer (F-25): either every sharp outside edge (the existing
 * whole-body chamfer), or edges picked one by one. A picked edge must be
 * sharp, convex, straight and between two flat faces; an edge that is not is
 * skipped, with the reason, while the others are chamfered.
 */

import { useEffect, useState } from "react";
import type { MechCandidate } from "@/lib/geometry/jobs/groups/operations";
import { DesktopOnlyLine, MechButton, MechNumber, MechSelect } from "./fields";
import { subscribeMechPick } from "./pickBus";
import { clearPickMarkers, setPickMarkers } from "./pickMarkers";
import { ProposalCard } from "./ProposalCard";
import type { MechToolProps } from "./toolProps";
import { pickFields, useMechFeature } from "./useMechFeature";

type Scope = "all" | "picked";

export function ChamferTool({ target, document, dispatch, jobs, pickArmed, isDesktop }: MechToolProps) {
  const feature = useMechFeature({ target, document, dispatch, jobs });
  const [scope, setScope] = useState<Scope>("all");
  const [distance, setDistance] = useState(1);
  const [picks, setPicks] = useState<Record<string, number>[]>([]);
  /** The same picks as the viewport reported them, for the marks. */
  const [marks, setMarks] = useState<[number, number, number][]>([]);
  useEffect(() => {
    setPickMarkers(marks);
  }, [marks]);
  useEffect(() => clearPickMarkers, []);
  const [waiting, setWaiting] = useState(false);
  const [noteHe, setNoteHe] = useState<string | null>(null);
  const armed = waiting && pickArmed;
  const picking = scope === "picked" && isDesktop;

  // Every click near an edge adds it, until picking is switched off.
  useEffect(() => {
    if (!armed) return;
    return subscribeMechPick((pick) => {
      if (pick.primaryLayerId !== target.part.primaryLayerId) {
        setNoteHe("הנקודה שנבחרה אינה על השכבה הנבחרת.");
        return;
      }
      setNoteHe(null);
      setPicks((current) => (current.length >= 24 ? current : [...current, pickFields(target.part, pick)]));
      setMarks((current) => (current.length >= 24 ? current : [...current, [pick.point.x, pick.point.y, pick.point.z]]));
      feature.markChanged();
    });
  }, [armed, target, feature]);

  const stopPicking = () => {
    setWaiting(false);
    if (pickArmed) dispatch({ type: "ui/setTool", tool: "select" });
  };

  const candidates: MechCandidate[] =
    scope === "all" || !isDesktop
      ? [{ kind: "fillet", sizeMm: distance, style: "chamfer", scope: "convex" }]
      : picks.map((pick) => ({ kind: "edgeChamfer", distanceMm: distance, ...pick }));
  const blockedHe = picking && picks.length === 0 ? "בחרו לפחות קצה אחד" : null;

  return (
    <div className="flex flex-col gap-2" data-testid="editor-chamfer">
      <MechSelect
        label="אילו קצוות"
        testId="editor-chamfer-scope"
        value={isDesktop ? scope : "all"}
        options={[
          { value: "all", label: "כל הקצוות החדים" },
          { value: "picked", label: "קצוות שאבחר", disabled: !isDesktop },
        ]}
        onChange={(next) => {
          setScope(next);
          if (next === "all") stopPicking();
          feature.markChanged();
        }}
      />
      {!isDesktop && <DesktopOnlyLine testId="editor-chamfer-desktop-only" whatHe="בחירת קצוות בודדים." />}
      <MechNumber
        label="מרחק"
        testId="editor-chamfer-distance"
        value={distance}
        min={0.2}
        max={50}
        onChange={(value) => {
          setDistance(value);
          feature.markChanged();
        }}
      />

      {picking && (
        <div className="flex flex-col gap-1.5 rounded-md border border-slate-200 p-2">
          <div className="flex flex-wrap items-center gap-2">
            <MechButton
              testId="editor-chamfer-pick"
              pressed={armed}
              onClick={() => {
                if (armed) {
                  stopPicking();
                } else {
                  setWaiting(true);
                  dispatch({ type: "ui/setTool", tool: "opPick" });
                }
              }}
            >
              {armed ? "סיים בחירה" : "בחר קצוות"}
            </MechButton>
            <span className="text-xs text-slate-600" data-testid="editor-chamfer-count">
              נבחרו {picks.length} קצוות
            </span>
          </div>
          <p className="text-[11px] leading-snug text-slate-400">
            לחצו על פאה ישרה, צמוד לקצה (עד 1.5 מ״מ ממנו). כשר לשיפוע: קצה חיצוני חד (מעל 30°) וישר, בין שתי פאות ישרות.
          </p>
          {noteHe && <p className="text-xs text-red-700">{noteHe}</p>}
          {picks.length > 0 && (
            <ol className="flex flex-col gap-0.5 text-xs" data-testid="editor-chamfer-picks">
              {picks.map((pick, index) => (
                <li key={index} className="flex items-center justify-between gap-2 rounded bg-slate-50 px-1.5 py-0.5">
                  <span>
                    קצה {index + 1} <span dir="ltr" className="text-slate-500">({pick.px.toFixed(1)}, {pick.py.toFixed(1)}, {pick.pz.toFixed(1)})</span>
                  </span>
                  <button
                    type="button"
                    aria-label={`הסר קצה ${index + 1}`}
                    data-testid={`editor-chamfer-remove-${index}`}
                    className="rounded px-1 text-slate-500 hover:bg-slate-200"
                    onClick={() => {
                      setPicks((current) => current.filter((_, i) => i !== index));
                      setMarks((current) => current.filter((_, i) => i !== index));
                      feature.markChanged();
                    }}
                  >
                    ✕
                  </button>
                </li>
              ))}
            </ol>
          )}
        </div>
      )}

      <ProposalCard
        prefix="editor-chamfer"
        feature={feature}
        blockedHe={blockedHe}
        itemNounHe={picking ? "בקצה" : undefined}
        fixTestId="editor-chamfer-clamp"
        onPreview={() => {
          stopPicking();
          void feature.preview(candidates);
        }}
        onApply={() => {
          // The picked edges are consumed: left in the list they would be
          // proposed again, on edges that no longer exist.
          setPicks([]);
          setMarks([]);
          feature.apply("שיפוע קצוות", (result) => {
            if (!picking) return `כל הקצוות החיצוניים החדים שופעו במרחק ${distance} מ״מ.`;
            const total = result.applied.length + result.skipped.length;
            return result.skipped.length === 0
              ? result.applied.length === 1
                ? "קצה אחד שופע."
                : `${result.applied.length} קצוות שופעו.`
              : `${result.applied.length} מתוך ${total} קצוות שופעו. ${result.skipped.length === 1 ? "קצה אחד דולג" : `${result.skipped.length} קצוות דולגו`}.`;
          });
        }}
        onFix={(patch) => {
          if (typeof patch.distanceMm === "number") setDistance(patch.distanceMm);
          feature.markChanged();
        }}
        extraRows={(result) =>
          picking
            ? [{ labelHe: "קצוות משופעים", before: "0", after: `${result.applied.length} / ${result.applied.length + result.skipped.length}` }]
            : []
        }
      />
    </div>
  );
}
