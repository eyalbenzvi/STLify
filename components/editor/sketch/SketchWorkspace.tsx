"use client";

/**
 * Sketch mode: a full-screen workspace for one constraint sketch.
 *
 * The workspace edits a DRAFT. Every change to it goes through the solver
 * (lib/sketch/solver.ts), which refuses anything that would leave the sketch
 * unsolved, so the draft is always a valid sketch. "סיים סקיצה" writes it to
 * the document as one undoable step; "בטל סקיצה" discards it.
 *
 * Desktop only for drawing: on a small screen the canvas is a viewer and the
 * lists (dimension values, constraint removal) are the only controls.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { newId, primaryMaterialSlotId, identityTransform, type DesignLayer } from "@/types/design";
import { resolveParameters } from "@/lib/geometry/expression";
import { useEditor } from "@/components/editor/store";
import { addArc, addCircle, addLine, addPoint, addRectangle, type PointSpec } from "@/lib/sketch/build";
import { makeConstraint, orderRefs } from "@/lib/sketch/constraints";
import { dimensionBindingPath, editDimension, pruneDimensionBindings } from "@/lib/sketch/dimensionEdit";
import { parseFieldText } from "@/lib/sketch/fieldExpression";
import { PLANE_NAMES_HE, SKETCH_PLANES } from "@/lib/sketch/plane";
import { extractProfile } from "@/lib/sketch/profile";
import { isConstraintSketchLayer, type ConstraintSketchLayer } from "@/lib/sketch/sketchLayer";
import { addConstraint, analyzeSketch, describeOwners, movePoint, removeConstraint, removeEntity } from "@/lib/sketch/solver";
import {
  CONSTRAINT_NAMES_HE,
  DIMENSION_KINDS,
  ORIGIN_POINT_ID,
  constraintLabelHe,
  emptySketch,
  entityLabelHe,
  formatNumber,
  isDimensionKind,
  type SkConstraint,
  type SkDimensionKind,
  type SkGeometricKind,
  type SketchData,
  type SketchPlane,
} from "@/lib/sketch/types";
import { SketchCanvas, fitSketchView, type SketchTool, type SketchView } from "./SketchCanvas";
import { closeSketchMode, type SketchSession } from "./sketchModeStore";
import { DesktopOnlyLine, ExpressionField, Notice, primaryButton, smallButton, useIsDesktop } from "./ui";

interface Draft {
  sketch: SketchData;
  bindings: Record<string, string>;
  plane: SketchPlane;
  planeOffsetMm: number;
}

interface NoticeState {
  tone: "error" | "warn" | "info" | "ok";
  text: string;
  /** Entities / points of the constraints a refused constraint fights. */
  conflictRefs?: string[];
}

interface DimensionEditor {
  /** Existing dimension being edited, or null for a new one. */
  constraintId: string | null;
  refs: string[];
  kinds: SkDimensionKind[];
  kind: SkDimensionKind;
  text: string;
}

const DRAW_TOOLS: { tool: SketchTool; labelHe: string; key: string; hintHe: string }[] = [
  { tool: "select", labelHe: "בחירה", key: "Esc", hintHe: "הקליקו על ישות או נקודה כדי לבחור; גררו נקודה כחולה כדי להזיז" },
  { tool: "line", labelHe: "קו", key: "L", hintHe: "הקליקו נקודת התחלה ונקודת סיום; ההקלקה הבאה ממשיכה את השרשרת" },
  { tool: "arc", labelHe: "קשת", key: "A", hintHe: "מרכז, נקודת התחלה, נקודת סיום (נגד כיוון השעון)" },
  { tool: "circle", labelHe: "מעגל", key: "C", hintHe: "מרכז, ואז נקודה על ההיקף" },
  { tool: "rect", labelHe: "מלבן", key: "R", hintHe: "שתי פינות נגדיות" },
  { tool: "point", labelHe: "נקודה", key: "P", hintHe: "הקלקה אחת" },
];

const GEOMETRIC_KINDS: { kind: SkGeometricKind; testId: string }[] = [
  { kind: "horizontal", testId: "horizontal" },
  { kind: "vertical", testId: "vertical" },
  { kind: "parallel", testId: "parallel" },
  { kind: "perpendicular", testId: "perpendicular" },
  { kind: "tangent", testId: "tangent" },
  { kind: "equal", testId: "equal" },
  { kind: "pointOn", testId: "point-on" },
  { kind: "coincident", testId: "coincident" },
  { kind: "concentric", testId: "concentric" },
  { kind: "midpoint", testId: "midpoint" },
  { kind: "symmetric", testId: "symmetric" },
  { kind: "collinear", testId: "collinear" },
  { kind: "fix", testId: "fix" },
];

/** Positions are rounded to this when clicked, so drawn sizes are clean numbers. */
const CLICK_ROUNDING_MM = 0.1;

function roundClick(value: number): number {
  return Math.round(value / CLICK_ROUNDING_MM) * CLICK_ROUNDING_MM;
}

