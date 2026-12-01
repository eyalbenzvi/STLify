"use client";

/**
 * Extrude and revolve from a sketch (F-20): the tool forms in the "כלים"
 * section, and the same fields again as the properties of a feature layer.
 *
 * Everything here is a list or a number field, so it works on a phone for a
 * sketch that already exists.
 */

import { useMemo, useState } from "react";
import type { DesignDocument, DesignLayer } from "@/types/design";
import { primaryMaterialSlotId } from "@/types/design";
import { resolveParameters, type ParameterDefinition } from "@/lib/geometry/expression";
import type { LayerKindPanelProps } from "@/components/editor/kinds/registry";
import { useEditor } from "@/components/editor/store";
import { makeExtrudeLayer, makeRevolveLayer } from "@/lib/sketch/featureFactory";
import {
  EXTRUDE_DEPTH_RANGE_MM,
  REVOLVE_ANGLE_RANGE_DEG,
  isSketchFeatureLayer,
  type ExtrudeDirection,
} from "@/lib/sketch/featureLayers";
import { parseFieldText } from "@/lib/sketch/fieldExpression";
import { extractProfile } from "@/lib/sketch/profile";
import { isConstraintSketchLayer, type ConstraintSketchLayer } from "@/lib/sketch/sketchLayer";
import { entityLabelHe } from "@/lib/sketch/types";
import { openSketchMode } from "./sketchModeStore";
import { ExpressionField, Notice, primaryButton, smallButton } from "./ui";

const DIRECTIONS: { value: ExtrudeDirection; labelHe: string }[] = [
  { value: "one", labelHe: "צד אחד" },
  { value: "symmetric", labelHe: "שני הצדדים" },
  { value: "reverse", labelHe: "הפוך" },
];

const selectClass = "rounded-md border border-slate-300 bg-white px-2 py-1 text-sm";

/** Layers that own a body a feature can be added to or cut from. */
export function bodyLayers(document: DesignDocument, exceptId?: string): DesignLayer[] {
  return document.layers.filter(
    (layer) =>
      layer.id !== exceptId &&
      layer.type !== "hole" &&
      !isConstraintSketchLayer(layer) &&
      !layer.mergeInto &&
      !(layer.type === "base" && document.baseMode === "baseless")
  );
}

/** A value for a bound-able numeric field of a layer, from field text. */
export function fieldPatch(
  layer: { bindings?: Record<string, string> },
  field: string,
  text: string,
  parameters: ReadonlyMap<string, number>,
  range: { min: number; max: number },
  unit: string
): { ok: true; patch: Record<string, unknown> } | { ok: false; messageHe: string } {
  const parsed = parseFieldText(text, parameters);
  if (!parsed.ok) return parsed;
  if (parsed.value < range.min || parsed.value > range.max) {
    return { ok: false, messageHe: `הערך חייב להיות בין ${range.min} ל־${range.max} ${unit}.` };
  }
  const bindings = { ...(layer.bindings ?? {}) };
  if (parsed.expression) bindings[field] = parsed.expression;
  else delete bindings[field];
  return { ok: true, patch: { [field]: parsed.value, bindings } };
}

function nextName(document: DesignDocument, base: string): string {
  const count = document.layers.filter((l) => l.name.startsWith(base)).length;
  return `${base} ${count + 1}`;
}

function Row(props: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex items-start justify-between gap-2 text-sm">
      <span className="pt-1 text-slate-600">{props.label}</span>
      {props.children}
    </label>
  );
}

/** Offer to create a parameter the typed expression refers to. */
function useCreateParameter(): (name: string) => void {
  const { document, dispatch } = useEditor();
  return (name: string) => {
    const parameters: ParameterDefinition[] = [...(document.parameters ?? []), { name, value: 10, expression: "", noteHe: "" }];
    dispatch({ type: "document/apply", document: { ...document, parameters }, labelHe: `יצירת המשתנה ${name}` });
  };
}

// ---------------------------------------------------------------------------
// Tool forms ("כלים")
// ---------------------------------------------------------------------------

type OpenForm = "extrude" | "revolve" | null;

