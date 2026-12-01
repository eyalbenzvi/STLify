"use client";

/**
 * The "תכן מכני" (mechanical design) tool group of the editor's tools
 * section: hole wizard, rib, open shell, edge chamfer, sweep and loft.
 *
 * Every tool opens as a form in place, shows a proposal before it changes
 * anything, and is undone with Ctrl+Z. The tools that act on a body are
 * modifiers of the selected layer, so they stay editable and are re-applied
 * on every rebuild; one that can no longer be applied (the face it was put on
 * is gone) is listed here as failed, with the reason.
 */

import { useState, type ComponentType } from "react";
import type { DesignLayer, ModelIssue } from "@/types/design";
import { isShapeLayer } from "@/types/design";
import type { BuiltPart } from "@/hooks/useDocumentBuilder";
import type { UseGeometryJobs } from "@/hooks/useGeometryJobs";
import type { Modifier } from "@/lib/geometry/modifiers";
import { useEditor } from "../store";
import { useIsDesktop } from "./fields";
import { ChamferTool } from "./ChamferTool";
import { MECH_STATE_HE, mechOperationsOf } from "./featureStatus";
import { HoleTool } from "./HoleTool";
import { RibTool } from "./RibTool";
import { ShellTool } from "./ShellTool";
import { LoftTool, SweepTool, type SketchToolProps } from "./SweepLoftTool";
import type { MechToolProps } from "./toolProps";

type MechToolId = "hole" | "rib" | "shell" | "chamfer" | "sweep" | "loft";

type ToolEntry = {
  id: MechToolId;
  labelHe: string;
  titleHe: string;
} & (
  | { needsBody: true; component: ComponentType<MechToolProps> }
  /** Works from sketches chosen in a list, not from the selected body. */
  | { needsBody: false; component: ComponentType<SketchToolProps> }
);

const TOOLS: ToolEntry[] = [
  { id: "hole", labelHe: "חור", titleHe: "אשף חורים: עובר, שקע, קונוס, תותב חום", needsBody: true, component: HoleTool },
  { id: "rib", labelHe: "צלע", titleHe: "צלע חיזוק", needsBody: true, component: RibTool },
  { id: "shell", labelHe: "קליפה", titleHe: "קליפה פתוחה: חלול עם פתח בפאה אחת", needsBody: true, component: ShellTool },
  { id: "chamfer", labelHe: "שיפוע קצה", titleHe: "שיפוע קצוות (Chamfer)", needsBody: true, component: ChamferTool },
  { id: "sweep", labelHe: "לאורך מסלול", titleHe: "פרופיל לאורך מסלול (Sweep)", needsBody: false, component: SweepTool },
  { id: "loft", labelHe: "מעבר בין פרופילים", titleHe: "מעבר בין פרופילים (Loft)", needsBody: false, component: LoftTool },
];

export interface MechanicalDesignPanelProps {
  parts: BuiltPart[];
  issues: ModelIssue[];
  jobs: UseGeometryJobs;
  /** Opens the customer drawing; shown here on a phone, where the header has no room for it. */
  onOpenDrawing: () => void;
  /** Opens the edit dialog of one applied operation (numbers, expressions). */
  onEditModifier: (modifierId: string) => void;
}

