"use client";

/**
 * Properties of a constraint-sketch layer: its state in words, its
 * dimensions (editable in place, numbers or expressions), and the way into
 * sketch mode. Works on a phone too — everything here is a list or a field.
 */

import { useMemo, useState } from "react";
import type { DesignLayer } from "@/types/design";
import { resolveParameters } from "@/lib/geometry/expression";
import type { LayerKindPanelProps } from "@/components/editor/kinds/registry";
import { dimensionBindingPath, editDimension } from "@/lib/sketch/dimensionEdit";
import { PLANE_NAMES_HE } from "@/lib/sketch/plane";
import { extractProfile } from "@/lib/sketch/profile";
import { isConstraintSketchLayer } from "@/lib/sketch/sketchLayer";
import { analyzeSketch } from "@/lib/sketch/solver";
import { CONSTRAINT_NAMES_HE, entityLabelHe, formatNumber, isDimensionKind } from "@/lib/sketch/types";
import { openSketchMode } from "./sketchModeStore";
import { ExpressionField, Notice, smallButton } from "./ui";

export function SketchLayerProps({ document, layer, onUpdate }: LayerKindPanelProps) {
  const [messageHe, setMessageHe] = useState<string | null>(null);
  const parameters = useMemo(() => resolveParameters(document.parameters ?? []).values, [document.parameters]);
  const sketchLayer = isConstraintSketchLayer(layer) ? layer : null;
  const sketch = sketchLayer?.sketch;
  const analysis = useMemo(() => (sketch ? analyzeSketch(sketch) : null), [sketch]);
  const profile = useMemo(() => (sketch ? extractProfile(sketch) : null), [sketch]);
  if (!sketchLayer || !sketch || !analysis || !profile) return null;

  const dimensions = sketch.constraints.filter((c) => isDimensionKind(c.kind));
  return (
    <div data-testid="editor-sketch-props" className="flex flex-col gap-2">
      <p className="text-xs text-slate-600">
        מישור: <span dir="ltr">{PLANE_NAMES_HE[sketchLayer.plane]}</span>, היסט{" "}
        <span dir="ltr">{formatNumber(sketchLayer.planeOffsetMm)} מ״מ</span>
      </p>
      <p data-testid="editor-sketch-props-status" className="text-xs text-slate-600">
        {sketch.entities.length === 0
          ? "הסקיצה ריקה."
          : analysis.fullyDefined
            ? "מוגדרת במלואה ✓"
            : `חסרות ${analysis.dof} מידות או אילוצים (${analysis.dof} דרגות חופש)`}
        {" · "}
        {profile.ok ? "פרופיל סגור ✓" : profile.reason === "empty" ? "אין פרופיל" : "הפרופיל אינו סגור"}
      </p>
      {messageHe && (
        <Notice tone="warn" testId="editor-sketch-props-refused">
          {messageHe}
        </Notice>
      )}
      {dimensions.length > 0 && (
        <ul className="flex flex-col gap-1">
          {dimensions.map((constraint, index) => (
            <li key={constraint.id} className="flex items-start justify-between gap-2 text-xs">
              <span className="pt-1.5 text-slate-600">
                {CONSTRAINT_NAMES_HE[constraint.kind]} ({constraint.refs.map((r) => entityLabelHe(sketch, r)).join(", ")})
              </span>
              <ExpressionField
                label={`${CONSTRAINT_NAMES_HE[constraint.kind]} ${index + 1} בסקיצה`}
                testId={`editor-sketch-props-dim-${index}`}
                value={constraint.value ?? 0}
                expression={sketchLayer.bindings?.[dimensionBindingPath(constraint.id)]}
                parameters={parameters}
                unit={constraint.kind === "angle" ? "°" : "מ״מ"}
                onCommit={(text) => {
                  const result = editDimension(sketchLayer, constraint.id, text, parameters);
                  if (!result.ok) {
                    setMessageHe(result.messageHe);
                    return result.messageHe;
                  }
                  setMessageHe(null);
                  onUpdate({ sketch: result.sketch, bindings: result.bindings } as Partial<DesignLayer>, "שינוי מידה בסקיצה");
                  return null;
                }}
              />
            </li>
          ))}
        </ul>
      )}
      <button type="button" data-testid="editor-sketch-edit" className={`${smallButton} self-start`} onClick={() => openSketchMode(sketchLayer.id)}>
        ערוך סקיצה
      </button>
    </div>
  );
}
