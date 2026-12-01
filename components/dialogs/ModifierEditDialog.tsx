"use client";

/**
 * Editing one entry of a layer's modifier stack.
 *
 * Generic over the modifier union: every modifier is a flat record of
 * numbers and short enums, so the dialog reflects over its own fields rather
 * than hard-coding one form per kind. Every field it can show has a Hebrew
 * label, a unit and a range in the table below; a field that is not in the
 * table is not shown at all (never a raw key such as `px`).
 *
 * A numeric field takes a number or an expression over the document's
 * parameters (F-27); the expression is stored in the layer's bindings under
 * `modifiers.<id>.<field>` and re-evaluated on every build.
 */

import { Modal, ModalButton } from "@/components/ui/Modal";
import { ExpressionField } from "@/components/editor/sketch/ui";
import type { Modifier } from "@/lib/geometry/modifiers";
import { MODIFIER_NAMES_HE } from "@/lib/geometry/modifiers";
import { parseFieldText } from "@/lib/sketch/fieldExpression";

interface NumberSpec {
  labelHe: string;
  /** Shown after the field; "" for a pure number. */
  unit: string;
  min: number;
  max: number;
}

const mm = (labelHe: string, min: number, max: number): NumberSpec => ({ labelHe, unit: "מ״מ", min, max });
const plain = (labelHe: string, min: number, max: number): NumberSpec => ({ labelHe, unit: "", min, max });

const NUMBER_FIELDS: Record<string, NumberSpec> = {
  sizeMm: mm("גודל", 0.05, 100),
  wallThicknessMm: mm("עובי דופן", 0.1, 100),
  degrees: { labelHe: "זווית", unit: "°", min: -1080, max: 1080 },
  endScale: plain("קנה מידה בקצה", 0.01, 100),
  center: plain("מרכז (0..1)", 0, 1),
  amount: plain("עוצמה", -1000, 1000),
  falloff: plain("רוחב השפעה", 0, 1000),
  cellSizeMm: mm("גודל תא", 0.5, 200),
  thicknessMm: mm("עובי", 0.1, 100),
  shellThicknessMm: mm("עובי מעטפת", 0, 100),
  targetEdgeMm: mm("אורך צלע", 0.05, 100),
  iterations: plain("מחזורים", 1, 100),
  featureAngleDeg: { labelHe: "זווית מאפיין", unit: "°", min: 0, max: 180 },
  toleranceMm: mm("סבילות", 0.001, 10),
  minSharpAngleDeg: { labelHe: "זווית חדה", unit: "°", min: 0, max: 180 },
  refineEdgeMm: mm("צפיפות", 0.05, 100),
  // Hole wizard.
  customDiameterMm: mm("קוטר (לגודל ״קוטר אחר״)", 0.5, 100),
  depthMm: mm("עומק החור (0 = דרך הכול)", 0, 500),
  insertDiameterMm: mm("קוטר החור לתותב", 0.5, 60),
  insertLengthMm: mm("אורך התותב", 0.5, 60),
  allowanceMm: mm("תוספת לקוטר (התכווצות בהדפסה)", 0, 1),
  u: mm("הזזה X על הפאה", -1000, 1000),
  v: mm("הזזה Y על הפאה", -1000, 1000),
  // Edge chamfer and rib.
  distanceMm: mm("מרחק השיפוע", 0.2, 50),
  heightMm: mm("גובה", 1, 200),
  // The picked point(s), in the layer's own coordinates.
  px: mm("נקודה על הפאה · X", -10000, 10000),
  py: mm("נקודה על הפאה · Y", -10000, 10000),
  pz: mm("נקודה על הפאה · Z", -10000, 10000),
  ax: mm("נקודה ראשונה · X", -10000, 10000),
  ay: mm("נקודה ראשונה · Y", -10000, 10000),
  az: mm("נקודה ראשונה · Z", -10000, 10000),
  bx: mm("נקודה שנייה · X", -10000, 10000),
  by: mm("נקודה שנייה · Y", -10000, 10000),
  bz: mm("נקודה שנייה · Z", -10000, 10000),
};

/**
 * Fields that are stored but not edited by hand: the direction of the picked
 * face. Changing one number of a unit normal makes a face that does not
 * exist; the face is re-picked with the tool instead.
 */
const HIDDEN_FIELDS = new Set(["nx", "ny", "nz"]);

