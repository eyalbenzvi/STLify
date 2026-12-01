"use client";

/**
 * Sweep and loft (F-26): pick the sketches from lists, apply. The new layer
 * holds a snapshot of the outlines; the source sketches are hidden.
 */

import { useState, type Dispatch } from "react";
import { Notice } from "@/components/mjf/ModuleShell";
import type { DesignDocument, DesignLayer, SketchLayer } from "@/types/design";
import { newId } from "@/types/design";
import type { UseGeometryJobs } from "@/hooks/useGeometryJobs";
import { layerWorldMatrix } from "@/lib/geometry/buildDocument";
import type { SketchSolidResult } from "@/lib/geometry/jobs/groups/operations";
import type { EditorAction } from "../store";
import { cm3, MechButton, MechSelect, RefusalNotice, type RefusalView } from "./fields";

export interface SketchToolProps {
  document: DesignDocument;
  dispatch: Dispatch<EditorAction>;
  jobs: UseGeometryJobs;
}

type Outcome = { kind: "idle" } | { kind: "working" } | { kind: "refused"; refusal: RefusalView } | { kind: "done"; messageHe: string };

function useSketchSolid(props: SketchToolProps, labelHe: string, nameHe: string) {
  const { document, dispatch, jobs } = props;
  const [outcome, setOutcome] = useState<Outcome>({ kind: "idle" });
  const sketches = document.layers.filter((layer): layer is SketchLayer => layer.type === "sketch");

  const run = async (
    request: () => Promise<SketchSolidResult | null>,
    /** The layer whose placement the new body takes, and the sources to hide. */
    anchor: SketchLayer,
    sources: SketchLayer[],
    doneHe: (result: Extract<SketchSolidResult, { ok: true }>) => string
  ) => {
    setOutcome({ kind: "working" });
    try {
      const result = await request();
      if (!result) {
        setOutcome({ kind: "idle" });
        return;
      }
      if (!result.ok) {
        setOutcome({ kind: "refused", refusal: result });
        return;
      }
      const layer = {
        id: newId("layer"),
        parentId: anchor.parentId ?? null,
        name: nameHe,
        visible: true,
        locked: false,
        materialSlotId: anchor.materialSlotId,
        transform: { ...anchor.transform },
        previewOpacity: 1,
        combine: "standalone",
        ...result.data,
      } as unknown as DesignLayer;
      const hidden = new Set(sources.map((source) => source.id));
      dispatch({
        type: "document/apply",
        document: {
          ...document,
          layers: [...document.layers.map((entry) => (hidden.has(entry.id) ? { ...entry, visible: false } : entry)), layer],
        },
        labelHe,
      });
      dispatch({ type: "ui/select", selection: [layer.id] });
      setOutcome({ kind: "done", messageHe: doneHe(result) });
    } catch (err) {
      setOutcome({ kind: "refused", refusal: { whatHe: "הגוף לא נוצר.", whyHe: err instanceof Error ? err.message : String(err), fixes: [] } });
    }
  };
  return { outcome, setOutcome, sketches, run, jobs };
}

function OutcomeView({ prefix, outcome }: { prefix: string; outcome: Outcome }) {
  if (outcome.kind === "refused") return <RefusalNotice testId={`${prefix}-refused`} refusal={outcome.refusal} />;
  if (outcome.kind === "done") {
    return (
      <Notice tone="ok" testId={`${prefix}-done`}>
        {outcome.messageHe}
      </Notice>
    );
  }
  return null;
}

function NeedSketches({ prefix, document }: { prefix: string; document: DesignDocument }) {
  const dimensioned = document.layers.filter((layer) => (layer as { type: string }).type === "csketch").length;
  return (
    <div className="flex flex-col gap-1 text-xs text-slate-500" data-testid={`${prefix}-need-sketches`}>
      <p>דרושות שתי סקיצות חופשיות בעיצוב. הוסיפו אותן במקטע ״יצירה״ ← ״סקיצה״.</p>
      <p data-testid={`${prefix}-not-dimensioned`} className={dimensioned > 0 ? "text-amber-800" : undefined}>
        הכלי הזה עדיין אינו קורא ״סקיצה במידות״{dimensioned > 0 ? ` (יש בעיצוב ${dimensioned})` : ""}: ממנה יוצרים גוף ב״הוצאה מסקיצה״ או ב״סיבוב סקיצה״.
      </p>
    </div>
  );
}