function statusText(entityCount: number, dof: number, fullyDefined: boolean): string {
  if (entityCount === 0) return "הסקיצה ריקה: בחרו כלי ציור והקליקו על המשטח.";
  if (fullyDefined) return "מוגדרת במלואה ✓";
  if (dof === 1) return "חסרה מידה או אילוץ אחד (דרגת חופש אחת)";
  return `חסרות ${dof} מידות או אילוצים (${dof} דרגות חופש)`;
}

function nextSketchName(layers: readonly DesignLayer[]): string {
  const count = layers.filter((l) => isConstraintSketchLayer(l)).length;
  return `סקיצה ${count + 1}`;
}

export function SketchWorkspace({ session }: { session: SketchSession }) {
  const { document: doc, dispatch } = useEditor();
  const isDesktop = useIsDesktop();
  const existing = useMemo(() => {
    const layer = session.layerId ? doc.layers.find((l) => l.id === session.layerId) : undefined;
    return layer && isConstraintSketchLayer(layer) ? (layer as ConstraintSketchLayer) : null;
    // The draft is taken once, when the mode opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.key]);

  const [draft, setDraft] = useState<Draft>(() => ({
    sketch: existing?.sketch ?? emptySketch(),
    bindings: existing?.bindings ?? {},
    plane: existing?.plane ?? "xy",
    planeOffsetMm: existing?.planeOffsetMm ?? 0,
  }));
  const [past, setPast] = useState<Draft[]>([]);
  /** Undone steps, newest last; any new step empties it. */
  const [future, setFuture] = useState<Draft[]>([]);
  const [planeChosen, setPlaneChosen] = useState(existing !== null);
  const [tool, setTool] = useState<SketchTool>("select");
  const [pending, setPending] = useState<PointSpec[]>([]);
  const [selection, setSelection] = useState<string[]>([]);
  const [notice, setNotice] = useState<NoticeState | null>(null);
  const [highlight, setHighlight] = useState<string[]>([]);
  const [dimensionEditor, setDimensionEditor] = useState<DimensionEditor | null>(null);
  const [view, setView] = useState<SketchView>(() => fitSketchView(existing?.sketch ?? emptySketch()));
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [coords, setCoords] = useState("");

  const sketch = draft.sketch;
  const parameters = useMemo(() => resolveParameters(doc.parameters ?? []).values, [doc.parameters]);
  const analysis = useMemo(() => analyzeSketch(sketch), [sketch]);
  const profile = useMemo(() => extractProfile(sketch), [sketch]);
  const dimensions = sketch.constraints.filter((c) => isDimensionKind(c.kind));
  const geometric = sketch.constraints.filter((c) => !isDimensionKind(c.kind));
  const boundDimensionIds = useMemo(
    () => new Set(sketch.constraints.filter((c) => draft.bindings[dimensionBindingPath(c.id)]?.trim()).map((c) => c.id)),
    [sketch.constraints, draft.bindings]
  );

  const positionOf = (spec: PointSpec): [number, number] => {
    if (typeof spec !== "string") return spec;
    if (spec === ORIGIN_POINT_ID) return [0, 0];
    const point = sketch.points.find((p) => p.id === spec);
    return point ? [point.x, point.y] : [0, 0];
  };

  const commit = (next: Draft) => {
    setPast((p) => [...p.slice(-99), draft]);
    setFuture([]);
    setDraft(next);
  };
  const commitSketch = (next: SketchData) => commit({ ...draft, sketch: next });

  const undo = () => {
    const previous = past[past.length - 1];
    if (!previous) return;
    setPast(past.slice(0, -1));
    setFuture((f) => [...f, draft]);
    setDraft(previous);
    setPending([]);
    setSelection([]);
    setNotice(null);
    setHighlight([]);
  };

  const redo = () => {
    const next = future[future.length - 1];
    if (!next) return;
    setFuture(future.slice(0, -1));
    setPast((p) => [...p.slice(-99), draft]);
    setDraft(next);
    setPending([]);
    setSelection([]);
    setNotice(null);
    setHighlight([]);
  };

  const chooseTool = (next: SketchTool) => {
    setTool(next);
    setPending([]);
    setDimensionEditor(null);
    if (next !== "select" && next !== "dim") setSelection([]);
  };

  // ---- constraints -----------------------------------------------------------

  const refuse = (messageHe: string, conflictsWith: string[]) => {
    const refs = new Set<string>();
    for (const owner of conflictsWith) {
      if (owner.startsWith("arc:")) refs.add(owner.slice(4));
      for (const ref of sketch.constraints.find((c) => c.id === owner)?.refs ?? []) refs.add(ref);
    }
    setHighlight([]);
    setNotice({ tone: "error", text: messageHe, conflictRefs: [...refs] });
  };

  /** Try to add a constraint; returns true when it was accepted. */
  const applyConstraint = (base: Draft, constraint: SkConstraint, expression: string | null): boolean => {
    const result = addConstraint(base.sketch, constraint);
    if (!result.ok) {
      refuse(result.messageHe, result.conflictsWith);
      return false;
    }
    const bindings = { ...base.bindings };
    if (expression) bindings[dimensionBindingPath(constraint.id)] = expression;
    commit({ ...base, sketch: result.sketch, bindings });
    setNotice(null);
    setHighlight([]);
    return true;
  };

  const handleGeometric = (kind: SkGeometricKind) => {
    const made = makeConstraint(sketch, kind, selection);
    if (!made.ok) {
      setNotice({ tone: "warn", text: made.messageHe });
      return;
    }
    if (applyConstraint(draft, made.constraint, null)) setSelection([]);
  };

  // ---- dimensions ------------------------------------------------------------

  const openDimensionEditor = (refs: string[]) => {
    const kinds = DIMENSION_KINDS.filter((kind) => orderRefs(sketch, kind, refs) !== null);
    if (kinds.length === 0) {
      setNotice({ tone: "warn", text: "לא ניתן לתת מידה לבחירה הזו. בחרו קו, מעגל, קשת, שתי נקודות, נקודה וקו, או שני קווים (זווית)." });
      return;
    }
    const first = sketch.entities.find((e) => e.id === refs[0]);
    const preferred: SkDimensionKind =
      refs.length === 1 && first?.kind === "circle" ? "diameter" : refs.length === 1 && first?.kind === "arc" ? "radius" : kinds[0];
    const kind = kinds.includes(preferred) ? preferred : kinds[0];
    setDimensionEditor({ constraintId: null, refs, kinds, kind, text: measuredText(kind, refs) });
    setNotice(null);
  };

  const measuredText = (kind: SkDimensionKind, refs: string[]): string => {
    const made = makeConstraint(sketch, kind, refs);
    return made.ok ? formatNumber(made.constraint.value ?? 0) : "";
  };

  const openExistingDimension = (constraintId: string) => {
    const constraint = sketch.constraints.find((c) => c.id === constraintId);
    if (!constraint || !isDimensionKind(constraint.kind)) return;
    const expression = draft.bindings[dimensionBindingPath(constraintId)];
    setDimensionEditor({
      constraintId,
      refs: constraint.refs,
      kinds: [constraint.kind],
      kind: constraint.kind,
      text: expression?.trim() ? expression : formatNumber(constraint.value ?? 0),
    });
  };

  /** Change a dimension that already exists. Returns a refusal message or null. */
  const changeExistingDimension = (constraintId: string, text: string): string | null => {
    const result = editDimension(draft, constraintId, text, parameters);
    if (!result.ok) {
      setNotice({ tone: "warn", text: result.messageHe });
      return result.messageHe;
    }
    commit({ ...draft, sketch: result.sketch, bindings: result.bindings });
    setNotice(null);
    return null;
  };

  const submitDimensionEditor = () => {
    const editor = dimensionEditor;
    if (!editor) return;
    if (editor.constraintId) {
      if (changeExistingDimension(editor.constraintId, editor.text) === null) setDimensionEditor(null);
      return;
    }
    const parsed = parseFieldText(editor.text, parameters);
    if (!parsed.ok) {
      setNotice({ tone: "warn", text: parsed.messageHe });
      return;
    }
    // Created at its measured value (always consistent with the geometry it
    // is drawn on), then driven to the typed one, so the sketch walks there
    // on its own branch.
    const made = makeConstraint(sketch, editor.kind, editor.refs);
    if (!made.ok) {
      setNotice({ tone: "warn", text: made.messageHe });
      return;
    }
    const added = addConstraint(sketch, made.constraint);
    if (!added.ok) {
      // Refused as redundant at the measured value: what is there already
      // fixes this size, so any OTHER value typed here contradicts it.
      const measured = made.constraint.value ?? 0;
      const contradicts = added.reason === "redundant" && Math.abs(parsed.value - measured) > 1e-9;
      refuse(
        contradicts
          ? `המידה לא נוספה: הערך ${formatNumber(parsed.value)} סותר את ${describeOwners(sketch, added.conflictsWith)}, שכבר קובעים כאן ${formatNumber(measured)}.`
          : added.messageHe,
        added.conflictsWith
      );
      return;
    }
    const withValue = editDimension({ sketch: added.sketch, bindings: draft.bindings }, made.constraint.id, editor.text, parameters);
    if (!withValue.ok) {
      setNotice({ tone: "warn", text: `המידה לא נוספה. ${withValue.messageHe}` });
      return;
    }
    commit({ ...draft, sketch: withValue.sketch, bindings: withValue.bindings });
    setDimensionEditor(null);
    setSelection([]);
    setNotice(null);
    setHighlight([]);
  };

  // ---- drawing ---------------------------------------------------------------

  const handleCanvasPoint = (position: [number, number], snappedPointId: string | null) => {
    const spec: PointSpec = snappedPointId ?? [roundClick(position[0]), roundClick(position[1])];
    const at = positionOf(spec);
    setNotice(null);
    switch (tool) {
      case "point": {
        if (typeof spec === "string") return;
        commitSketch(addPoint(sketch, spec).sketch);
        return;
      }
      case "line": {
        if (pending.length === 0) {
          setPending([spec]);
          return;
        }
        const start = positionOf(pending[0]);
        if (Math.hypot(at[0] - start[0], at[1] - start[1]) < 1e-9) return;
        const line = addLine(sketch, pending[0], spec);
        commitSketch(line.sketch);
        // Landing on an existing point closes the chain; otherwise continue it.
        setPending(typeof spec === "string" ? [] : [line.b]);
        return;
      }
      case "circle": {
        if (pending.length === 0) {
          setPending([spec]);
          return;
        }
        const centre = positionOf(pending[0]);
        const radius = Math.hypot(at[0] - centre[0], at[1] - centre[1]);
        if (radius < 1e-6) return;
        commitSketch(addCircle(sketch, pending[0], roundClick(radius) || radius).sketch);
        setPending([]);
        return;
      }
      case "arc": {
        if (pending.length < 2) {
          setPending([...pending, spec]);
          return;
        }
        commitSketch(addArc(sketch, pending[0], pending[1], spec).sketch);
        setPending([]);
        return;
      }
      case "rect": {
        if (pending.length === 0) {
          setPending([spec]);
          return;
        }
        const corner = positionOf(pending[0]);
        if (Math.abs(at[0] - corner[0]) < 1e-6 || Math.abs(at[1] - corner[1]) < 1e-6) return;
        const rectangle = addRectangle(sketch, corner, at);
        let next = rectangle.sketch;
        // A corner placed on an existing point is tied to it.
        for (const anchor of [pending[0], spec]) {
          if (typeof anchor !== "string") continue;
          const anchorAt = positionOf(anchor);
          const cornerId = rectangle.pointIds.find((id) => {
            const p = next.points.find((q) => q.id === id);
            return p && Math.hypot(p.x - anchorAt[0], p.y - anchorAt[1]) < 1e-9;
          });
          const made = cornerId ? makeConstraint(next, "coincident", [cornerId, anchor]) : null;
          const added = made?.ok ? addConstraint(next, made.constraint) : null;
          if (added?.ok) next = added.sketch;
        }
        commitSketch(next);
        setPending([]);
        return;
      }
      default:
        return;
    }
  };

  const handleCoords = () => {
    const match = coords.trim().match(/^(@?)\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/);
    if (!match) {
      setNotice({ tone: "warn", text: 'קואורדינטות נכתבות כ־"x,y" או יחסית לנקודה הקודמת כ־"@dx,dy".' });
      return;
    }
    if (tool === "select" || tool === "dim") {
      setNotice({ tone: "warn", text: "בחרו קודם כלי ציור (קו, קשת, מעגל, מלבן או נקודה)." });
      return;
    }
    let x = Number(match[2]);
    let y = Number(match[3]);
    if (match[1] === "@") {
      const base = pending.length > 0 ? positionOf(pending[pending.length - 1]) : [0, 0];
      x += base[0];
      y += base[1];
    }
    const near = [...sketch.points, { id: ORIGIN_POINT_ID, x: 0, y: 0 }].find((p) => Math.hypot(p.x - x, p.y - y) < 1e-6);
    handleCanvasPoint([x, y], near?.id ?? null);
    setCoords("");
  };

  const handlePick = (id: string, additive: boolean) => {
    if (tool === "dim") {
      // Dimension tool: one click dimensions an entity on its own.
      openDimensionEditor([id]);
      setSelection([id]);
      return;
    }
    setSelection((current) => {
      if (current.includes(id)) return current.filter((s) => s !== id);
      // Constraints need several picks, so a click always adds; Esc clears.
      return additive || current.length < 3 ? [...current, id] : [id];
    });
  };

  const deleteSelection = () => {
    let next = sketch;
    for (const id of selection) {
      if (next.entities.some((e) => e.id === id)) next = removeEntity(next, id);
    }
    if (next === sketch) return;
    commit({ ...draft, sketch: next, bindings: pruneDimensionBindings({ sketch: next, bindings: draft.bindings }) });
    setSelection([]);
  };

  const toggleConstruction = () => {
    const ids = new Set(selection);
    commitSketch({
      ...sketch,
      entities: sketch.entities.map((e) => (ids.has(e.id) ? { ...e, construction: !e.construction } : e)),
    });
  };

  // ---- finish / cancel -------------------------------------------------------

  const finish = () => {
    const bindings = pruneDimensionBindings(draft);
    if (existing && doc.layers.some((l) => l.id === existing.id)) {
      dispatch({
        type: "layer/update",
        layerId: existing.id,
        patch: { sketch: draft.sketch, bindings, plane: draft.plane, planeOffsetMm: draft.planeOffsetMm } as Partial<DesignLayer>,
        labelHe: "עריכת סקיצה",
      });
    } else {
      const layer: ConstraintSketchLayer = {
        id: newId("layer"),
        type: "csketch",
        name: nextSketchName(doc.layers),
        visible: true,
        locked: false,
        materialSlotId: primaryMaterialSlotId(doc),
        transform: identityTransform(),
        previewOpacity: 1,
        bindings,
        plane: draft.plane,
        planeOffsetMm: draft.planeOffsetMm,
        sketch: draft.sketch,
      };
      dispatch({ type: "document/apply", document: { ...doc, layers: [...doc.layers, layer] }, labelHe: "הוספת סקיצה" });
      dispatch({ type: "ui/select", selection: [layer.id] });
    }
    closeSketchMode();
  };

  const startDimension = () => {
    if (selection.length > 0) openDimensionEditor(selection);
    else {
      chooseTool("dim");
      setNotice({ tone: "info", text: "הקליקו על קו, מעגל או קשת כדי לתת להם מידה. למידה בין שתי ישויות: בחרו את שתיהן ואז ״מידה״." });
    }
  };

  // ---- keyboard --------------------------------------------------------------

  const keyHandlerRef = useRef<(event: KeyboardEvent) => void>(() => undefined);
  useEffect(() => {
    keyHandlerRef.current = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing = target !== null && (target.tagName === "INPUT" || target.tagName === "SELECT" || target.tagName === "TEXTAREA");
      if (typing || !isDesktop || !planeChosen) return;
      const key = event.key.toLowerCase();
      if ((event.ctrlKey || event.metaKey) && (key === "y" || (key === "z" && event.shiftKey))) {
        event.preventDefault();
        redo();
        return;
      }
      if ((event.ctrlKey || event.metaKey) && key === "z") {
        event.preventDefault();
        undo();
        return;
      }
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (key === "escape") {
        if (dimensionEditor) setDimensionEditor(null);
        else if (pending.length > 0) setPending([]);
        else if (tool !== "select") chooseTool("select");
        else setSelection([]);
        return;
      }
      if (key === "delete" || key === "backspace") {
        deleteSelection();
        return;
      }
      const drawTool = DRAW_TOOLS.find((t) => t.key.toLowerCase() === key);
      if (drawTool) chooseTool(drawTool.tool);
      else if (key === "d") startDimension();
    };
  });
  useEffect(() => {
    // The editor's own shortcuts listen on `window`; while sketch mode is
    // open, keys are handled here and stopped at `document`, one step
    // earlier, so Ctrl+Z or Delete never reach the document underneath.
    const onKey = (event: KeyboardEvent) => {
      keyHandlerRef.current(event);
      event.stopPropagation();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  // ---- render ----------------------------------------------------------------

  const title = existing ? `מצב סקיצה — ${existing.name}` : "מצב סקיצה — סקיצה חדשה";
  const pendingPositions = pending.map(positionOf);
  const activeTool = DRAW_TOOLS.find((t) => t.tool === tool);
  const profileLine = profile.ok
    ? "פרופיל סגור ✓"
    : profile.reason === "empty"
      ? null
      : profile.reason === "open"
        ? "הפרופיל פתוח: לא ניתן להוציא ממנו גוף"
        : profile.messageHe;

  return (
    <div
      data-testid="editor-sketch-mode"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      className="fixed inset-0 z-40 flex flex-col bg-white"
    >
      <header className="flex items-center justify-between gap-3 border-b border-slate-200 bg-slate-50 px-4 py-2">
        <h2 className="text-sm font-bold text-slate-800">{title}</h2>
        <span className="text-xs text-slate-500" dir="ltr">
          {PLANE_NAMES_HE[draft.plane]} · {formatNumber(draft.planeOffsetMm)} mm
        </span>
      </header>

      {!planeChosen ? (
        <div className="flex flex-1 items-start justify-center overflow-y-auto p-6">
          <div data-testid="editor-sketch-plane" className="flex w-full max-w-sm flex-col gap-3 rounded-lg border border-slate-200 p-4">
            <p className="text-sm font-bold text-slate-700">על איזה מישור לשרטט?</p>
            <div role="radiogroup" aria-label="מישור הסקיצה" className="flex flex-col gap-1">
              {SKETCH_PLANES.map((plane) => (
                <button
                  key={plane}
                  type="button"
                  role="radio"
                  aria-checked={draft.plane === plane}
                  data-testid={`editor-sketch-plane-${plane}`}
                  className={`rounded-md border px-3 py-2 text-start text-sm ${
                    draft.plane === plane ? "border-blue-500 bg-blue-50 text-blue-800" : "border-slate-300 text-slate-700 hover:bg-slate-50"
                  }`}
                  onClick={() => setDraft({ ...draft, plane })}
                >
                  {PLANE_NAMES_HE[plane]}
                </button>
              ))}
            </div>
            <label className="flex items-center justify-between gap-2 text-sm">
              <span className="text-slate-600">היסט מהמישור</span>
              <span className="flex items-center gap-1">
                <input
                  type="number"
                  dir="ltr"
                  step={1}
                  aria-label="היסט מהמישור"
                  data-testid="editor-sketch-plane-offset"
                  className="w-24 rounded-md border border-slate-300 px-2 py-1 text-end text-sm"
                  value={draft.planeOffsetMm}
                  onChange={(e) => {
                    const value = Number(e.target.value);
                    if (Number.isFinite(value) && Math.abs(value) <= 10000) setDraft({ ...draft, planeOffsetMm: value });
                  }}
                />
                <span className="w-7 text-xs text-slate-400">מ״מ</span>
              </span>
            </label>
            <p className="text-[11px] leading-snug text-slate-400">
              שרטוט על פאה של גוף אינו נתמך: ברשת משולשים אין לפאות מזהה קבוע, ולכן סקיצה נשענת רק על מישורי הייחוס.
            </p>
            <div className="flex gap-2">
              <button type="button" data-testid="editor-sketch-plane-confirm" className={primaryButton} onClick={() => setPlaneChosen(true)}>
                התחל לשרטט
              </button>
              <button type="button" className={smallButton} onClick={closeSketchMode}>
                ביטול
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col-reverse lg:flex-row">
          <aside
            data-testid="editor-sketch-panel"
            className="flex max-h-[58dvh] w-full flex-col gap-3 overflow-y-auto border-t border-slate-200 p-3 lg:max-h-none lg:w-[380px] lg:border-e lg:border-t-0"
          >
            {notice && (
              <Notice tone={notice.tone} testId={notice.tone === "error" ? "editor-sketch-refused" : "editor-sketch-notice"}>
                <p>{notice.text}</p>
                {notice.tone === "error" && <p className="mt-1">הסקיצה נשארה כפי שהייתה.</p>}
                {notice.conflictRefs && notice.conflictRefs.length > 0 && (
                  <button
                    type="button"
                    data-testid="editor-sketch-show-conflict"
                    className={`${smallButton} mt-1.5`}
                    onClick={() => setHighlight(notice.conflictRefs ?? [])}
                  >
                    הצג את המתנגשים
                  </button>
                )}
              </Notice>
            )}

            {isDesktop ? (
              <>
                <div>
                  <p className="mb-1 text-xs font-bold text-slate-500">ציור</p>
                  <div className="flex flex-wrap gap-1">
                    {DRAW_TOOLS.map((t) => (
                      <button
                        key={t.tool}
                        type="button"
                        data-testid={`editor-sketch-tool-${t.tool}`}
                        aria-pressed={tool === t.tool}
                        title={`${t.hintHe} (${t.key})`}
                        className={`${smallButton} ${tool === t.tool ? "border-blue-500 bg-blue-50 text-blue-800" : ""}`}
                        onClick={() => chooseTool(t.tool)}
                      >
                        {t.labelHe} <span className="text-[10px] text-slate-400">{t.key}</span>
                      </button>
                    ))}
                  </div>
                  {activeTool && <p className="mt-1 text-[11px] leading-snug text-slate-500">{activeTool.hintHe}</p>}
                  <form
                    className="mt-1.5 flex items-center gap-1"
                    onSubmit={(e) => {
                      e.preventDefault();
                      handleCoords();
                    }}
                  >
                    <input
                      type="text"
                      dir="ltr"
                      data-testid="editor-sketch-coords"
                      aria-label="הקלדת קואורדינטות לנקודה הבאה"
                      placeholder="x,y  /  @dx,dy"
                      className="min-w-0 flex-1 rounded-md border border-slate-300 px-2 py-1 text-xs"
                      value={coords}
                      onChange={(e) => setCoords(e.target.value)}
                    />
                    <button type="submit" className={smallButton}>
                      הוסף נקודה
                    </button>
                  </form>
                </div>

                <div>
                  <p className="mb-1 text-xs font-bold text-slate-500">מידה ועריכה</p>
                  <div className="flex flex-wrap gap-1">
                    <button
                      type="button"
                      data-testid="editor-sketch-dim"
                      aria-pressed={tool === "dim"}
                      title="מידה לישות הנבחרת, או בין שתי ישויות נבחרות (D)"
                      className={`${smallButton} ${tool === "dim" ? "border-blue-500 bg-blue-50 text-blue-800" : ""}`}
                      onClick={startDimension}
                    >
                      מידה <span className="text-[10px] text-slate-400">D</span>
                    </button>
                    <button
                      type="button"
                      data-testid="editor-sketch-construction"
                      disabled={!selection.some((id) => sketch.entities.some((e) => e.id === id))}
                      title="קו עזר אינו חלק מהפרופיל"
                      className={smallButton}
                      onClick={toggleConstruction}
                    >
                      קו עזר
                    </button>
                    <button
                      type="button"
                      data-testid="editor-sketch-delete"
                      disabled={!selection.some((id) => sketch.entities.some((e) => e.id === id))}
                      className={smallButton}
                      onClick={deleteSelection}
                    >
                      מחק ישות
                    </button>
                    <button type="button" data-testid="editor-sketch-undo" disabled={past.length === 0} className={smallButton} onClick={undo}>
                      בטל צעד
                    </button>
                    <button type="button" data-testid="editor-sketch-redo" disabled={future.length === 0} className={smallButton} onClick={redo} title="Ctrl+Y">
                      בצע שוב
                    </button>
                  </div>
                  <p className="mt-1 text-[11px] text-slate-500" data-testid="editor-sketch-selection">
                    {selection.length === 0
                      ? "לא נבחר דבר."
                      : `נבחרו: ${selection.map((id) => entityLabelHe(sketch, id)).join(", ")}`}
                  </p>
                </div>

                <div>
                  <p className="mb-1 text-xs font-bold text-slate-500">אילוצים</p>
                  <div className="flex flex-wrap gap-1">
                    {GEOMETRIC_KINDS.map(({ kind, testId }) => {
                      const applies = orderRefs(sketch, kind, selection) !== null;
                      return (
                        <button
                          key={kind}
                          type="button"
                          data-testid={`editor-sketch-con-${testId}`}
                          disabled={!applies}
                          title={applies ? CONSTRAINT_NAMES_HE[kind] : "אינו מתאים לישויות שנבחרו"}
                          className={smallButton}
                          onClick={() => handleGeometric(kind)}
                        >
                          {CONSTRAINT_NAMES_HE[kind]}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </>
            ) : (
              <DesktopOnlyLine testId="editor-sketch-desktop-only" what="ציור סקיצה והוספת אילוצים." />
            )}

            <div>
              <p className="mb-1 text-xs font-bold text-slate-500">מידות</p>
              {dimensions.length === 0 ? (
                <p className="text-[11px] text-slate-400">אין מידות עדיין.</p>
              ) : (
                <ul data-testid="editor-sketch-dims-list" className="flex flex-col gap-1">
                  {dimensions.map((constraint, index) => (
                    <li key={constraint.id} className="flex items-start justify-between gap-2 text-xs">
                      <span className="pt-1.5 text-slate-600">
                        {CONSTRAINT_NAMES_HE[constraint.kind]} ({constraint.refs.map((r) => entityLabelHe(sketch, r)).join(", ")})
                      </span>
                      <span className="flex items-start gap-1">
                        <ExpressionField
                          label={`ערך המידה ${index + 1}`}
                          testId={`editor-sketch-dim-${index}`}
                          value={constraint.value ?? 0}
                          expression={draft.bindings[dimensionBindingPath(constraint.id)]}
                          parameters={parameters}
                          unit={constraint.kind === "angle" ? "°" : "מ״מ"}
                          numericOnly={!isDesktop}
                          onCommit={(text) => changeExistingDimension(constraint.id, text)}
                        />
                        <button
                          type="button"
                          aria-label={`מחיקת המידה ${index + 1}`}
                          data-testid={`editor-sketch-dim-remove-${index}`}
                          className={smallButton}
                          onClick={() => {
                            const next = removeConstraint(sketch, constraint.id);
                            commit({ ...draft, sketch: next, bindings: pruneDimensionBindings({ sketch: next, bindings: draft.bindings }) });
                          }}
                        >
                          ✕
                        </button>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div>
              <p className="mb-1 text-xs font-bold text-slate-500">אילוצים בסקיצה</p>
              {geometric.length === 0 ? (
                <p className="text-[11px] text-slate-400">אין אילוצים עדיין.</p>
              ) : (
                <ul data-testid="editor-sketch-cons-list" className="flex flex-col gap-1">
                  {geometric.map((constraint, index) => (
                    <li
                      key={constraint.id}
                      className="flex items-center justify-between gap-2 text-xs text-slate-600"
                      onMouseEnter={() => setHighlight(constraint.refs)}
                      onMouseLeave={() => setHighlight([])}
                    >
                      <span>{constraintLabelHe(sketch, constraint)}</span>
                      <button
                        type="button"
                        aria-label={`מחיקת האילוץ ${constraintLabelHe(sketch, constraint)}`}
                        data-testid={`editor-sketch-con-remove-${index}`}
                        className={smallButton}
                        onClick={() => commitSketch(removeConstraint(sketch, constraint.id))}
                      >
                        ✕
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="mt-auto flex flex-col gap-2 border-t border-slate-200 pt-2">
              <div
                data-testid="editor-sketch-status"
                data-dof={analysis.dof}
                data-profile={profile.ok ? "closed" : profile.reason}
                role="status"
                className={`rounded-md px-2 py-1.5 text-xs font-medium ${
                  analysis.fullyDefined ? "bg-emerald-50 text-emerald-800" : "bg-blue-50 text-blue-800"
                }`}
              >
                <p>{statusText(sketch.entities.length, analysis.dof, analysis.fullyDefined)}</p>
                {profileLine && <p className="mt-0.5 font-normal">{profileLine}</p>}
              </div>
              <p data-testid="editor-sketch-legend" className="text-[11px] leading-snug text-slate-500">
                שחור = מוגדר במלואו · כחול = עדיין חופשי לזוז · אדום מקווקו = מתנגש · אפור מקווקו = קו עזר
              </p>
              {confirmCancel ? (
                <div className="flex items-center gap-2 text-xs text-slate-700">
                  <span>לבטל את השינויים בסקיצה?</span>
                  <button type="button" data-testid="editor-sketch-cancel-confirm" className="rounded-md bg-red-600 px-2 py-1 text-xs text-white" onClick={closeSketchMode}>
                    כן, בטל
                  </button>
                  <button type="button" className={smallButton} onClick={() => setConfirmCancel(false)}>
                    ביטול
                  </button>
                </div>
              ) : (
                <div className="flex gap-2">
                  <button type="button" data-testid="editor-sketch-finish" className={primaryButton} onClick={finish}>
                    סיים סקיצה
                  </button>
                  <button
                    type="button"
                    data-testid="editor-sketch-cancel"
                    className={smallButton}
                    onClick={() => (past.length === 0 ? closeSketchMode() : setConfirmCancel(true))}
                  >
                    בטל סקיצה
                  </button>
                </div>
              )}
            </div>
          </aside>

          <section className="relative h-[42dvh] min-h-0 flex-none lg:h-auto lg:flex-1">
            <SketchCanvas
              sketch={sketch}
              analysis={analysis}
              profile={profile}
              selection={selection}
              highlight={highlight}
              tool={tool}
              pending={pendingPositions}
              interactive={isDesktop}
              view={view}
              boundDimensionIds={boundDimensionIds}
              onViewChange={setView}
              onCanvasPoint={handleCanvasPoint}
              onPick={handlePick}
              onClearSelection={() => setSelection([])}
              onDragStart={() => {
                setPast((p) => [...p.slice(-99), draft]);
                setFuture([]);
              }}
              onDrag={(pointId, x, y) => setDraft((d) => ({ ...d, sketch: movePoint(d.sketch, pointId, x, y) }))}
              onEditDimension={openExistingDimension}
              onEntityDoubleClick={(id) => openDimensionEditor([id])}
              onHoverConstraint={(id) => setHighlight(id ? (sketch.constraints.find((c) => c.id === id)?.refs ?? []) : [])}
            />
            <div className="absolute end-3 top-3 flex gap-1">
              <button type="button" data-testid="editor-sketch-fit" className={smallButton} onClick={() => setView(fitSketchView(sketch))}>
                התאם תצוגה
              </button>
              <button type="button" aria-label="הגדלה" className={smallButton} onClick={() => setView({ ...view, span: Math.max(0.5, view.span / 1.3) })}>
                +
              </button>
              <button type="button" aria-label="הקטנה" className={smallButton} onClick={() => setView({ ...view, span: Math.min(20000, view.span * 1.3) })}>
                −
              </button>
            </div>
            {dimensionEditor && isDesktop && (
              <form
                data-testid="editor-sketch-dim-editor"
                className="absolute start-1/2 top-3 flex -translate-x-1/2 items-center gap-2 rounded-lg border border-violet-300 bg-white px-3 py-2 shadow-lg rtl:translate-x-1/2"
                onSubmit={(e) => {
                  e.preventDefault();
                  submitDimensionEditor();
                }}
              >
                {dimensionEditor.kinds.length > 1 ? (
                  <select
                    aria-label="סוג המידה"
                    data-testid="editor-sketch-dim-kind"
                    className="rounded-md border border-slate-300 px-1 py-1 text-xs"
                    value={dimensionEditor.kind}
                    onChange={(e) => {
                      const kind = e.target.value as SkDimensionKind;
                      setDimensionEditor({ ...dimensionEditor, kind, text: measuredText(kind, dimensionEditor.refs) });
                    }}
                  >
                    {dimensionEditor.kinds.map((kind) => (
                      <option key={kind} value={kind}>
                        {CONSTRAINT_NAMES_HE[kind]}
                      </option>
                    ))}
                  </select>
                ) : (
                  <span className="text-xs text-slate-600">{CONSTRAINT_NAMES_HE[dimensionEditor.kind]}</span>
                )}
                <input
                  type="text"
                  dir="ltr"
                  autoFocus
                  data-testid="editor-sketch-dim-input"
                  aria-label="ערך המידה (מספר או ביטוי)"
                  className="w-28 rounded-md border border-slate-300 px-2 py-1 text-end text-sm outline-none focus:border-violet-500"
                  value={dimensionEditor.text}
                  onFocus={(e) => e.target.select()}
                  onChange={(e) => setDimensionEditor({ ...dimensionEditor, text: e.target.value })}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") setDimensionEditor(null);
                  }}
                />
                <span className="text-xs text-slate-400">{dimensionEditor.kind === "angle" ? "°" : "מ״מ"}</span>
                <button type="submit" data-testid="editor-sketch-dim-apply" className={smallButton}>
                  קבע
                </button>
                <button type="button" className={smallButton} onClick={() => setDimensionEditor(null)}>
                  ✕
                </button>
              </form>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