const ENUM_FIELDS: Record<string, { labelHe: string; options: { value: string; labelHe: string }[] }> = {
  style: {
    labelHe: "סוג",
    options: [
      { value: "fillet", labelHe: "עיגול" },
      { value: "chamfer", labelHe: "שיפוע" },
    ],
  },
  scope: {
    labelHe: "אילו קצוות",
    options: [
      { value: "convex", labelHe: "חיצוניים" },
      { value: "concave", labelHe: "פנימיים" },
      { value: "both", labelHe: "כולם" },
    ],
  },
  axis: { labelHe: "ציר", options: ["x", "y", "z"].map((value) => ({ value, labelHe: value.toUpperCase() })) },
  towards: { labelHe: "כיוון", options: ["x", "y", "z"].map((value) => ({ value, labelHe: value.toUpperCase() })) },
  opening: {
    labelHe: "הפאה הפתוחה",
    options: [
      { value: "top", labelHe: "למעלה" },
      { value: "bottom", labelHe: "למטה" },
      { value: "front", labelHe: "קדימה" },
      { value: "back", labelHe: "אחורה" },
      { value: "left", labelHe: "שמאל" },
      { value: "right", labelHe: "ימין" },
      { value: "none", labelHe: "בלי פתח (חלל סגור)" },
    ],
  },
  latticeKind: {
    labelHe: "סוג סריג",
    options: [
      { value: "gyroid", labelHe: "ג׳ירואיד" },
      { value: "schwarzP", labelHe: "שוורץ P" },
      { value: "honeycomb", labelHe: "חלת דבש" },
    ],
  },
  holeType: {
    labelHe: "סוג החור",
    options: [
      { value: "through", labelHe: "עובר" },
      { value: "blind", labelHe: "עיוור (עומק קבוע)" },
      { value: "counterbore", labelHe: "עם שקע לראש בורג" },
      { value: "countersink", labelHe: "עם קונוס 90°" },
      { value: "insert", labelHe: "לתותב חום" },
    ],
  },
  size: {
    labelHe: "גודל",
    options: [
      ...["M2", "M2.5", "M3", "M4", "M5", "M6", "M8"].map((value) => ({ value, labelHe: value })),
      { value: "custom", labelHe: "קוטר אחר" },
    ],
  },
};

export function ModifierEditDialog({
  modifier,
  bindings,
  parameters,
  onClose,
  onChange,
}: {
  modifier: Modifier | null;
  /** The layer's expression bindings (path -> expression). */
  bindings?: Record<string, string>;
  parameters?: ReadonlyMap<string, number>;
  onClose: () => void;
  /** `bindings` is given only when an expression was set or cleared. */
  onChange: (next: Modifier, bindings?: Record<string, string>) => void;
}) {
  if (!modifier) return null;
  const entries = Object.entries(modifier).filter(
    ([key]) => key !== "id" && key !== "kind" && key !== "enabled" && !HIDDEN_FIELDS.has(key)
  );
  const table = parameters ?? new Map<string, number>();
  const hasPick = Object.keys(modifier).some((key) => HIDDEN_FIELDS.has(key));

  return (
    <Modal
      title={`עריכת ${MODIFIER_NAMES_HE[modifier.kind]}`}
      open
      onClose={onClose}
      footer={<ModalButton variant="primary" onClick={onClose}>סגור</ModalButton>}
    >
      <div className="flex flex-col gap-3" data-testid="editor-modifier-edit">
        {entries.map(([key, value]) => {
          const choice = ENUM_FIELDS[key];
          if (choice && typeof value === "string") {
            return (
              <label key={key} className="flex items-center justify-between gap-2 text-sm">
                <span className="text-slate-600">{choice.labelHe}</span>
                <select
                  className="rounded-md border border-slate-300 bg-white px-2 py-1 text-base lg:text-sm"
                  data-testid={`editor-modifier-field-${key}`}
                  value={value}
                  onChange={(e) => onChange({ ...modifier, [key]: e.target.value } as Modifier)}
                >
                  {choice.options.map((option) => (
                    <option key={option.value} value={option.value}>
                      {option.labelHe}
                    </option>
                  ))}
                </select>
              </label>
            );
          }
          const spec = NUMBER_FIELDS[key];
          if (!spec || typeof value !== "number") return null;
          const path = `modifiers.${modifier.id}.${key}`;
          return (
            <div key={key} className="flex items-start justify-between gap-2 text-sm">
              <span className="pt-1 text-slate-600">{spec.labelHe}</span>
              <ExpressionField
                label={spec.labelHe}
                testId={`editor-modifier-field-${key}`}
                value={value}
                expression={bindings?.[path]}
                parameters={table}
                unit={spec.unit}
                onCommit={(text) => {
                  const parsed = parseFieldText(text, table);
                  if (!parsed.ok) return parsed.messageHe;
                  if (parsed.value < spec.min || parsed.value > spec.max) {
                    return `הערך חייב להיות בין ${spec.min} ל־${spec.max}${spec.unit ? ` ${spec.unit}` : ""}.`;
                  }
                  const nextBindings = { ...(bindings ?? {}) };
                  if (parsed.expression) nextBindings[path] = parsed.expression;
                  else delete nextBindings[path];
                  const bindingsChanged = (bindings?.[path] ?? null) !== (parsed.expression ?? null);
                  onChange({ ...modifier, [key]: parsed.value } as Modifier, bindingsChanged ? nextBindings : undefined);
                  return null;
                }}
              />
            </div>
          );
        })}
        {hasPick && (
          <p className="text-[11px] leading-snug text-slate-500" data-testid="editor-modifier-pick-note">
            הנקודות נמדדות במערכת הצירים של השכבה. כיוון הפאה נשמר עם הבחירה ואינו נערך כאן: כדי להעביר את הפעולה לפאה אחרת, הסירו אותה והוסיפו אותה מחדש בכלי.
          </p>
        )}
        <p className="text-[11px] leading-snug text-slate-400">
          שדה מספרי מקבל גם ביטוי עם פרמטרים, למשל <span dir="ltr">width / 2</span>. השינוי מחושב מחדש מהגוף המקורי — לא נערמות פעולות זו על זו, ואפשר
          לחזור ולשנות כל פרמטר בכל שלב.
        </p>
      </div>
    </Modal>
  );
}
