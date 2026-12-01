"use client";

/**
 * "ציר זמן" (F-21): the document's layers in order — the order IS the
 * timeline — with each feature's main value editable in place and its state
 * in a word: תקין / נכשל / לא נבנה / מושבת.
 *
 * A failed feature is shown in red with the reason, everything after it as
 * "לא נבנה", and the viewport keeps the body up to the last good feature.
 * Nothing is ever re-attached silently; the way out is to fix the feature or
 * to take the last change back.
 *
 * Also keeps sketches in step with the parameters: when a parameter that a
 * sketch dimension is bound to changes, the sketch is re-solved here (the
 * document build never runs the solver).
 */

import { useEffect, useMemo, useState } from "react";
import type { DesignDocument, DesignLayer, ModelIssue } from "@/types/design";
import { resolveParameters } from "@/lib/geometry/expression";
import { findLayerKind } from "@/lib/geometry/registry/layerKinds";
import { Section } from "@/components/ui/Section";
import { useEditor } from "@/components/editor/store";
import { dimensionBindingPath, editDimension, resolveDocumentSketches } from "@/lib/sketch/dimensionEdit";
import { EXTRUDE_DEPTH_RANGE_MM, REVOLVE_ANGLE_RANGE_DEG } from "@/lib/sketch/featureLayers";
import { isConstraintSketchLayer } from "@/lib/sketch/sketchLayer";
import {
  TIMELINE_FAILED_CODE,
  TIMELINE_NOT_BUILT_CODE,
  TIMELINE_STATUS_HE,
  dependenciesOf,
  dependentsOf,
  rolledBackIds,
  type TimelineStatus,
} from "@/lib/sketch/timeline";
import { CONSTRAINT_NAMES_HE, entityLabelHe, isDimensionKind } from "@/lib/sketch/types";
import { MECH_STATE_HE, mechOperationsOf } from "@/components/editor/mech/featureStatus";
import { fieldPatch } from "./FeatureForms";
import { openSketchMode } from "./sketchModeStore";
import { DesktopOnlyLine, ExpressionField, Notice, smallButton, useIsDesktop } from "./ui";

export interface TimelineSectionProps {
  /** Issues of the last completed build (per-layer timeline state is in them). */
  issues: readonly ModelIssue[];
  building: boolean;
}

const BUILTIN_ICONS: Record<string, string> = {
  base: "▭",
  text: "T",
  svg: "◈",
  imageRelief: "▧",
  importedMesh: "⬡",
  primitive: "◼",
  sketch: "✐",
  hole: "◯",
};

function iconOf(type: string): string {
  return BUILTIN_ICONS[type] ?? findLayerKind(type)?.icon ?? "◇";
}

function listHe(names: string[]): string {
  const quoted = names.map((n) => `'${n}'`);
  if (quoted.length <= 1) return quoted.join("");
  return `${quoted.slice(0, -1).join(", את ")} ואת ${quoted[quoted.length - 1]}`;
}

function statusOf(
  layer: DesignLayer,
  rolledBack: ReadonlySet<string>,
  byLayer: ReadonlyMap<string, ModelIssue>
): { status: TimelineStatus; detailHe: string | null } {
  if (!layer.visible) return { status: "suppressed", detailHe: null };
  if (rolledBack.has(layer.id)) return { status: "notBuilt", detailHe: "אחרי הסמן ״בנה עד כאן״." };
  const issue = byLayer.get(layer.id);
  if (issue?.code === TIMELINE_FAILED_CODE) return { status: "failed", detailHe: issue.detailHe };
  if (issue?.code === TIMELINE_NOT_BUILT_CODE) return { status: "notBuilt", detailHe: issue.detailHe };
  return { status: "ok", detailHe: null };
}

const STATUS_CLASS: Record<TimelineStatus, string> = {
  ok: "text-emerald-700",
  failed: "font-bold text-red-700",
  notBuilt: "text-slate-400",
  suppressed: "text-slate-400",
};