export function SketchFeatureTools() {
  const { document, dispatch, selectedLayers } = useEditor();
  const [open, setOpen] = useState<OpenForm>(null);
  const selected = selectedLayers.length === 1 && isConstraintSketchLayer(selectedLayers[0]) ? selectedLayers[0] : null;
  // The form belongs to the sketch it was opened for.
  const [openFor, setOpenFor] = useState<string | null>(null);
  const active = open !== null && selected !== null && openFor === selected.id ? open : null;
  const disabledReason = selected ? undefined : "בחרו סקיצה במידות אחת ברשימת השכבות";

  const start = (form: Exclude<OpenForm, null>) => {
    if (!selected) return;
    setOpen(active === form ? null : form);
    setOpenFor(selected.id);
  };

  const addFeature = (layer: DesignLayer, labelHe: string) => {
    dispatch({ type: "document/apply", document: { ...document, layers: [...document.layers, layer] }, labelHe });
    dispatch({ type: "ui/select", selection: [layer.id] });
    setOpen(null);
  };

  return (
    <div data-testid="editor-sketch-features">
      <p className="mb-1.5 text-xs font-bold text-slate-500">תכן מכני: גוף מסקיצה</p>
      <div className="flex flex-wrap gap-1">
        <button
          type="button"
          data-testid="editor-tool-extrude"
          aria-pressed={active === "extrude"}
          disabled={!selected}
          title={disabledReason ?? "מוציא את הפרופיל הסגור של הסקיצה לעומק: גוף חדש, הוספה או חיסור"}
          className={`${smallButton} ${active === "extrude" ? "border-blue-500 bg-blue-50 text-blue-800" : ""}`}
          onClick={() => start("extrude")}
        >
          הוצאה מסקיצה
        </button>
        <button
          type="button"
          data-testid="editor-tool-revolve"
          aria-pressed={active === "revolve"}
          disabled={!selected}
          title={disabledReason ?? "מסובב את הפרופיל הסגור סביב קו בסקיצה או סביב ציר ייחוס"}
          className={`${smallButton} ${active === "revolve" ? "border-blue-500 bg-blue-50 text-blue-800" : ""}`}
          onClick={() => start("revolve")}
        >
          סיבוב סקיצה
        </button>
      </div>
      {!selected && <p className="mt-1 text-[11px] text-slate-400">פעילים כשנבחרה סקיצה במידות עם פרופיל סגור.</p>}
      {selected && active && (
        <NewFeatureForm
          key={`${active}-${selected.id}`}
          kind={active}
          document={document}
          sketch={selected}
          onCancel={() => setOpen(null)}
          onCreate={addFeature}
        />
      )}
    </div>
  );
}

