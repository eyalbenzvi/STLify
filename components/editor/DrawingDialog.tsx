"use client";

/**
 * Customer approval drawing (F-29): a form, a preview of the sheet, and
 * "download PDF". The sheet is laid out once and rendered twice — as SVG for
 * the preview here, and as the PDF that is downloaded — so what is shown is
 * what is sent.
 */

import { useEffect, useMemo, useState } from "react";
import { Notice } from "@/components/mjf/ModuleShell";
import { Modal } from "@/components/ui/Modal";
import type { BuiltPart } from "@/hooks/useDocumentBuilder";
import { downloadBlob } from "@/lib/export/download";
import {
  buildDrawingSheet,
  drawingFileName,
  meshContentHash,
  TOLERANCE_NOTE_HE,
  type DrawingResult,
  type PaperSize,
  type ProjectionAngle,
  type ScaleChoice,
} from "@/lib/export/drawing";
import { sheetToPdf, sheetToSvg } from "@/lib/export/drawingPdf";
import { mergePartsToMesh } from "@/lib/export/exportDocument";
import { loadFont } from "@/lib/geometry/fonts";
import { MJF_MATERIALS } from "@/lib/mjf/profiles";
import { MechButton, MechNumber, MechSelect } from "./mech/fields";

const MATERIALS = [
  ...MJF_MATERIALS.map((material) => ({ id: material.id, nameHe: material.nameHe, densityGCm3: material.partDensityGCm3 as number | null })),
  { id: "other", nameHe: "אחר / לא נקבע", densityGCm3: null },
];

type Preview =
  | { state: "working" }
  | { state: "empty" }
  | { state: "error"; messageHe: string }
  | { state: "ready"; result: DrawingResult; svgUrl: string };

export function DrawingDialog(props: { open: boolean; onClose: () => void; parts: BuiltPart[]; designName: string }) {
  if (!props.open) return null;
  return <DrawingDialogBody {...props} />;
}