export function SweepTool(props: SketchToolProps) {
  const { outcome, setOutcome, sketches, run, jobs } = useSketchSolid(props, "גוף לאורך מסלול", "גוף לאורך מסלול");
  const [profileId, setProfileId] = useState("");
  const [pathId, setPathId] = useState("");
  const profile = sketches.find((layer) => layer.id === profileId) ?? sketches[0];
  const path = sketches.find((layer) => layer.id === pathId) ?? sketches[1];
  if (sketches.length < 2 || !profile || !path) return <NeedSketches prefix="editor-sweep" document={props.document} />;
  const options = sketches.map((layer, index) => ({ value: layer.id, label: `${index + 1}. ${layer.name}` }));
  return (
    <div className="flex flex-col gap-2" data-testid="editor-sweep">
      <MechSelect label="פרופיל" testId="editor-sweep-profile" value={profile.id} options={options} onChange={(id) => { setProfileId(id); setOutcome({ kind: "idle" }); }} />
      <MechSelect label="מסלול" testId="editor-sweep-path" value={path.id} options={options} onChange={(id) => { setPathId(id); setOutcome({ kind: "idle" }); }} />
      <p className="text-[11px] leading-snug text-slate-400">
        רק סקיצות חופשיות (״סקיצה״ במקטע ״יצירה״), לא ״סקיצה במידות״. המסלול: סקיצה עם צורה אחת (קו שבור, מלבן, מעגל או מצולע), במישור שלה. ראשית הסקיצה של הפרופיל רוכבת על המסלול: ציר X של הפרופיל במישור המסלול, וציר Y ניצב לו. הגוף נשמר כצילום של הסקיצות ואינו מתעדכן כשהן משתנות: אחרי שינוי בסקיצה מוחקים את הגוף ויוצרים אותו מחדש.
      </p>
      <OutcomeView prefix="editor-sweep" outcome={outcome} />
      <div>
        <MechButton
          testId="editor-sweep-apply"
          primary
          disabled={profile.id === path.id || outcome.kind === "working"}
          title={profile.id === path.id ? "בחרו שתי סקיצות שונות" : undefined}
          onClick={() =>
            void run(
              () => jobs.run("sketchSolid", { kind: "sweep", profile: profile.entities, path: path.entities }, "בונה גוף לאורך מסלול"),
              path,
              [profile, path],
              (result) => `הגוף נוצר: אורך מסלול ${result.lengthMm.toFixed(1)} מ״מ, נפח ${cm3(result.volumeMm3)}. הסקיצות הוסתרו. הגוף הוא צילום שלהן: שינוי בסקיצה לא יעדכן אותו.`
            )
          }
        >
          {outcome.kind === "working" ? "בונה…" : "החל"}
        </MechButton>
      </div>
    </div>
  );
}

export function LoftTool(props: SketchToolProps) {
  const { outcome, setOutcome, sketches, run, jobs } = useSketchSolid(props, "מעבר בין פרופילים", "מעבר בין פרופילים");
  const [aId, setAId] = useState("");
  const [bId, setBId] = useState("");
  const a = sketches.find((layer) => layer.id === aId) ?? sketches[0];
  const b = sketches.find((layer) => layer.id === bId) ?? sketches[1];
  if (sketches.length < 2 || !a || !b) return <NeedSketches prefix="editor-loft" document={props.document} />;
  const options = sketches.map((layer, index) => ({ value: layer.id, label: `${index + 1}. ${layer.name}` }));
  return (
    <div className="flex flex-col gap-2" data-testid="editor-loft">
      <MechSelect label="פרופיל ראשון" testId="editor-loft-a" value={a.id} options={options} onChange={(id) => { setAId(id); setOutcome({ kind: "idle" }); }} />
      <MechSelect label="פרופיל שני" testId="editor-loft-b" value={b.id} options={options} onChange={(id) => { setBId(id); setOutcome({ kind: "idle" }); }} />
      <p className="text-[11px] leading-snug text-slate-400">
        שתי סקיצות סגורות על מישורים מקבילים (למשל אותה סקיצה בגובה Z אחר). הגוף נשמר כצילום של הסקיצות ואינו מתעדכן כשהן משתנות: אחרי שינוי בסקיצה מוחקים את הגוף ויוצרים אותו מחדש.
      </p>
      <OutcomeView prefix="editor-loft" outcome={outcome} />
      <div>
        <MechButton
          testId="editor-loft-apply"
          primary
          disabled={a.id === b.id || outcome.kind === "working"}
          title={a.id === b.id ? "בחרו שתי סקיצות שונות" : undefined}
          onClick={() => {
            // Sketch B's coordinates expressed in sketch A's frame.
            const relative = layerWorldMatrix(props.document, a).invert().multiply(layerWorldMatrix(props.document, b));
            void run(
              () => jobs.run("sketchSolid", { kind: "loft", a: a.entities, b: b.entities, relative: relative.toArray() as number[] }, "בונה מעבר בין פרופילים"),
              a,
              [a, b],
              (result) => `הגוף נוצר: גובה ${result.lengthMm.toFixed(1)} מ״מ, נפח ${cm3(result.volumeMm3)}. הסקיצות הוסתרו. הגוף הוא צילום שלהן: שינוי בסקיצה לא יעדכן אותו.`
            );
          }}
        >
          {outcome.kind === "working" ? "בונה…" : "החל"}
        </MechButton>
      </div>
    </div>
  );
}
