"use client";

/**
 * The parts table of the nesting module.
 *
 * Laid out from what the operator actually does with it, most often first:
 *
 *  1. RECOGNISE the part — a shaded thumbnail and a file name on one line,
 *     shortened from the middle so the revision and extension survive.
 *  2. Set HOW MANY — the one field touched on every row, so it gets a
 *     stepper with a typing field that does not fight back.
 *  3. Occasionally constrain orientation, raise a priority, mark a part
 *     mandatory.
 *  4. Rarely: an order reference, "same orientation for every copy".
 *     Those live behind a per-row "more" toggle instead of taking two
 *     columns from every row.
 *
 * Units are shown only where they matter: next to the dimensions, quiet when
 * the file was millimetres, amber — with a one-click confirmation — when the
 * unit was guessed. A guessed unit is the riskiest silent assumption in the
 * whole flow: wrong, it prints a part 25 times off.
 *
 * On a narrow screen the SAME markup re-flows into a list of cards (every
 * `max-lg:` class below): a row becomes a card with the picture, the full
 * name, the size and the quantity stepper; orientation, priority and
 * "mandatory" fold behind the card's options line, which states their
 * current values, so nothing is hidden silently. Tapping the picture asks
 * the parent for the large preview that hovering gives on a desktop.
 */

import { Fragment, useMemo, useState } from "react";
import { HE } from "@/lib/mjf/hebrew";
import { middleEllipsis, renderThumbnail } from "@/lib/mjf/thumbnail";
import { UNIT_LABEL_HE, type LengthUnit } from "@/lib/mjf/units";
import { partColor } from "@/lib/nesting/report";
import type { OrientationMode } from "@/lib/nesting/types";
import { QuantityStepper } from "./ModuleShell";
import { ORIENTATION_OPTIONS, derive, dims, type PoolPart } from "./nestPool";

export interface NestPartsTableProps {
  pool: PoolPart[];
  /** Read-only while a nesting run is in progress. */
  locked?: boolean;
  /** Parts whose largest dimension is below this are "tiny", mm. */
  tinyBelowMm: number;
  onUpdate: (id: string, patch: Partial<PoolPart>) => void;
  onUnitChange: (part: PoolPart, unit: LengthUnit) => void;
  onConfirmUnits: (ids: string[]) => void;
  onRemove: (id: string) => void;
  onOpenInPrep: (part: PoolPart) => void;
  onRetryCheck: (part: PoolPart) => void;
  onSetQuantities: (ids: string[], quantity: number) => void;
  /** The row under the pointer or holding focus, for the larger preview. */
  onPreview?: (id: string) => void;
  previewId?: string | null;
  /** The picture of a part was pressed: show it large (narrow screens). */
  onInspect?: (id: string) => void;
}

type SortMode = "loaded" | "order" | "size" | "problems";

/** Shaded preview image of a part; a neutral box until it can be drawn. */
export function PartThumb({ part, colorIndex, size }: { part: PoolPart; colorIndex: number; size: number }) {
  const display = derive(part).display;
  const url = useMemo(() => renderThumbnail(display, size, partColor(colorIndex)), [display, size, colorIndex]);
  return url ? (
    // A data URL drawn on a canvas: next/image has nothing to optimise here.
    <img src={url} width={size} height={size} alt="" className="block" draggable={false} />
  ) : (
    <span className="block rounded bg-slate-100" style={{ width: size, height: size }} />
  );
}

/**
 * A file name on one line that gives up its MIDDLE when space runs out.
 * The head shrinks with an ellipsis; the tail (revision, extension) never
 * does. Done with layout rather than character counting, so it adapts to
 * whatever width the column really has.
 */