function DrawingDialogBody({ onClose, parts, designName }: { onClose: () => void; parts: BuiltPart[]; designName: string }) {
  const [paper, setPaper] = useState<PaperSize>("A4");
  const [scale, setScale] = useState<ScaleChoice>("auto");
  const [projection, setProjection] = useState<ProjectionAngle>("first");
  const [materialId, setMaterialId] = useState(MATERIALS[0].id);
  const [quantity, setQuantity] = useState(1);
  const [price, setPrice] = useState("");
  const [customer, setCustomer] = useState("");
  const [notes, setNotes] = useState("");
  const [preview, setPreview] = useState<Preview>({ state: "working" });
  const [doneHe, setDoneHe] = useState<string | null>(null);

  const material = MATERIALS.find((entry) => entry.id === materialId) ?? MATERIALS[0];
  const priceValue = price.trim() === "" ? null : Number(price.replace(",", "."));
  const priceInvalid = priceValue !== null && !(Number.isFinite(priceValue) && priceValue >= 0);
  const mesh = useMemo(() => (parts.length > 0 ? mergePartsToMesh(parts) : null), [parts]);
  const volumeMm3 = useMemo(() => parts.reduce((sum, part) => sum + part.stats.volumeMm3, 0), [parts]);

  // Lay the sheet out again a moment after the last change.
  useEffect(() => {
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      if (!mesh || mesh.indices.length === 0) {
        setPreview({ state: "empty" });
        return;
      }
      setPreview({ state: "working" });
      try {
        const [font, hash] = await Promise.all([loadFont("alef", false), meshContentHash(mesh)]);
        // Let "working" paint before the line work blocks the thread.
        await new Promise((resolve) => window.setTimeout(resolve, 30));
        if (cancelled) return;
        const result = buildDrawingSheet(
          mesh,
          volumeMm3,
          {
            paper,
            scale,
            projection,
            fileName: designName,
            hash,
            materialNameHe: material.nameHe,
            densityGCm3: material.densityGCm3,
            quantity,
            unitPriceIls: priceInvalid ? null : priceValue,
            customer,
            notes,
            date: new Date(),
          },
          font
        );
        if (cancelled) return;
        setPreview({ state: "ready", result, svgUrl: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(sheetToSvg(result.sheet))}` });
      } catch (err) {
        if (!cancelled) setPreview({ state: "error", messageHe: err instanceof Error ? err.message : String(err) });
      }
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [mesh, volumeMm3, paper, scale, projection, designName, material, quantity, priceValue, priceInvalid, customer, notes]);

  const download = () => {
    if (preview.state !== "ready") return;
    const bytes = sheetToPdf(preview.result.sheet, new Date());
    const fileName = drawingFileName(designName);
    downloadBlob(new Blob([bytes.buffer as ArrayBuffer], { type: "application/pdf" }), fileName);
    setDoneHe(`השרטוט ירד: ${fileName}`);
  };

  const field = "rounded-md border border-slate-300 bg-white px-2 py-1 text-base lg:text-sm";
  return (
    <Modal title="שרטוט לאישור לקוח" open onClose={onClose} wide>
      <div className="flex flex-col gap-3" data-testid="editor-drawing">
        <div className="grid gap-2 sm:grid-cols-2">
          <MechSelect
            label="גודל דף"
            testId="editor-drawing-paper"
            value={paper}
            options={[
              { value: "A4", label: "A4 לרוחב" },
              { value: "A3", label: "A3 לרוחב" },
            ]}
            onChange={setPaper}
          />
          <MechSelect
            label="קנה מידה"
            testId="editor-drawing-scale"
            value={scale}
            options={[
              { value: "auto", label: "אוטומטי" },
              { value: "1:1", label: "1:1" },
              { value: "1:2", label: "1:2" },
              { value: "1:5", label: "1:5" },
              { value: "2:1", label: "2:1" },
            ]}
            onChange={setScale}
          />
          <MechSelect
            label="היטל"
            testId="editor-drawing-projection"
            value={projection}
            options={[
              { value: "first", label: "זווית ראשונה" },
              { value: "third", label: "זווית שלישית" },
            ]}
            onChange={setProjection}
          />
          <MechSelect
            label="חומר"
            testId="editor-drawing-material"
            value={materialId}
            options={MATERIALS.map((entry) => ({ value: entry.id, label: entry.nameHe }))}
            onChange={setMaterialId}
          />
          <MechNumber label="כמות" testId="editor-drawing-qty" value={quantity} min={1} max={100000} step={1} unit="יח׳" onChange={(value) => setQuantity(Math.round(value))} />
          <label className="flex flex-col gap-0.5 text-sm">
            <span className="flex items-center justify-between gap-2">
              <span className="text-slate-600">מחיר ליחידה</span>
              <span className="flex items-center gap-1">
                <input
                  type="text"
                  inputMode="decimal"
                  dir="ltr"
                  data-testid="editor-drawing-price"
                  aria-label="מחיר ליחידה"
                  aria-invalid={priceInvalid || undefined}
                  placeholder="לא מודפס"
                  className={`w-24 text-end ${field} ${priceInvalid ? "border-red-400 bg-red-50" : ""}`}
                  value={price}
                  onChange={(e) => setPrice(e.target.value)}
                />
                <span className="w-8 text-xs text-slate-400">₪</span>
              </span>
            </span>
            {priceInvalid && <span className="text-xs text-red-700">מספר חיובי, או ריק כדי לא להדפיס מחיר</span>}
          </label>
          <label className="flex items-center justify-between gap-2 text-sm">
            <span className="text-slate-600">שם הלקוח</span>
            <input type="text" data-testid="editor-drawing-customer" maxLength={60} className={`min-w-0 flex-1 ${field}`} value={customer} onChange={(e) => setCustomer(e.target.value)} />
          </label>
          <label className="flex items-center justify-between gap-2 text-sm">
            <span className="text-slate-600">הערות</span>
            <input type="text" data-testid="editor-drawing-notes" maxLength={200} className={`min-w-0 flex-1 ${field}`} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </label>
        </div>

        <p className="text-xs text-slate-500">
          תמיד בשרטוט: שלושה מבטים ואיזומטרי, מידות כלליות, משקל, קנה מידה, יחידות (מ״מ), סמל היטל, שם קובץ וגיבוב, תאריך, מקום לחתימה, וההערה: ״{TOLERANCE_NOTE_HE}״
        </p>

        {preview.state === "empty" && (
          <Notice tone="warn" testId="editor-drawing-empty">
            אין גוף לשרטט.
          </Notice>
        )}
        {preview.state === "error" && (
          <Notice tone="error" testId="editor-drawing-error">
            השרטוט לא נוצר: {preview.messageHe}
          </Notice>
        )}
        {preview.state === "working" && (
          <p role="status" className="text-sm text-slate-500" data-testid="editor-drawing-working">
            מחשב קווי מתאר (4 מבטים)…
          </p>
        )}
        {preview.state === "ready" && (
          <>
            {preview.result.noteHe && (
              <Notice tone="info" testId="editor-drawing-scale-note">
                {preview.result.noteHe}
              </Notice>
            )}
            <p className="text-xs text-slate-600" data-testid="editor-drawing-summary" dir="rtl">
              קנה מידה <span dir="ltr">{preview.result.scaleLabel}</span> · מידות כלליות{" "}
              <span dir="ltr">
                {preview.result.dimensionsMm.x.toFixed(1)} × {preview.result.dimensionsMm.y.toFixed(1)} × {preview.result.dimensionsMm.z.toFixed(1)} מ״מ
              </span>
              {preview.result.weightGrams !== null && (
                <>
                  {" "}· משקל <span dir="ltr">{preview.result.weightGrams.toFixed(1)} ג׳</span>
                </>
              )}
            </p>
            <img src={preview.svgUrl} alt="תצוגה מקדימה של השרטוט" data-testid="editor-drawing-preview" className="w-full rounded border border-slate-300 bg-white" />
          </>
        )}
        {doneHe && (
          <Notice tone="ok" testId="editor-drawing-done">
            {doneHe}
          </Notice>
        )}
        <div className="flex justify-end">
          <MechButton testId="editor-drawing-download" primary disabled={preview.state !== "ready"} onClick={download}>
            הורד PDF
          </MechButton>
        </div>
      </div>
    </Modal>
  );
}