export function MechanicalDesignPanel({ parts, issues, jobs, onOpenDrawing, onEditModifier }: MechanicalDesignPanelProps) {
  const { state, dispatch, document, selectedLayers } = useEditor();
  const isDesktop = useIsDesktop();
  const [active, setActive] = useState<MechToolId | null>(null);

  const layer: DesignLayer | null = selectedLayers.length === 1 ? selectedLayers[0] : null;
  const part = layer ? (parts.find((entry) => entry.primaryLayerId === layer.id) ?? null) : null;
  const bodyReasonHe = !layer
    ? "בחרו שכבת גוף אחת"
    : !isShapeLayer(layer)
      ? "השכבה שנבחרה אינה גוף"
      : layer.locked
        ? "השכבה נעולה"
        : !part
          ? "השכבה הזו ממוזגת לגוף של שכבה אחרת. בחרו את שכבת הגוף עצמה."
          : null;
  const busy = state.ui.busyCount > 0 || jobs.busy;
  const tool = TOOLS.find((entry) => entry.id === active) ?? null;

  const close = () => {
    setActive(null);
    if (state.ui.tool === "opPick") dispatch({ type: "ui/setTool", tool: "select" });
  };

  return (
    <div className="mt-4 flex flex-col gap-2" data-testid="editor-mech">
      <p className="text-xs font-bold text-slate-500">תכן מכני</p>
      <div className="flex flex-wrap gap-1" role="toolbar" aria-label="תכן מכני">
        {TOOLS.map((entry) => {
          const reasonHe = entry.needsBody ? bodyReasonHe : null;
          return (
            <button
              key={entry.id}
              type="button"
              data-testid={`editor-tool-${entry.id}`}
              aria-pressed={active === entry.id}
              disabled={reasonHe !== null || (busy && active !== entry.id)}
              title={reasonHe ? `${entry.labelHe}: ${reasonHe}` : entry.titleHe}
              className={`rounded-md border px-2 py-1 text-xs transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500 disabled:cursor-not-allowed disabled:opacity-35 ${
                active === entry.id ? "border-blue-500 bg-blue-600 text-white" : "border-slate-300 bg-white text-slate-600 hover:bg-slate-50"
              }`}
              onClick={() => (active === entry.id ? close() : setActive(entry.id))}
            >
              {entry.labelHe}
            </button>
          );
        })}
      </div>
      {!isDesktop && (
        <div>
          <button
            type="button"
            data-testid="editor-drawing-open"
            className="min-h-[36px] rounded-md border border-slate-300 bg-white px-3 py-1 text-sm text-slate-700"
            onClick={onOpenDrawing}
          >
            שרטוט ללקוח (PDF)
          </button>
        </div>
      )}
      {bodyReasonHe && (!tool || tool.needsBody) && (
        <p className="text-[11px] leading-snug text-slate-400" data-testid="editor-mech-hint">
          {bodyReasonHe}.
        </p>
      )}

      {tool && (!tool.needsBody || (layer && part && !bodyReasonHe)) && (
        <div className="rounded-md border border-slate-300 bg-white p-2.5" data-testid={`editor-${tool.id}-card`}>
          <div className="mb-2 flex items-center justify-between">
            <p className="text-sm font-bold text-slate-700">{tool.titleHe}</p>
            <button
              type="button"
              data-testid={`editor-${tool.id}-close`}
              className="rounded px-1.5 text-xs text-slate-500 hover:bg-slate-100"
              onClick={close}
            >
              ביטול
            </button>
          </div>
          {tool.needsBody ? (
            <tool.component
              // A different layer or tool starts from a clean form.
              key={`${tool.id}:${layer?.id ?? "-"}`}
              target={{ layer: layer as DesignLayer, part: part as BuiltPart }}
              document={document}
              dispatch={dispatch}
              jobs={jobs}
              pickArmed={state.ui.tool === "opPick"}
              isDesktop={isDesktop}
            />
          ) : (
            <tool.component key={tool.id} document={document} dispatch={dispatch} jobs={jobs} />
          )}
        </div>
      )}

      {layer && <FeatureList layer={layer} issues={issues} locked={layer.locked} onEdit={onEditModifier} onChange={(modifiers) =>
        dispatch({ type: "layer/update", layerId: layer.id, patch: { modifiers } as Partial<DesignLayer>, labelHe: "הסרת פעולת תכן" })
      } />}
    </div>
  );
}

/**
 * The design operations on the selected layer, with their state after the
 * last rebuild. A failed one keeps its place and says why: it is never
 * re-attached to some other face.
 */
function FeatureList(props: {
  layer: DesignLayer;
  issues: ModelIssue[];
  locked: boolean;
  onEdit: (modifierId: string) => void;
  onChange: (modifiers: Modifier[]) => void;
}) {
  const modifiers = props.layer.modifiers ?? [];
  const mine = mechOperationsOf(props.layer, props.issues);
  if (mine.length === 0) return null;
  return (
    <div data-testid="editor-mech-features">
      <p className="mb-1 text-[11px] font-bold text-slate-500">פעולות תכן בשכבה</p>
      <ol className="flex flex-col gap-1">
        {mine.map((operation, index) => {
          const { modifier, nameHe } = operation;
          const failure = operation.state === "failed";
          return (
            <li
              key={modifier.id}
              data-testid={`editor-mech-feature-${index}`}
              className={`rounded-md border px-2 py-1 text-xs ${failure ? "border-red-200 bg-red-50" : "border-slate-200 bg-slate-50"}`}
            >
              <div className="flex items-start justify-between gap-2">
                <span>
                  <span className="font-bold text-slate-700">{nameHe}</span>{" "}
                  <span className="text-slate-500">{operation.describeHe}</span>{" "}
                  <span className={failure ? "font-bold text-red-700" : operation.state === "off" ? "text-slate-400" : "text-emerald-700"}>
                    {MECH_STATE_HE[operation.state]}
                  </span>
                </span>
                <span className="flex shrink-0 items-center gap-1">
                <button
                  type="button"
                  aria-label={`ערוך ${nameHe}`}
                  title="עריכת המספרים של הפעולה; שדה מקבל גם ביטוי עם פרמטרים"
                  data-testid={`editor-mech-feature-edit-${index}`}
                  disabled={props.locked}
                  className="rounded border border-slate-300 bg-white px-1.5 text-[11px] text-slate-600 hover:bg-slate-100 disabled:opacity-40"
                  onClick={() => props.onEdit(modifier.id)}
                >
                  ערוך
                </button>
                <button
                  type="button"
                  aria-label={`הסר ${nameHe}`}
                  data-testid={`editor-mech-feature-remove-${index}`}
                  disabled={props.locked}
                  className="rounded px-1 text-slate-500 hover:bg-slate-200 disabled:opacity-40"
                  onClick={() => props.onChange(modifiers.filter((entry) => entry.id !== modifier.id))}
                >
                  ✕
                </button>
                </span>
              </div>
              {failure && (
                <p className="mt-0.5 text-red-800" data-testid={`editor-mech-feature-failed-${index}`}>
                  {operation.reasonHe} הפעולה לא הוחלה והגוף מוצג בלעדיה.
                </p>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