function NewFeatureForm(props: {
  kind: "extrude" | "revolve";
  document: DesignDocument;
  sketch: ConstraintSketchLayer;
  onCancel: () => void;
  onCreate: (layer: DesignLayer, labelHe: string) => void;
}) {
  const { document, sketch, kind } = props;
  const parameters = useMemo(() => resolveParameters(document.parameters ?? []).values, [document.parameters]);
  const profile = useMemo(() => extractProfile(sketch.sketch), [sketch.sketch]);
  const bodies = bodyLayers(document);
  const createParameter = useCreateParameter();
  const lines = sketch.sketch.entities.filter((e) => e.kind === "line");

  const [mode, setMode] = useState<"add" | "cut">("add");
  const [targetId, setTargetId] = useState<string>("");
  const [depth, setDepth] = useState<{ value: number; expression?: string }>({ value: 10 });
  const [direction, setDirection] = useState<ExtrudeDirection>("one");
  const [throughAll, setThroughAll] = useState(false);
  const [axis, setAxis] = useState<string>(lines[0]?.id ?? "v");
  const [angle, setAngle] = useState<{ value: number; expression?: string }>({ value: 360 });
  const prefix = kind === "extrude" ? "editor-extrude" : "editor-revolve";

  if (!profile.ok) {
    return (
      <div className="mt-2">
        <Notice tone="error" testId={`${prefix}-refused`}>
          <p>{kind === "extrude" ? "ההוצאה לא נוצרה." : "הסיבוב לא נוצר."}</p>
          <p>{profile.messageHe}</p>
          <p>העיצוב נשאר כפי שהיה.</p>
          <button type="button" data-testid={`${prefix}-open-sketch`} className={`${smallButton} mt-1.5`} onClick={() => openSketchMode(sketch.id)}>
            פתח את הסקיצה
          </button>
        </Notice>
      </div>
    );
  }

  const needsTarget = mode === "cut";
  const effectiveTarget = targetId || (needsTarget ? (bodies[bodies.length - 1]?.id ?? "") : "");
  const blocked = needsTarget && !effectiveTarget ? "חיסור צריך גוף לחסר ממנו; אין בעיצוב גוף כזה." : null;

  const numberField = (
    state: { value: number; expression?: string },
    set: (next: { value: number; expression?: string }) => void,
    range: { min: number; max: number },
    unit: string
  ) => (text: string): string | null => {
    const parsed = parseFieldText(text, parameters);
    if (!parsed.ok) return parsed.messageHe;
    if (parsed.value < range.min || parsed.value > range.max) return `הערך חייב להיות בין ${range.min} ל־${range.max} ${unit}.`;
    set({ value: parsed.value, expression: parsed.expression ?? undefined });
    return null;
  };

  const create = () => {
    const common = {
      materialSlotId: primaryMaterialSlotId(document),
      sketchId: sketch.id,
      mode,
      targetId: effectiveTarget || null,
    };
    if (kind === "extrude") {
      props.onCreate(
        makeExtrudeLayer({
          ...common,
          name: nextName(document, mode === "cut" ? "חיסור" : "הוצאה"),
          depthMm: depth.value,
          direction,
          throughAll: mode === "cut" && throughAll,
          ...(depth.expression ? { bindings: { depthMm: depth.expression } } : {}),
        }),
        mode === "cut" ? "חיסור מסקיצה" : "הוצאה מסקיצה"
      );
    } else {
      props.onCreate(
        makeRevolveLayer({
          ...common,
          name: nextName(document, "סיבוב"),
          axis,
          angleDeg: angle.value,
          ...(angle.expression ? { bindings: { angleDeg: angle.expression } } : {}),
        }),
        "סיבוב מסקיצה"
      );
    }
  };

  return (
    <div data-testid={`${prefix}-form`} className="mt-2 flex flex-col gap-2 rounded-md border border-slate-200 p-2">
      <p className="text-xs text-slate-500">
        מהסקיצה ״{sketch.name}״ · <span className={mode === "cut" ? "text-red-700" : "text-emerald-700"}>{mode === "cut" ? "מחסיר" : "מוסיף"}</span>
      </p>
      <Row label="פעולה">
        <select
          aria-label="פעולה"
          data-testid={`${prefix}-mode`}
          className={selectClass}
          value={mode}
          onChange={(e) => setMode(e.target.value as "add" | "cut")}
        >
          <option value="add">הוספה</option>
          <option value="cut">חיסור</option>
        </select>
      </Row>
      <Row label="על גוף">
        <select
          aria-label="על גוף"
          data-testid={`${prefix}-target`}
          className={selectClass}
          value={effectiveTarget}
          onChange={(e) => setTargetId(e.target.value)}
        >
          {!needsTarget && <option value="">גוף חדש</option>}
          {bodies.map((body) => (
            <option key={body.id} value={body.id}>
              {body.name}
            </option>
          ))}
        </select>
      </Row>
      {kind === "extrude" ? (
        <>
          {!(mode === "cut" && throughAll) && (
            <Row label="עומק">
              <ExpressionField
                label="עומק"
                testId="editor-extrude-depth"
                value={depth.value}
                expression={depth.expression}
                parameters={parameters}
                onCommit={numberField(depth, setDepth, EXTRUDE_DEPTH_RANGE_MM, "מ״מ")}
                onCreateParameter={createParameter}
              />
            </Row>
          )}
          <Row label="כיוון">
            <select
              aria-label="כיוון"
              data-testid="editor-extrude-dir"
              className={selectClass}
              value={direction}
              onChange={(e) => setDirection(e.target.value as ExtrudeDirection)}
            >
              {DIRECTIONS.map((d) => (
                <option key={d.value} value={d.value}>
                  {d.labelHe}
                </option>
              ))}
            </select>
          </Row>
          {mode === "cut" && (
            <label className="flex items-center gap-2 text-sm text-slate-600">
              <input type="checkbox" data-testid="editor-extrude-through" checked={throughAll} onChange={(e) => setThroughAll(e.target.checked)} />
              דרך הכול
            </label>
          )}
        </>
      ) : (
        <>
          <Row label="ציר">
            <select aria-label="ציר" data-testid="editor-revolve-axis" className={selectClass} value={axis} onChange={(e) => setAxis(e.target.value)}>
              {lines.map((line) => (
                <option key={line.id} value={line.id}>
                  {entityLabelHe(sketch.sketch, line.id)} (מהסקיצה)
                </option>
              ))}
              <option value="v">ציר ייחוס אנכי (V)</option>
              <option value="u">ציר ייחוס אופקי (U)</option>
            </select>
          </Row>
          <Row label="זווית">
            <ExpressionField
              label="זווית"
              testId="editor-revolve-angle"
              value={angle.value}
              expression={angle.expression}
              parameters={parameters}
              unit="°"
              onCommit={numberField(angle, setAngle, REVOLVE_ANGLE_RANGE_DEG, "°")}
              onCreateParameter={createParameter}
            />
          </Row>
        </>
      )}
      {blocked && (
        <Notice tone="warn" testId={`${prefix}-blocked`}>
          {blocked}
        </Notice>
      )}
      <div className="flex gap-2">
        <button type="button" data-testid={`${prefix}-apply`} disabled={blocked !== null} className={primaryButton} onClick={create}>
          החל
        </button>
        <button type="button" className={smallButton} onClick={props.onCancel}>
          ביטול
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Properties of a feature layer
// ---------------------------------------------------------------------------

export function FeatureLayerProps({ document, layer, onUpdate }: LayerKindPanelProps) {
  const parameters = useMemo(() => resolveParameters(document.parameters ?? []).values, [document.parameters]);
  const createParameter = useCreateParameter();
  if (!isSketchFeatureLayer(layer)) return null;
  const sketchLayer = document.layers.find((l) => l.id === layer.inputs?.[0]);
  const sketch = sketchLayer && isConstraintSketchLayer(sketchLayer) ? sketchLayer : null;
  const target = layer.mergeInto ? document.layers.find((l) => l.id === layer.mergeInto?.layerId) : null;
  const bodies = bodyLayers(document, layer.id);
  const mode = layer.mergeInto?.mode ?? "add";

  const commit = (field: string, range: { min: number; max: number }, unit: string, labelHe: string) => (text: string) => {
    const result = fieldPatch(layer, field, text, parameters, range, unit);
    if (!result.ok) return result.messageHe;
    onUpdate(result.patch as Partial<DesignLayer>, labelHe);
    return null;
  };

  return (
    <div data-testid="editor-feature-props" className="flex flex-col gap-2">
      <p className="text-xs text-slate-600">
        {sketch ? `מהסקיצה ״${sketch.name}״` : "הסקיצה של הפעולה כבר אינה קיימת"}
        {" · "}
        {layer.mergeInto ? `${mode === "cut" ? "מחסיר מ" : "מוסיף ל"}״${target?.name ?? "גוף שנמחק"}״` : "גוף חדש"}
      </p>
      <Row label="על גוף">
        <select
          aria-label="על גוף"
          data-testid="editor-feature-target"
          className={selectClass}
          value={layer.mergeInto?.layerId ?? ""}
          onChange={(e) =>
            onUpdate(
              { mergeInto: e.target.value ? { layerId: e.target.value, mode } : undefined } as Partial<DesignLayer>,
              "שינוי הגוף של הפעולה"
            )
          }
        >
          <option value="">גוף חדש</option>
          {bodies.map((body) => (
            <option key={body.id} value={body.id}>
              {body.name}
            </option>
          ))}
          {layer.mergeInto && !bodies.some((b) => b.id === layer.mergeInto?.layerId) && (
            <option value={layer.mergeInto.layerId}>(גוף שאינו זמין)</option>
          )}
        </select>
      </Row>
      {layer.mergeInto && (
        <Row label="פעולה">
          <select
            aria-label="פעולה"
            data-testid="editor-feature-mode"
            className={selectClass}
            value={mode}
            onChange={(e) =>
              onUpdate(
                { mergeInto: { layerId: layer.mergeInto!.layerId, mode: e.target.value as "add" | "cut" } } as Partial<DesignLayer>,
                "שינוי סוג הפעולה"
              )
            }
          >
            <option value="add">הוספה</option>
            <option value="cut">חיסור</option>
          </select>
        </Row>
      )}
      {layer.type === "extrudeFeature" ? (
        <>
          <Row label="עומק">
            <ExpressionField
              label="עומק"
              testId="editor-feature-depth"
              value={layer.depthMm}
              expression={layer.bindings?.depthMm}
              parameters={parameters}
              disabled={layer.throughAll && mode === "cut"}
              onCommit={commit("depthMm", EXTRUDE_DEPTH_RANGE_MM, "מ״מ", "שינוי עומק ההוצאה")}
              onCreateParameter={createParameter}
            />
          </Row>
          <Row label="כיוון">
            <select
              aria-label="כיוון"
              data-testid="editor-feature-dir"
              className={selectClass}
              value={layer.direction}
              onChange={(e) => onUpdate({ direction: e.target.value } as Partial<DesignLayer>, "שינוי כיוון ההוצאה")}
            >
              {DIRECTIONS.map((d) => (
                <option key={d.value} value={d.value}>
                  {d.labelHe}
                </option>
              ))}
            </select>
          </Row>
          {mode === "cut" && layer.mergeInto && (
            <label className="flex items-center gap-2 text-sm text-slate-600">
              <input
                type="checkbox"
                data-testid="editor-feature-through"
                checked={layer.throughAll}
                onChange={(e) => onUpdate({ throughAll: e.target.checked } as Partial<DesignLayer>, "דרך הכול")}
              />
              דרך הכול
            </label>
          )}
        </>
      ) : (
        <>
          <Row label="ציר">
            <select
              aria-label="ציר"
              data-testid="editor-feature-axis"
              className={selectClass}
              value={layer.axis}
              onChange={(e) => onUpdate({ axis: e.target.value } as Partial<DesignLayer>, "שינוי ציר הסיבוב")}
            >
              {(sketch?.sketch.entities ?? [])
                .filter((e) => e.kind === "line")
                .map((line) => (
                  <option key={line.id} value={line.id}>
                    {sketch ? entityLabelHe(sketch.sketch, line.id) : line.id} (מהסקיצה)
                  </option>
                ))}
              <option value="v">ציר ייחוס אנכי (V)</option>
              <option value="u">ציר ייחוס אופקי (U)</option>
              {layer.axis !== "u" && layer.axis !== "v" && !sketch?.sketch.entities.some((e) => e.id === layer.axis) && (
                <option value={layer.axis}>(קו שנמחק מהסקיצה)</option>
              )}
            </select>
          </Row>
          <Row label="זווית">
            <ExpressionField
              label="זווית"
              testId="editor-feature-angle"
              value={layer.angleDeg}
              expression={layer.bindings?.angleDeg}
              parameters={parameters}
              unit="°"
              onCommit={commit("angleDeg", REVOLVE_ANGLE_RANGE_DEG, "°", "שינוי זווית הסיבוב")}
              onCreateParameter={createParameter}
            />
          </Row>
        </>
      )}
      {sketch && (
        <button type="button" data-testid="editor-feature-edit-sketch" className={`${smallButton} self-start`} onClick={() => openSketchMode(sketch.id)}>
          ערוך את הסקיצה
        </button>
      )}
    </div>
  );
}