export function TimelineSection({ issues, building }: TimelineSectionProps) {
  const { document: doc, dispatch, selection, canUndo } = useEditor();
  const isDesktop = useIsDesktop();
  const [messageHe, setMessageHe] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const parameters = useMemo(() => resolveParameters(doc.parameters ?? []).values, [doc.parameters]);

  // Sketches whose bound dimensions no longer match the parameters are
  // re-solved once, outside the build, and written back without a new undo
  // step (the parameter change that caused it already is one).
  const sketchResolve = useMemo(() => resolveDocumentSketches(doc), [doc]);
  useEffect(() => {
    if (!sketchResolve.changed) return;
    dispatch({ type: "document/replaceTransient", document: sketchResolve.document });
  }, [sketchResolve, dispatch]);

  const rolledBack = useMemo(() => rolledBackIds(doc), [doc]);
  const issueByLayer = useMemo(() => {
    const map = new Map<string, ModelIssue>();
    for (const issue of issues) {
      if (!issue.layerId) continue;
      if (issue.code !== TIMELINE_FAILED_CODE && issue.code !== TIMELINE_NOT_BUILT_CODE) continue;
      if (!map.has(issue.layerId) || issue.code === TIMELINE_FAILED_CODE) map.set(issue.layerId, issue);
    }
    return map;
  }, [issues]);

  const layers = doc.layers;
  const applyDocument = (next: DesignDocument, labelHe: string) => dispatch({ type: "document/apply", document: next, labelHe });
  const updateLayer = (layerId: string, patch: Partial<DesignLayer>, labelHe: string) =>
    dispatch({ type: "layer/update", layerId, patch, labelHe });

  const move = (index: number, delta: -1 | 1) => {
    const other = index + delta;
    if (other < 0 || other >= layers.length) return;
    const layer = layers[index];
    const neighbour = layers[other];
    // A layer stays after what it is built from, and before what is built from it.
    if (delta === -1 && dependenciesOf(layer).includes(neighbour.id)) {
      setMessageHe(`אי אפשר להעלות את '${layer.name}' מעל '${neighbour.name}': היא נבנית ממנה.`);
      return;
    }
    if (delta === 1 && dependenciesOf(neighbour).includes(layer.id)) {
      setMessageHe(`אי אפשר להוריד את '${layer.name}' מתחת ל'${neighbour.name}': '${neighbour.name}' נבנית ממנה.`);
      return;
    }
    const next = [...layers];
    next[index] = neighbour;
    next[other] = layer;
    setMessageHe(null);
    applyDocument({ ...doc, layers: next }, "שינוי סדר בציר הזמן");
  };

  const remove = (layer: DesignLayer) => {
    setConfirmDeleteId(null);
    applyDocument(
      {
        ...doc,
        layers: layers.filter((l) => l.id !== layer.id),
        timelineEndLayerId: doc.timelineEndLayerId === layer.id ? null : doc.timelineEndLayerId,
      },
      `מחיקת ${layer.name}`
    );
  };

  const endIndex = doc.timelineEndLayerId ? layers.findIndex((l) => l.id === doc.timelineEndLayerId) : -1;
  const builtCount = endIndex >= 0 ? endIndex + 1 : layers.length;
  const setEnd = (count: number) => {
    const clamped = Math.max(1, Math.min(count, layers.length));
    applyDocument(
      { ...doc, timelineEndLayerId: clamped >= layers.length ? null : layers[clamped - 1].id },
      clamped >= layers.length ? "בנייה של כל ציר הזמן" : "בנה עד כאן"
    );
  };

  const failed = layers.find((l) => statusOf(l, rolledBack, issueByLayer).status === "failed");
  // Design operations (hole, chamfer, rib, shell) are steps of their layer.
  // One that could not be applied is said here too: the layer row alone
  // would read "תקין" while the body is missing a hole.
  const failedOperations = layers.flatMap((layer) =>
    layer.visible && !rolledBack.has(layer.id)
      ? mechOperationsOf(layer, issues)
          .filter((operation) => operation.state === "failed")
          .map((operation) => ({ layer, operation }))
      : []
  );

  return (
    <Section title="ציר זמן">
      <div data-testid="editor-timeline" className="flex flex-col gap-2">
        {layers.length === 0 ? (
          <p className="text-[11px] leading-snug text-slate-400">
            ציר הזמן ריק. כל שכבה ופעולה שתוסיפו יופיעו כאן לפי הסדר, עם המידות שלהן לעריכה.
          </p>
        ) : (
          <>
            {building && (
              <p data-testid="editor-timeline-building" role="status" className="text-[11px] text-slate-500">
                בונה מחדש…
              </p>
            )}
            {sketchResolve.failuresHe.length > 0 && (
              <Notice tone="warn" testId="editor-timeline-solve-failed">
                {sketchResolve.failuresHe.map((failure, i) => (
                  <p key={i}>{failure}</p>
                ))}
                <p>הסקיצה נשארה עם הערך הקודם.</p>
              </Notice>
            )}
            {messageHe && (
              <Notice tone="warn" testId="editor-timeline-message">
                {messageHe}
              </Notice>
            )}
            {failed && (
              <Notice tone="error" testId="editor-timeline-refused">
                <p>
                  &apos;{failed.name}&apos; נכשל: {issueByLayer.get(failed.id)?.detailHe} הפעולות שאחריו לא נבנו.
                </p>
                <p>הגוף מוצג עד הפעולה התקינה האחרונה.</p>
                <button
                  type="button"
                  data-testid="editor-timeline-revert"
                  disabled={!canUndo}
                  className={`${smallButton} mt-1.5`}
                  onClick={() => dispatch({ type: "history/undo" })}
                >
                  החזר את הערך הקודם
                </button>
              </Notice>
            )}
            {failedOperations.length > 0 && (
              <Notice tone="error" testId="editor-timeline-op-refused">
                {failedOperations.map(({ layer, operation }) => (
                  <p key={operation.modifier.id}>
                    &apos;{operation.nameHe}&apos; בשכבה &apos;{layer.name}&apos; לא הוחלה: {operation.reasonHe}
                  </p>
                ))}
                <p>הגוף מוצג בלי {failedOperations.length === 1 ? "הפעולה הזו" : "הפעולות האלה"}. שום פעולה לא הוצמדה למקום אחר.</p>
                <button
                  type="button"
                  data-testid="editor-timeline-op-revert"
                  disabled={!canUndo}
                  className={`${smallButton} mt-1.5`}
                  onClick={() => dispatch({ type: "history/undo" })}
                >
                  החזר את הערך הקודם
                </button>
              </Notice>
            )}
            <ol className="flex flex-col gap-1">
              {layers.map((layer, index) => {
                const { status, detailHe } = statusOf(layer, rolledBack, issueByLayer);
                const operations = mechOperationsOf(layer, issues);
                const dependents = dependentsOf(layers, layer.id);
                const selected = selection.includes(layer.id);
                return (
                  <li
                    key={layer.id}
                    data-testid={`editor-timeline-item-${index}`}
                    data-status={status}
                    role={status === "failed" ? "alert" : undefined}
                    className={`rounded-md border px-2 py-1.5 text-xs ${
                      status === "failed"
                        ? "border-red-300 bg-red-50"
                        : selected
                          ? "border-blue-300 bg-blue-50"
                          : "border-slate-200"
                    } ${status === "notBuilt" || status === "suppressed" ? "opacity-70" : ""}`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        className="flex min-w-0 items-center gap-1.5 text-start"
                        data-testid={`editor-timeline-select-${index}`}
                        // Named by step number, not by the layer's name: the
                        // layer list above already has a button with that name.
                        aria-label={`בחירת שלב ${index + 1} בציר הזמן`}
                        title="בחירת השכבה"
                        onClick={() => dispatch({ type: "ui/select", selection: [layer.id] })}
                      >
                        <span className="text-slate-400">{index + 1}.</span>
                        <span aria-hidden>{iconOf(layer.type)}</span>
                        <span className="truncate font-medium text-slate-700">{layer.name}</span>
                      </button>
                      <span data-testid={`editor-timeline-status-${index}`} className={STATUS_CLASS[status]}>
                        {status === "failed" ? "✕ " : ""}
                        {TIMELINE_STATUS_HE[status]}
                      </span>
                    </div>

                    {detailHe && status !== "ok" && <p className="mt-0.5 leading-snug text-slate-600">{detailHe}</p>}

                    <TimelineValues
                      index={index}
                      layer={layer}
                      parameters={parameters}
                      numericOnly={!isDesktop}
                      onUpdate={(patch, labelHe) => updateLayer(layer.id, patch, labelHe)}
                    />

                    {operations.length > 0 && (
                      <ol className="mt-1 flex flex-col gap-0.5 border-s-2 border-slate-200 ps-2" data-testid={`editor-timeline-ops-${index}`}>
                        {operations.map((operation, k) => {
                          const built = status === "ok";
                          const failedHere = built && operation.state === "failed";
                          return (
                            <li
                              key={operation.modifier.id}
                              data-testid={`editor-timeline-op-${index}-${k}`}
                              data-state={built ? operation.state : "notBuilt"}
                              role={failedHere ? "alert" : undefined}
                              className={`flex items-start justify-between gap-2 ${failedHere ? "text-red-800" : "text-slate-600"}`}
                            >
                              <span className="min-w-0">
                                <span className="font-medium">{operation.nameHe}</span>{" "}
                                <span className="text-slate-500">{operation.describeHe}</span>
                              </span>
                              <span
                                className={`shrink-0 ${
                                  failedHere ? "font-bold text-red-700" : !built || operation.state === "off" ? "text-slate-400" : "text-emerald-700"
                                }`}
                              >
                                {!built ? TIMELINE_STATUS_HE[status] : `${failedHere ? "✕ " : ""}${MECH_STATE_HE[operation.state]}`}
                              </span>
                            </li>
                          );
                        })}
                      </ol>
                    )}

                    <div className="mt-1 flex flex-wrap items-center gap-1">
                      <button
                        type="button"
                        data-testid={`editor-timeline-suppress-${index}`}
                        className={smallButton}
                        onClick={() => updateLayer(layer.id, { visible: !layer.visible }, layer.visible ? "השבתת פעולה" : "הפעלת פעולה")}
                      >
                        {layer.visible ? "השבת" : "הפעל"}
                      </button>
                      {isDesktop && (
                        <>
                          <button
                            type="button"
                            data-testid={`editor-timeline-edit-${index}`}
                            className={smallButton}
                            onClick={() => {
                              dispatch({ type: "ui/select", selection: [layer.id] });
                              if (isConstraintSketchLayer(layer)) openSketchMode(layer.id);
                            }}
                          >
                            ערוך
                          </button>
                          <button
                            type="button"
                            aria-label={`העלאת שלב ${index + 1}`}
                            data-testid={`editor-timeline-up-${index}`}
                            disabled={index === 0}
                            className={smallButton}
                            onClick={() => move(index, -1)}
                          >
                            ▲
                          </button>
                          <button
                            type="button"
                            aria-label={`הורדת שלב ${index + 1}`}
                            data-testid={`editor-timeline-down-${index}`}
                            disabled={index === layers.length - 1}
                            className={smallButton}
                            onClick={() => move(index, 1)}
                          >
                            ▼
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        data-testid={`editor-timeline-delete-${index}`}
                        className={smallButton}
                        onClick={() => (dependents.length > 0 ? setConfirmDeleteId(layer.id) : remove(layer))}
                      >
                        מחק
                      </button>
                    </div>

                    {confirmDeleteId === layer.id && (
                      <div className="mt-1 flex flex-wrap items-center gap-2 text-slate-700">
                        <span>
                          &apos;{layer.name}&apos; משמשת את {listHe(dependents.map((d) => d.name))}. מחיקה תכשיל אותן. למחוק?
                        </span>
                        <button
                          type="button"
                          data-testid={`editor-timeline-delete-confirm-${index}`}
                          className="rounded-md bg-red-600 px-2 py-1 text-xs text-white"
                          onClick={() => remove(layer)}
                        >
                          כן, מחק
                        </button>
                        <button type="button" className={smallButton} onClick={() => setConfirmDeleteId(null)}>
                          ביטול
                        </button>
                      </div>
                    )}

                    {endIndex === index && index < layers.length - 1 && (
                      <div
                        data-testid="editor-timeline-rollback"
                        className="mt-1.5 border-t-2 border-dashed border-amber-400 pt-1 text-[11px] text-amber-800"
                      >
                        בנה עד כאן · מה שמתחת לקו אינו נבנה
                      </div>
                    )}
                  </li>
                );
              })}
            </ol>

            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                data-testid="editor-timeline-back"
                disabled={builtCount <= 1}
                className={smallButton}
                onClick={() => setEnd(builtCount - 1)}
              >
                שלב אחורה
              </button>
              <button
                type="button"
                data-testid="editor-timeline-forward"
                disabled={builtCount >= layers.length}
                className={smallButton}
                onClick={() => setEnd(builtCount + 1)}
              >
                שלב קדימה
              </button>
              <span data-testid="editor-timeline-progress" className="text-[11px] text-slate-500">
                נבנה עד שלב {builtCount} מתוך {layers.length}
              </span>
            </div>
            {!isDesktop && <DesktopOnlyLine testId="editor-timeline-desktop-only" what="עריכה מלאה של פעולות ושינוי הסדר שלהן." />}
          </>
        )}
      </div>
    </Section>
  );
}

/** The values of one timeline row that can be edited in place. */
function TimelineValues(props: {
  index: number;
  layer: DesignLayer;
  parameters: ReadonlyMap<string, number>;
  numericOnly: boolean;
  onUpdate: (patch: Partial<DesignLayer>, labelHe: string) => void;
}) {
  const { layer, index, parameters } = props;
  if (layer.type === "extrudeFeature") {
    if (layer.throughAll && layer.mergeInto?.mode === "cut") {
      return <p className="mt-1 text-slate-600">חיסור דרך הכול</p>;
    }
    return (
      <div className="mt-1 flex items-start justify-between gap-2">
        <span className="pt-1.5 text-slate-600">עומק</span>
        <ExpressionField
          label={`עומק, שלב ${index + 1} בציר הזמן`}
          testId={`editor-timeline-value-${index}`}
          value={layer.depthMm}
          expression={layer.bindings?.depthMm}
          parameters={parameters}
          numericOnly={props.numericOnly}
          onCommit={(text) => {
            const result = fieldPatch(layer, "depthMm", text, parameters, EXTRUDE_DEPTH_RANGE_MM, "מ״מ");
            if (!result.ok) return result.messageHe;
            props.onUpdate(result.patch as Partial<DesignLayer>, "שינוי עומק מציר הזמן");
            return null;
          }}
        />
      </div>
    );
  }
  if (layer.type === "revolveFeature") {
    return (
      <div className="mt-1 flex items-start justify-between gap-2">
        <span className="pt-1.5 text-slate-600">זווית</span>
        <ExpressionField
          label={`זווית, שלב ${index + 1} בציר הזמן`}
          testId={`editor-timeline-value-${index}`}
          value={layer.angleDeg}
          expression={layer.bindings?.angleDeg}
          parameters={parameters}
          unit="°"
          numericOnly={props.numericOnly}
          onCommit={(text) => {
            const result = fieldPatch(layer, "angleDeg", text, parameters, REVOLVE_ANGLE_RANGE_DEG, "°");
            if (!result.ok) return result.messageHe;
            props.onUpdate(result.patch as Partial<DesignLayer>, "שינוי זווית מציר הזמן");
            return null;
          }}
        />
      </div>
    );
  }
  if (isConstraintSketchLayer(layer)) {
    const dimensions = layer.sketch.constraints.filter((c) => isDimensionKind(c.kind));
    if (dimensions.length === 0) return null;
    return (
      <ul className="mt-1 flex flex-col gap-1">
        {dimensions.map((constraint, k) => (
          <li key={constraint.id} className="flex items-start justify-between gap-2">
            <span className="pt-1.5 text-slate-600">
              {CONSTRAINT_NAMES_HE[constraint.kind]} ({constraint.refs.map((r) => entityLabelHe(layer.sketch, r)).join(", ")})
            </span>
            <ExpressionField
              label={`${CONSTRAINT_NAMES_HE[constraint.kind]} ${k + 1}, שלב ${index + 1} בציר הזמן`}
              testId={`editor-timeline-dim-${index}-${k}`}
              value={constraint.value ?? 0}
              expression={layer.bindings?.[dimensionBindingPath(constraint.id)]}
              parameters={parameters}
              unit={constraint.kind === "angle" ? "°" : "מ״מ"}
              numericOnly={props.numericOnly}
              onCommit={(text) => {
                const result = editDimension(layer, constraint.id, text, parameters);
                if (!result.ok) return result.messageHe;
                props.onUpdate({ sketch: result.sketch, bindings: result.bindings } as Partial<DesignLayer>, "שינוי מידה מציר הזמן");
                return null;
              }}
            />
          </li>
        ))}
      </ul>
    );
  }
  return null;
}