function PartName({ name }: { name: string }) {
  const long = middleEllipsis(name, 60);
  // A Hebrew name cut in two inside a left-to-right line has its words
  // reordered; it stays whole, reads right to left and gives up its end.
  if (/[\u0590-\u05FF]/.test(name)) {
    return (
      <p className="min-w-0 truncate text-right font-medium text-slate-800 max-lg:line-clamp-2 max-lg:whitespace-normal max-lg:break-all" dir="rtl" title={name} data-testid="nest-row-name">
        {long}
      </p>
    );
  }
  const tailLength = Math.min(11, Math.max(0, long.length - 6));
  const head = long.slice(0, long.length - tailLength);
  const tail = long.slice(long.length - tailLength);
  return (
    <p className="flex min-w-0 justify-end font-medium text-slate-800 max-lg:line-clamp-2 max-lg:break-all max-lg:text-right" dir="ltr" title={name} data-testid="nest-row-name">
      <span className="min-w-0 truncate max-lg:whitespace-normal">{head}</span>
      <span className="flex-none whitespace-pre max-lg:whitespace-normal">{tail}</span>
    </p>
  );
}

const problemCount = (p: PoolPart): number => (typeof p.check === "object" ? p.check.errors * 100 + p.check.warns : 0);

function CheckPill({ part, onOpen, onRetry }: { part: PoolPart; onOpen: () => void; onRetry: () => void }) {
  const base = "inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-medium max-lg:min-h-11 max-lg:px-3.5 max-lg:text-sm";
  if (part.check === "pending") return <span className={`${base} bg-slate-100 text-slate-500`}>בבדיקה…</span>;
  if (part.check === "failed") {
    return (
      <button type="button" onClick={onRetry} title="הבדיקה נכשלה. לחצו כדי לנסות שוב" className={`${base} bg-slate-100 text-slate-600 underline hover:bg-slate-200`}>
        נסו שוב
      </button>
    );
  }
  // The pill says WHAT was found on hover, and opens the findings on click.
  const titles = (part.check.findings ?? []).map((f) => f.titleHe).join(" · ");
  const title = `${titles ? titles + ". " : ""}לחצו לצפייה בבעיות ולתיקון`;
  if (part.check.errors > 0) {
    return (
      <button type="button" onClick={onOpen} title={title} className={`${base} bg-red-100 text-red-800 hover:bg-red-200`}>
        <span className="h-1.5 w-1.5 rounded-full bg-red-600" aria-hidden />
        {part.check.errors === 1 ? "בעיה חוסמת" : `${part.check.errors} חוסמות`}
      </button>
    );
  }
  if (part.check.warns > 0) {
    return (
      <button type="button" onClick={onOpen} title={title} className={`${base} bg-amber-100 text-amber-900 hover:bg-amber-200`}>
        <span className="h-1.5 w-1.5 rounded-full bg-amber-500" aria-hidden />
        {HE.notes(part.check.warns)}
      </button>
    );
  }
  return (
    <span className={`${base} bg-emerald-100 text-emerald-800`}>
      <span className="h-1.5 w-1.5 rounded-full bg-emerald-600" aria-hidden />
      תקין
    </span>
  );
}

const selectClass =
  "w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-200 disabled:bg-slate-50 disabled:text-slate-400 max-lg:min-h-11";
const fieldClass =
  "rounded-md border border-slate-300 px-2 py-1.5 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-200 max-lg:min-h-11";
/** A caption above a control, for the card form where there is no table head. */
const cardLabel = "mb-1 block text-xs text-slate-500 lg:hidden";
const PRIORITY_LABEL_HE: Record<number, string> = { 5: "דחוף", 4: "גבוהה", 3: "רגילה", 2: "נמוכה", 1: "מילוי" };

