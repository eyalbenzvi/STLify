"use client";

/**
 * Hole wizard (F-22): type and size from the tables, one click on a flat
 * face, two numeric offsets, proposal, apply.
 */

import { useEffect, useState } from "react";
import { Notice } from "@/components/mjf/ModuleShell";
import {
  HOLE_SIZES,
  HOLE_TYPE_NAMES_HE,
  HOLE_TYPES,
  INSERT_EXTRA_DEPTH_MM,
  resolveHoleDimensions,
  type HoleType,
  type InsertVendor,
  type MetricSize,
} from "@/lib/geometry/operations/holeWizard";
import { MechRefusal } from "@/lib/geometry/operations/mechCommon";
import { HOLE_WIZARD_DEFAULTS, holeSpecOf, type HoleWizardParams } from "@/lib/geometry/operations/mechKinds";
import { MechButton, MechNumber, MechSelect, RefusalNotice } from "./fields";
import { resetInsertVendors, saveInsertVendors, useInsertVendors } from "./insertTable";
import { subscribeMechPick } from "./pickBus";
import { clearPickMarkers, setPickMarkers } from "./pickMarkers";
import { ProposalCard } from "./ProposalCard";
import type { MechToolProps } from "./toolProps";
import { pickFields, useMechFeature } from "./useMechFeature";

const SIZE_OPTIONS = [
  ...HOLE_SIZES.map((size) => ({ value: size as string, label: size })),
  { value: "custom", label: "קוטר אחר…" },
];

const isMetric = (size: string): size is MetricSize => (HOLE_SIZES as readonly string[]).includes(size);

export function HoleTool(props: MechToolProps) {
  const { target, document, dispatch, jobs, pickArmed } = props;
  const feature = useMechFeature({ target, document, dispatch, jobs });
  const vendors = useInsertVendors();
  const [vendorId, setVendorId] = useState(vendors[0].id);
  const vendor = vendors.find((entry) => entry.id === vendorId) ?? vendors[0];
  const [form, setForm] = useState<HoleWizardParams>(HOLE_WIZARD_DEFAULTS);
  const [throughPilot, setThroughPilot] = useState(true);
  const [pickNoteHe, setPickNoteHe] = useState<string | null>(null);
  const [waiting, setWaiting] = useState(false);
  const armed = waiting && pickArmed;

  const change = (patch: Partial<HoleWizardParams>) => {
    setForm((current) => ({ ...current, ...patch }));
    feature.markChanged();
  };

  // One click on the body while this tool is waiting for it.
  useEffect(() => {
    if (!armed) return;
    return subscribeMechPick((pick) => {
      if (pick.primaryLayerId !== target.part.primaryLayerId) {
        setPickNoteHe("הנקודה שנבחרה אינה על השכבה הנבחרת. לחצו על הגוף שנבחר ברשימת השכבות.");
        return;
      }
      setForm((current) => ({ ...current, ...pickFields(target.part, pick), u: 0, v: 0 }));
      setPickMarkers([[pick.point.x, pick.point.y, pick.point.z]]);
      setPickNoteHe(null);
      setWaiting(false);
      feature.markChanged();
      dispatch({ type: "ui/setTool", tool: "select" });
    });
  }, [armed, target, dispatch, feature]);

  // The mark belongs to this open tool.
  useEffect(() => clearPickMarkers, []);

  const picked = Math.hypot(form.nx, form.ny, form.nz) > 0.5;
  const holeType = form.holeType as HoleType;
  const insert = holeType === "insert";
  const stepped = holeType === "counterbore" || holeType === "countersink";

  // The candidate: the form, with the insert numbers taken from the table.
  const insertRow = insert && isMetric(form.size) ? vendor.rows[form.size] : null;
  const candidate: HoleWizardParams = {
    ...form,
    depthMm: stepped && throughPilot ? 0 : form.depthMm,
    insertDiameterMm: insertRow?.holeDiameterMm ?? form.insertDiameterMm,
    insertLengthMm: insertRow?.lengthMm ?? form.insertLengthMm,
  };

  let summaryHe: string | null = null;
  let tableRefusal: MechRefusal | null = null;
  try {
    summaryHe = resolveHoleDimensions(holeSpecOf(candidate)).summaryHe;
  } catch (err) {
    if (err instanceof MechRefusal) tableRefusal = err;
  }

  const slotName = document.materialSlots.find((slot) => slot.id === target.layer.materialSlotId)?.nameHe ?? "";
  const tpu = /tpu/i.test(slotName);

  const blockedHe = !picked
    ? "בחרו נקודה על פאה ישרה"
    : tableRefusal
      ? "אין ערך בטבלה לגודל הזה"
      : insert && form.size === "custom"
        ? "לתותב חום בחרו גודל מהטבלה"
        : insert && tpu
          ? "תותב חום אינו מתאים ל-TPU"
          : null;

  return (
    <div className="flex flex-col gap-2" data-testid="editor-hole">
      <MechSelect
        label="סוג"
        testId="editor-hole-type"
        value={holeType}
        options={HOLE_TYPES.map((type) => ({ value: type, label: HOLE_TYPE_NAMES_HE[type] }))}
        onChange={(next) => change({ holeType: next })}
      />
      <MechSelect label="גודל" testId="editor-hole-size" value={form.size} options={SIZE_OPTIONS} onChange={(size) => change({ size })} />
      {form.size === "custom" && (
        <MechNumber
          label="קוטר"
          testId="editor-hole-custom-d"
          value={form.customDiameterMm}
          min={0.5}
          max={100}
          onChange={(customDiameterMm) => change({ customDiameterMm })}
        />
      )}
      {stepped && (
        <MechSelect
          label="עומק"
          testId="editor-hole-depth-mode"
          value={throughPilot ? "through" : "fixed"}
          options={[
            { value: "through", label: "דרך הכול" },
            { value: "fixed", label: "מספר" },
          ]}
          onChange={(mode) => {
            setThroughPilot(mode === "through");
            feature.markChanged();
          }}
        />
      )}
      {(holeType === "blind" || (stepped && !throughPilot)) && (
        <MechNumber
          label="עומק החור"
          testId="editor-hole-depth"
          value={form.depthMm}
          min={0.5}
          max={500}
          onChange={(depthMm) => change({ depthMm })}
        />
      )}

      {summaryHe && (
        <p className="rounded-md bg-slate-50 px-2 py-1.5 text-xs text-slate-700" data-testid="editor-hole-summary">
          {summaryHe}
        </p>
      )}
      {tableRefusal && (
        <RefusalNotice
          testId="editor-hole-table-refused"
          refusal={tableRefusal}
          onFix={(patch) => change(patch as Partial<HoleWizardParams>)}
        />
      )}

      {insert && (
        <>
          <p className="text-xs text-slate-500" data-testid="editor-hole-insert-help">
            הקוטר כולל <span dir="ltr">+{form.allowanceMm} מ״מ</span> להתכווצות החור בהדפסה; העומק = אורך התותב +{" "}
            <span dir="ltr">{INSERT_EXTRA_DEPTH_MM} מ״מ</span>.
          </p>
          {tpu ? (
            <Notice tone="error" testId="editor-hole-tpu-refused">
              <p className="font-bold">החור לא נוצר.</p>
              <p>תותב חום אינו מתאים ל‑TPU: החומר רך ואינו מחזיק את התותב.</p>
            </Notice>
          ) : (
            <p className="text-xs text-slate-500" data-testid="editor-hole-tpu-note">
              החומר של השכבה אינו ידוע לעורך. אם החלק יודפס ב‑TPU, תותב חום אינו מתאים: החומר רך ואינו מחזיק את התותב.
            </p>
          )}
          <InsertTable vendors={vendors} vendorId={vendor.id} onVendor={(id) => { setVendorId(id); feature.markChanged(); }} onEdited={feature.markChanged} />
        </>
      )}

      <div className="flex flex-col gap-1.5 rounded-md border border-slate-200 p-2">
        <div className="flex flex-wrap items-center gap-2">
          <MechButton
            testId="editor-hole-pick"
            pressed={armed}
            onClick={() => {
              setWaiting(!armed);
              setPickNoteHe(null);
              dispatch({ type: "ui/setTool", tool: armed ? "select" : "opPick" });
            }}
          >
            {armed ? "לחצו על הפאה…" : picked ? "בחר נקודה אחרת" : "בחר נקודה על פאה"}
          </MechButton>
          <span className="text-xs text-slate-500" data-testid="editor-hole-pick-status" dir="ltr">
            {picked ? `(${form.px.toFixed(1)}, ${form.py.toFixed(1)}, ${form.pz.toFixed(1)})` : ""}
          </span>
        </div>
        {pickNoteHe && (
          <p className="text-xs text-red-700" data-testid="editor-hole-pick-note">
            {pickNoteHe}
          </p>
        )}
        {picked && (
          <>
            <MechNumber label="הזזה X על הפאה" testId="editor-hole-u" value={form.u} min={-1000} max={1000} onChange={(u) => change({ u })} />
            <MechNumber label="הזזה Y על הפאה" testId="editor-hole-v" value={form.v} min={-1000} max={1000} onChange={(v) => change({ v })} />
          </>
        )}
      </div>

      <ProposalCard
        prefix="editor-hole"
        feature={feature}
        blockedHe={blockedHe}
        onPreview={() => void feature.preview({ ...candidate })}
        onApply={() => {
          clearPickMarkers();
          feature.apply("הוספת חור", () => `החור נוסף: ${summaryHe ?? ""}.`);
        }}
        onFix={(patch) => change(patch as Partial<HoleWizardParams>)}
        afterDone={
          <MechButton
            testId="editor-hole-again"
            onClick={() => {
              setForm((current) => ({ ...current, nx: 0, ny: 0, nz: 0, u: 0, v: 0 }));
              clearPickMarkers();
              feature.discard();
            }}
          >
            הוסף עוד אחד באותן הגדרות
          </MechButton>
        }
      />
    </div>
  );
}