export function NestPartsTable(props: NestPartsTableProps) {
  const { pool, locked } = props;
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState("");
  const [problemsOnly, setProblemsOnly] = useState(false);
  const [sort, setSort] = useState<SortMode>("loaded");
  const [bulk, setBulk] = useState(1);
  const [confirmBulk, setConfirmBulk] = useState(false);
  /** Narrow screens: "one quantity for every row" is folded until asked for. */
  const [bulkOpen, setBulkOpen] = useState(false);
  /** Rows whose kit field is showing the "new kit" name box. */
  const [namingKit, setNamingKit] = useState<string | null>(null);
  const [kitDraft, setKitDraft] = useState("");
  const [bulkKit, setBulkKit] = useState<string | null>(null);
  const kitNames = [...new Set(pool.map((p) => p.kit?.trim()).filter((k): k is string => !!k))].sort((a, b) => a.localeCompare(b, "he"));

  if (pool.length === 0) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
        <p className="text-base font-bold text-slate-500">עדיין אין חלקים</p>
        <p className="max-w-sm text-sm text-slate-400">
          גררו קובצי STL לכל מקום במסך. כל קובץ יהפוך לשורה כאן, עם תמונה, מידות, כמות וכיוון הדפסה.
        </p>
      </div>
    );
  }

  const needle = filter.trim().toLowerCase();
  const withProblems = pool.filter((p) => problemCount(p) > 0).length;
  const guessed = pool.filter((p) => p.unitGuessed);
  let rows = pool
    .map((part, index) => ({ part, index }))
    .filter((r) => !needle || r.part.name.toLowerCase().includes(needle) || r.part.orderRef.toLowerCase().includes(needle) || (r.part.kit ?? "").toLowerCase() === needle)
    .filter((r) => !problemsOnly || problemCount(r.part) > 0);
  if (sort === "order") rows = [...rows].sort((a, b) => a.part.orderRef.localeCompare(b.part.orderRef, "he") || a.index - b.index);
  else if (sort === "size") {
    const big = (p: PoolPart): number => {
      const s = derive(p).sizeMm;
      return Math.max(s.x, s.y, s.z);
    };
    rows = [...rows].sort((a, b) => big(b.part) - big(a.part));
  } else if (sort === "problems") rows = [...rows].sort((a, b) => problemCount(b.part) - problemCount(a.part) || a.index - b.index);

  const filtered = rows.length !== pool.length;
  const toggle = (id: string): void =>
    setExpanded((set) => {
      const next = new Set(set);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-slate-200 bg-white px-4 py-2.5 max-lg:px-3">
        <h2 className="text-sm font-bold text-slate-700">חלקים להדפסה</h2>
        {pool.length > 6 && (
          <input
            type="search"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="חיפוש לפי שם או הזמנה"
            aria-label="חיפוש חלק לפי שם או מספר הזמנה"
            className={`w-48 max-lg:w-full ${fieldClass}`}
          />
        )}
        {pool.length > 3 && (
          <label className="flex items-center gap-1.5 text-sm text-slate-600">
            <span>מיון</span>
            <select value={sort} onChange={(e) => setSort(e.target.value as SortMode)} className="rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm max-lg:min-h-11" data-testid="nest-sort">
              <option value="loaded">סדר טעינה</option>
              <option value="order">הזמנה</option>
              <option value="size">גודל</option>
              <option value="problems">בעיות קודם</option>
            </select>
          </label>
        )}
        {withProblems > 0 && (
          <button
            type="button"
            aria-pressed={problemsOnly}
            data-testid="nest-problems-only"
            onClick={() => setProblemsOnly((v) => !v)}
            className={`rounded-full border px-3 py-1 text-xs max-lg:min-h-11 max-lg:px-4 max-lg:text-sm ${problemsOnly ? "border-amber-400 bg-amber-100 text-amber-900" : "border-slate-300 bg-white text-slate-600 hover:bg-slate-50"}`}
          >
            רק חלקים עם בעיות ({withProblems})
          </button>
        )}
        {guessed.length > 0 && !locked && (
          <button
            type="button"
            data-testid="nest-confirm-units"
            onClick={() => props.onConfirmUnits(guessed.map((p) => p.id))}
            className="rounded-full border border-amber-400 bg-amber-50 px-3 py-1 text-xs text-amber-900 hover:bg-amber-100 max-lg:min-h-11 max-lg:px-4 max-lg:text-sm"
          >
            אשר את כל היחידות שזוהו ({guessed.length})
          </button>
        )}
        <button
          type="button"
          aria-expanded={bulkOpen}
          data-testid="nest-bulk-toggle"
          onClick={() => setBulkOpen((v) => !v)}
          className={`ms-auto min-h-11 rounded-md border border-slate-300 px-3 text-sm text-slate-700 lg:hidden ${bulkOpen ? "bg-slate-100" : "bg-white"}`}
        >
          כמות לכולם {bulkOpen ? "▴" : "▾"}
        </button>
        <div className={`ms-auto flex items-center gap-2 text-sm text-slate-600 max-lg:ms-0 max-lg:w-full max-lg:flex-wrap ${bulkOpen ? "" : "max-lg:hidden"}`}>
          <span>כמות</span>
          <QuantityStepper value={bulk} onChange={setBulk} min={0} max={100000} ariaLabel="כמות לשורות המוצגות" testId="nest-bulk-qty" />
          {confirmBulk ? (
            <>
              <button
                type="button"
                data-testid="nest-bulk-confirm"
                onClick={() => {
                  props.onSetQuantities(rows.map((r) => r.part.id), bulk);
                  setConfirmBulk(false);
                }}
                className="rounded-md bg-amber-600 px-3 py-1.5 text-sm font-bold text-white hover:bg-amber-700 max-lg:min-h-11 max-lg:flex-1"
              >
                כן, שנה כמות ב-{rows.length} שורות
              </button>
              <button type="button" onClick={() => setConfirmBulk(false)} className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm hover:bg-slate-50 max-lg:min-h-11">
                ביטול
              </button>
            </>
          ) : (
            <button
              type="button"
              data-testid="nest-bulk-apply"
              disabled={locked || rows.length === 0}
              onClick={() => setConfirmBulk(true)}
              className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm hover:bg-slate-50 disabled:text-slate-300 max-lg:min-h-11 max-lg:flex-1"
            >
              {filtered ? `החל על ${rows.length} השורות המוצגות` : "החל על כל השורות"}
            </button>
          )}
          {bulkKit === null ? (
            <button
              type="button"
              data-testid="nest-bulk-kit"
              disabled={locked || rows.length < 2}
              title="חלקי ערכה מודפסים צמודים, באותה עוגה"
              onClick={() => setBulkKit("")}
              className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm hover:bg-slate-50 disabled:text-slate-300 max-lg:min-h-11 max-lg:flex-1"
            >
              קבץ לערכה
            </button>
          ) : (
            <>
              <input
                className={`w-32 max-lg:min-w-0 max-lg:flex-1 ${fieldClass}`}
                value={bulkKit}
                maxLength={24}
                placeholder="שם הערכה"
                aria-label="שם הערכה לשורות המוצגות"
                data-testid="nest-bulk-kit-name"
                onChange={(e) => setBulkKit(e.target.value)}
              />
              <button
                type="button"
                data-testid="nest-bulk-kit-confirm"
                disabled={!bulkKit.trim()}
                onClick={() => {
                  for (const r of rows) props.onUpdate(r.part.id, { kit: bulkKit.trim() });
                  setBulkKit(null);
                }}
                className="rounded-md bg-violet-600 px-3 py-1.5 text-sm font-bold text-white hover:bg-violet-700 disabled:bg-slate-300 max-lg:min-h-11"
              >
                קבץ {rows.length} שורות
              </button>
              <button type="button" onClick={() => setBulkKit(null)} className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm hover:bg-slate-50 max-lg:min-h-11">
                ביטול
              </button>
            </>
          )}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-auto px-4 pb-6 pt-3 max-lg:overflow-visible max-lg:px-3 max-lg:pt-0">
        <table className="w-full table-fixed border-separate border-spacing-0 text-sm max-lg:block lg:min-w-[820px]" data-testid="nest-table">
          <colgroup className="max-lg:hidden">
            <col />
            <col className="w-[134px]" />
            <col className="w-[150px]" />
            <col className="w-[100px]" />
            <col className="w-[56px]" />
            <col className="w-[112px]" />
            <col className="w-[76px]" />
          </colgroup>
          <thead className="max-lg:hidden">
            <tr className="text-xs text-slate-500">
              {["חלק", "כמות", "כיוון הדפסה", "עדיפות", "חובה", "בדיקה", ""].map((h, i) => (
                <th
                  key={i}
                  scope="col"
                  title={h === "חובה" ? "חייב להיכנס לעוגה הראשונה שיש בה מקום" : undefined}
                  className="sticky top-0 z-10 border-b border-slate-200 bg-slate-100 px-3 py-2 text-start font-medium first:rounded-ss-lg last:rounded-se-lg"
                >
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="max-lg:block">
            {rows.map(({ part: p, index: i }) => {
              const d = derive(p);
              const open = expanded.has(p.id);
              const excluded = p.quantity === 0;
              const active = props.previewId === p.id;
              const tiny = Math.max(d.sizeMm.x, d.sizeMm.y, d.sizeMm.z) < props.tinyBelowMm;
              const cell = `border-b border-slate-200 px-3 py-2 align-middle max-lg:block max-lg:min-w-0 max-lg:border-0 max-lg:bg-transparent max-lg:p-0 ${active ? "bg-blue-50/60" : "bg-white"}`;
              // In a card these three sit behind the options line.
              const folded = open ? "" : "max-lg:hidden";
              const optionsHe = `כיוון: ${ORIENTATION_OPTIONS.find((o) => o.value === p.orientation)?.labelHe ?? ""} · עדיפות: ${PRIORITY_LABEL_HE[p.priority] ?? p.priority}${p.mandatory ? " · חובה" : ""}`;
              const hint = ORIENTATION_OPTIONS.find((o) => o.value === p.orientation)?.hintHe;
              const findings = typeof p.check === "object" ? (p.check.findings ?? []) : [];
              return (
                <Fragment key={p.id}>
                  <tr
                    data-testid="nest-row"
                    className={`max-lg:mt-3 max-lg:grid max-lg:grid-cols-2 max-lg:items-center max-lg:gap-x-3 max-lg:gap-y-2.5 max-lg:border max-lg:border-slate-200 max-lg:bg-white max-lg:p-3 max-lg:shadow-sm ${open ? "max-lg:rounded-t-xl" : "max-lg:rounded-xl"} ${excluded ? "opacity-60" : ""}`}
                    onMouseEnter={() => props.onPreview?.(p.id)}
                    onFocus={() => props.onPreview?.(p.id)}
                  >
                    <td className={`${cell} max-lg:col-span-2`}>
                      <div className="flex items-center gap-3 max-lg:items-start">
                        <button
                          type="button"
                          aria-label={`תצוגה מוגדלת של ${p.name}`}
                          data-testid="nest-row-thumb"
                          onClick={() => {
                            props.onPreview?.(p.id);
                            props.onInspect?.(p.id);
                          }}
                          className="flex-none overflow-hidden rounded-md border border-slate-200 bg-slate-50"
                        >
                          <PartThumb part={p} colorIndex={i} size={56} />
                        </button>
                        <div className="min-w-0 flex-1">
                          <PartName name={p.name} />
                          <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500">
                            <span dir="ltr" className="max-lg:w-full max-lg:text-right max-lg:text-sm" data-testid="nest-row-dims">{dims(d.sizeMm)} mm</span>
                            {p.kit && (
                              <button
                                type="button"
                                data-testid="nest-row-kit-chip"
                                title="הצג רק את חלקי הערכה"
                                onClick={() => setFilter(filter === p.kit ? "" : (p.kit as string))}
                                className="rounded-full border border-violet-300 bg-violet-50 px-2 py-0.5 text-xs text-violet-800 max-lg:min-h-8"
                              >
                                ערכה: {p.kit}
                              </button>
                            )}
                            {p.keepOrientation && (
                              <span className="rounded-full border border-slate-300 bg-slate-50 px-2 py-0.5 text-xs text-slate-700" data-testid="nest-row-orientation-locked">
                                🔒 נעול
                              </span>
                            )}
                            <select
                              aria-label={`יחידות הקובץ של ${p.name}`}
                              title="היחידות שבהן שורטט הקובץ"
                              value={p.unit}
                              disabled={locked}
                              data-testid="nest-row-unit"
                              onChange={(e) => props.onUnitChange(p, e.target.value as LengthUnit)}
                              className={`rounded border px-1 py-0.5 text-xs max-lg:min-h-11 max-lg:max-w-full max-lg:px-2 ${
                                p.unitGuessed ? "border-amber-300 bg-amber-50 text-amber-900" : "border-transparent bg-transparent text-slate-500 hover:border-slate-300 max-lg:border-slate-300 max-lg:bg-white"
                              }`}
                            >
                              {(Object.keys(UNIT_LABEL_HE) as LengthUnit[]).map((u) => (
                                <option key={u} value={u}>
                                  {p.unitGuessed && u === p.unit ? `${UNIT_LABEL_HE[u]} (זוהה, בדקו)` : UNIT_LABEL_HE[u]}
                                </option>
                              ))}
                            </select>
                            {p.unitGuessed && !locked && (
                              <button
                                type="button"
                                data-testid="nest-row-unit-confirm"
                                title="המידות שמוצגות נכונות"
                                onClick={() => props.onConfirmUnits([p.id])}
                                className="rounded border border-amber-300 bg-white px-1.5 py-0.5 text-xs text-amber-900 hover:bg-amber-50 max-lg:min-h-11 max-lg:px-3 max-lg:text-sm"
                              >
                                ✓ נכון
                              </button>
                            )}
                            {tiny && <span className="rounded bg-slate-100 px-1.5 py-0.5 text-slate-600" title="חלק קטן שעלול ללכת לאיבוד בפריקה. אפשר לארוז אותו בכלוב בהגדרות הקינון">זעיר</span>}
                            {p.orderRef && <span className="rounded bg-slate-100 px-1.5 py-0.5 text-slate-600" dir="auto">{p.orderRef}</span>}
                            {excluded && <span className="text-slate-400">כמות 0: לא ייכלל</span>}
                          </p>
                        </div>
                      </div>
                    </td>
                    <td className={`${cell} max-lg:col-start-2 max-lg:row-start-2 max-lg:justify-self-end`}>
                      <QuantityStepper
                        value={p.quantity}
                        min={0}
                        max={100000}
                        ariaLabel={`כמות של ${p.name}`}
                        testId="nest-row-qty"
                        onChange={(quantity) => {
                          if (!locked) props.onUpdate(p.id, { quantity });
                        }}
                      />
                    </td>
                    <td className={`${cell} max-lg:col-start-1 max-lg:row-start-4 max-lg:self-end ${folded}`}>
                      <span className={cardLabel} aria-hidden>כיוון הדפסה</span>
                      <select
                        aria-label={`כיוון הדפסה של ${p.name}`}
                        className={selectClass}
                        title={hint}
                        disabled={locked}
                        value={p.orientation}
                        data-testid="nest-row-orientation"
                        onChange={(e) => props.onUpdate(p.id, { orientation: e.target.value as OrientationMode })}
                      >
                        {ORIENTATION_OPTIONS.map((o) => (
                          <option key={o.value} value={o.value}>
                            {o.labelHe}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td className={`${cell} max-lg:col-start-2 max-lg:row-start-4 max-lg:self-end ${folded}`}>
                      <span className={cardLabel} aria-hidden>עדיפות</span>
                      <select
                        aria-label={`עדיפות של ${p.name}`}
                        className={selectClass}
                        disabled={locked}
                        value={p.priority}
                        onChange={(e) => props.onUpdate(p.id, { priority: Number(e.target.value) })}
                      >
                        <option value={5}>דחוף</option>
                        <option value={4}>גבוהה</option>
                        <option value={3}>רגילה</option>
                        <option value={2}>נמוכה</option>
                        <option value={1} title="ייכנס רק אם נשאר מקום; לא יפתח עוגה נוספת">מילוי</option>
                      </select>
                    </td>
                    <td className={`${cell} text-center max-lg:col-span-2 max-lg:row-start-5 max-lg:text-start ${folded}`}>
                      <label className="max-lg:flex max-lg:min-h-11 max-lg:items-center max-lg:gap-3 lg:contents">
                        <input
                          type="checkbox"
                          className="h-4 w-4 accent-blue-600 max-lg:h-5 max-lg:w-5 max-lg:flex-none"
                          aria-label={`חובה בעוגה הראשונה: ${p.name}`}
                          title="חייב להיכנס לעוגה הראשונה שיש בה מקום"
                          checked={p.mandatory}
                          disabled={locked}
                          data-testid="nest-row-mandatory"
                          onChange={(e) => props.onUpdate(p.id, { mandatory: e.target.checked })}
                        />
                        <span className="text-sm text-slate-700 lg:hidden" aria-hidden>חובה: חייב להיכנס לעוגה הראשונה</span>
                      </label>
                    </td>
                    <td className={`${cell} max-lg:col-start-1 max-lg:row-start-2`} data-testid="nest-row-check">
                      <CheckPill part={p} onOpen={() => props.onOpenInPrep(p)} onRetry={() => props.onRetryCheck(p)} />
                    </td>
                    <td className={`${cell} whitespace-nowrap text-end max-lg:col-span-2 max-lg:row-start-3 max-lg:flex max-lg:items-center max-lg:gap-2`}>
                      <button
                        type="button"
                        aria-expanded={open}
                        aria-label={`אפשרויות נוספות: ${p.name}`}
                        title="אפשרויות נוספות"
                        data-testid="nest-row-more"
                        onClick={() => toggle(p.id)}
                        className={`rounded px-2 py-1 text-slate-500 hover:bg-slate-100 max-lg:flex max-lg:min-h-11 max-lg:min-w-0 max-lg:flex-1 max-lg:items-center max-lg:justify-between max-lg:gap-2 max-lg:rounded-md max-lg:border max-lg:border-slate-200 max-lg:px-3 max-lg:text-sm max-lg:text-slate-700 ${open ? "bg-slate-100" : ""}`}
                      >
                        <span className="min-w-0 truncate lg:hidden">{optionsHe}</span>
                        {open ? "▴" : "▾"}
                      </button>
                      <button
                        type="button"
                        aria-label={`הסר את ${p.name}`}
                        title="הסר מהרשימה"
                        disabled={locked}
                        onClick={() => props.onRemove(p.id)}
                        className="rounded px-2 py-1 text-slate-400 hover:bg-red-50 hover:text-red-600 disabled:text-slate-200 max-lg:min-h-11 max-lg:min-w-11 max-lg:flex-none max-lg:rounded-md max-lg:border max-lg:border-slate-200 max-lg:text-slate-500"
                      >
                        ✕
                      </button>
                    </td>
                  </tr>
                  {open && (
                    <tr className="max-lg:block max-lg:overflow-hidden max-lg:rounded-b-xl max-lg:border max-lg:border-t-0 max-lg:border-slate-200 max-lg:shadow-sm">
                      <td colSpan={7} className="border-b border-slate-200 bg-slate-50 px-3 py-3 max-lg:block max-lg:border-0">
                        <div className="flex flex-col gap-3 text-sm lg:ps-[68px]">
                          <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
                            <label className="flex flex-col gap-1 max-lg:w-full">
                              <span className="text-xs text-slate-500">מספר הזמנה או לקוח (מופיע בדוח)</span>
                              <input
                                className={`w-56 max-lg:w-full ${fieldClass}`}
                                value={p.orderRef}
                                data-testid="nest-row-order"
                                onChange={(e) => props.onUpdate(p.id, { orderRef: e.target.value })}
                              />
                            </label>
                            <label className="flex flex-col gap-1 max-lg:w-full">
                              <span className="text-xs text-slate-500">ערכה (חלקי ערכה מודפסים צמודים, באותה עוגה)</span>
                              <select
                                className={`w-44 max-lg:w-full ${fieldClass}`}
                                value={namingKit === p.id ? "__new" : (p.kit ?? "")}
                                disabled={locked}
                                data-testid="nest-row-kit"
                                onChange={(e) => {
                                  if (e.target.value === "__new") {
                                    setNamingKit(p.id);
                                    setKitDraft("");
                                  } else {
                                    setNamingKit(null);
                                    props.onUpdate(p.id, { kit: e.target.value });
                                  }
                                }}
                              >
                                <option value="">ללא ערכה</option>
                                {kitNames.map((k) => (
                                  <option key={k} value={k}>{k}</option>
                                ))}
                                <option value="__new">ערכה חדשה…</option>
                              </select>
                            </label>
                            {namingKit === p.id && (
                              <label className="flex flex-col gap-1 max-lg:w-full">
                                <span className="text-xs text-slate-500">שם הערכה</span>
                                <span className="flex gap-2">
                                  <input
                                    className={`w-36 max-lg:min-w-0 max-lg:flex-1 ${fieldClass}`}
                                    value={kitDraft}
                                    maxLength={24}
                                    data-testid="nest-kit-name"
                                    onChange={(e) => setKitDraft(e.target.value)}
                                    onKeyDown={(e) => {
                                      if (e.key === "Enter" && kitDraft.trim()) {
                                        props.onUpdate(p.id, { kit: kitDraft.trim() });
                                        setNamingKit(null);
                                      }
                                    }}
                                  />
                                  <button
                                    type="button"
                                    disabled={!kitDraft.trim()}
                                    data-testid="nest-kit-name-confirm"
                                    className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm hover:bg-slate-50 disabled:text-slate-300 max-lg:min-h-11"
                                    onClick={() => {
                                      props.onUpdate(p.id, { kit: kitDraft.trim() });
                                      setNamingKit(null);
                                    }}
                                  >
                                    צור
                                  </button>
                                </span>
                              </label>
                            )}
                            <label className="flex items-center gap-2 pb-1.5 max-lg:min-h-11 max-lg:gap-3 max-lg:pb-0" title="החלק לא יסובב לזוויות ביניים, גם אם זה חוסך מקום.">
                              <input
                                type="checkbox"
                                className="h-4 w-4 accent-blue-600 max-lg:h-5 max-lg:w-5 max-lg:flex-none"
                                checked={p.keepOrientation === true}
                                disabled={locked}
                                data-testid="nest-row-lock-orientation"
                                onChange={(e) => props.onUpdate(p.id, { keepOrientation: e.target.checked })}
                              />
                              נעל כיוון: יש פאה קוסמטית
                            </label>
                            <label className="flex items-center gap-2 pb-1.5 max-lg:min-h-11 max-lg:gap-3 max-lg:pb-0">
                              <input
                                type="checkbox"
                                className="h-4 w-4 accent-blue-600 max-lg:h-5 max-lg:w-5 max-lg:flex-none"
                                checked={p.sameOrientation}
                                disabled={locked}
                                onChange={(e) => props.onUpdate(p.id, { sameOrientation: e.target.checked })}
                              />
                              אותו כיוון הדפסה לכל העותקים (לעקביות מידות)
                            </label>
                            <button type="button" data-testid="nest-row-open-prep" className="pb-1.5 text-blue-700 underline max-lg:min-h-11 max-lg:pb-0" onClick={() => props.onOpenInPrep(p)}>
                              פתח בהכנת חלק
                            </button>
                          </div>
                          {findings.length > 0 && (
                            <ul className="flex flex-col gap-1" data-testid="nest-row-findings">
                              {findings.map((f, n) => (
                                <li key={n} className="flex items-center gap-2 text-xs text-slate-600">
                                  <span className={`h-2 w-2 flex-none rounded-full ${f.severity === "error" ? "bg-red-500" : f.severity === "warn" ? "bg-amber-500" : "bg-slate-400"}`} aria-hidden />
                                  {f.titleHe}
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </table>
        {rows.length === 0 && (
          <p className="p-6 text-center text-sm text-slate-400">
            {problemsOnly ? "אין חלקים עם בעיות בתוצאות החיפוש." : `אין חלק ששמו או מספר ההזמנה שלו מכילים ״${filter}״.`}
          </p>
        )}
      </div>
    </div>
  );
}