function InsertTable(props: {
  vendors: InsertVendor[];
  vendorId: string;
  onVendor: (id: string) => void;
  onEdited: () => void;
}) {
  const { vendors, vendorId } = props;
  const vendor = vendors.find((entry) => entry.id === vendorId) ?? vendors[0];
  const [newName, setNewName] = useState("");
  const setCell = (size: MetricSize, field: "holeDiameterMm" | "lengthMm", value: number) => {
    saveInsertVendors(
      vendors.map((entry) =>
        entry.id === vendor.id ? { ...entry, rows: { ...entry.rows, [size]: { ...entry.rows[size], [field]: value } } } : entry
      )
    );
    props.onEdited();
  };
  return (
    <details className="rounded-md border border-slate-200 p-2 text-xs" data-testid="editor-hole-insert-table">
      <summary className="cursor-pointer text-slate-700">טבלת תותבי חום · {vendor.nameHe}</summary>
      <p className="mt-1.5 text-slate-500">ערכי ברירת המחדל הם לפי יצרן נפוץ. ודאו מול התותב שבידיכם.</p>
      <label className="mt-1.5 flex items-center justify-between gap-2">
        <span className="text-slate-600">יצרן</span>
        <select
          data-testid="editor-hole-insert-vendor"
          className="rounded-md border border-slate-300 bg-white px-2 py-1"
          value={vendor.id}
          onChange={(e) => props.onVendor(e.target.value)}
        >
          {vendors.map((entry) => (
            <option key={entry.id} value={entry.id}>
              {entry.nameHe}
            </option>
          ))}
        </select>
      </label>
      <table className="mt-1.5 w-full">
        <thead>
          <tr className="text-slate-500">
            <th className="text-start font-normal">גודל</th>
            <th className="text-start font-normal">קוטר חור (מ״מ)</th>
            <th className="text-start font-normal">אורך תותב (מ״מ)</th>
          </tr>
        </thead>
        <tbody>
          {HOLE_SIZES.map((size) => (
            <tr key={size}>
              <td dir="ltr" className="text-end">{size}</td>
              {(["holeDiameterMm", "lengthMm"] as const).map((field) => (
                <td key={field}>
                  <input
                    type="number"
                    dir="ltr"
                    step={0.1}
                    min={0.5}
                    max={60}
                    aria-label={`${size} ${field === "holeDiameterMm" ? "קוטר חור" : "אורך תותב"}`}
                    data-testid={`editor-hole-insert-${field === "holeDiameterMm" ? "d" : "l"}-${size}`}
                    className="w-16 rounded border border-slate-300 px-1 py-0.5 text-end"
                    value={vendor.rows[size][field]}
                    onChange={(e) => {
                      const value = Number(e.target.value);
                      if (Number.isFinite(value) && value >= 0.5 && value <= 60) setCell(size, field, value);
                    }}
                  />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
        <input
          type="text"
          aria-label="שם יצרן חדש"
          data-testid="editor-hole-insert-vendor-name"
          placeholder="שם יצרן חדש"
          maxLength={40}
          className="min-w-0 flex-1 rounded border border-slate-300 px-2 py-1"
          value={newName}
          onChange={(e) => setNewName(e.target.value)}
        />
        <button
          type="button"
          data-testid="editor-hole-insert-vendor-add"
          disabled={newName.trim() === "" || vendors.length >= 12}
          className="rounded border border-slate-300 px-2 py-1 disabled:opacity-40"
          onClick={() => {
            const id = `v${Date.now().toString(36)}`;
            saveInsertVendors([...vendors, { id, nameHe: newName.trim(), rows: { ...vendor.rows } }]);
            setNewName("");
            props.onVendor(id);
          }}
        >
          הוסף יצרן
        </button>
        <button
          type="button"
          data-testid="editor-hole-insert-reset"
          className="rounded border border-slate-300 px-2 py-1"
          onClick={() => {
            resetInsertVendors();
            props.onVendor("generic");
          }}
        >
          אפס לברירת המחדל
        </button>
      </div>
    </details>
  );
}
