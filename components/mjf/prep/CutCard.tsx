"use client";

/**
 * Cut into parts with connectors (F-12). The plane is set by axis and
 * distance, or suggested so that both halves fit the chamber; the proposal
 * shows the two halves apart with their pins, and the numbers that matter:
 * the halves' volume against the original, the pin count and the DIAMETRAL
 * clearance (hole diameter minus pin diameter).
 *
 * Cutting changes the customer's geometry, so the halves go to the nesting
 * list only with a sign-off.
 */

import { useMemo, useState } from "react";
import * as THREE from "three";
import type { MeshData } from "@/lib/geometry/meshData";
import { CUT_DEFAULTS, type ConnectorKind, type CutResult, type CutSettings } from "@/lib/mjf/cutConnect";
import { sliceMesh, type Axis } from "@/lib/mjf/section";
import { Notice, NumberInput, PrimaryButton, SecondaryButton } from "../ModuleShell";
import type { GeometryApproval, ViewerPreview } from "./shared";

export interface CutCardProps {
  mesh: MeshData | null;
  /** What nesting can use of the chamber, mm. */
  chamberMm: { x: number; y: number; z: number };
  busy: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSuggest: () => Promise<{ axis: Axis; offsetMm: number; fits: boolean } | null>;
  onBuild: (settings: CutSettings) => Promise<CutResult | null>;
  /** Send the pieces to the nesting list, with the sign-off. */
  onApply: (result: CutResult, approval: GeometryApproval, summaryHe: string) => Promise<void>;
  onPreview: (preview: ViewerPreview | null) => void;
}

const AXES: Axis[] = ["x", "y", "z"];

function CutPlane({ axis, at, lo, hi }: { axis: Axis; at: number; lo: number[]; hi: number[] }) {
  const a = AXES.indexOf(axis);
  const size = [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]];
  const centre = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
  centre[a] = at;
  const dims = size.map((s) => s * 1.25 + 4);
  dims[a] = 0.05;
  return (
    <mesh position={[centre[0], centre[1], centre[2]]} renderOrder={6}>
      <boxGeometry args={[dims[0], dims[1], dims[2]]} />
      <meshBasicMaterial color="#f97316" transparent opacity={0.45} side={THREE.DoubleSide} depthWrite={false} />
    </mesh>
  );
}

export function CutCard(props: CutCardProps) {
  const { mesh, chamberMm, busy, open, onOpenChange, onSuggest, onBuild, onApply, onPreview } = props;
  const bounds = useMemo(() => {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    if (mesh) {
      for (let i = 0; i < mesh.positions.length; i += 3) {
        for (let a = 0; a < 3; a++) {
          if (mesh.positions[i + a] < lo[a]) lo[a] = mesh.positions[i + a];
          if (mesh.positions[i + a] > hi[a]) hi[a] = mesh.positions[i + a];
        }
      }
    }
    return Number.isFinite(lo[0]) ? { lo, hi } : { lo: [0, 0, 0], hi: [1, 1, 1] };
  }, [mesh]);
  const sizes = [bounds.hi[0] - bounds.lo[0], bounds.hi[1] - bounds.lo[1], bounds.hi[2] - bounds.lo[2]];
  const [axisChoice, setAxisChoice] = useState<Axis | null>(null);
  const axis: Axis = axisChoice ?? AXES[sizes.indexOf(Math.max(...sizes))];
  const a = AXES.indexOf(axis);
  const [distance, setDistance] = useState<number | null>(null);
  const along = Math.min(sizes[a], Math.max(0, distance ?? sizes[a] / 2));
  const [connector, setConnector] = useState<ConnectorKind>("pins");
  const [fit, setFit] = useState<"slip" | "glue" | "custom">("slip");
  const [customFit, setCustomFit] = useState(0.3);
  const [pinD, setPinD] = useState(CUT_DEFAULTS.pinDiameterMm);
  const [pinL, setPinL] = useState(CUT_DEFAULTS.pinLengthMm);
  const [pinCount, setPinCount] = useState(0);
  const [proposal, setProposal] = useState<CutResult | null>(null);
  const [changed, setChanged] = useState(false);
  const [initials, setInitials] = useState("");
  const [reference, setReference] = useState("");
  const fitMm = fit === "slip" ? CUT_DEFAULTS.slipFitMm : fit === "glue" ? CUT_DEFAULTS.glueFitMm : customFit;
  // The plane and the proposal belong to the shape they were set on: after
  // the part changes, the halves on screen are halves of something else.
  const [madeFor, setMadeFor] = useState(mesh);
  if (madeFor !== mesh) {
    setMadeFor(mesh);
    setAxisChoice(null);
    setDistance(null);
    if (proposal) {
      setProposal(null);
      setChanged(true);
    }
  }

  const showPlane = (nextAxis: Axis, nextAlong: number): void => {
    if (!mesh) return;
    const i = AXES.indexOf(nextAxis);
    onPreview({ mesh, legendHe: "כתום: מישור החיתוך", extra: <CutPlane axis={nextAxis} at={bounds.lo[i] + nextAlong} lo={bounds.lo} hi={bounds.hi} /> });
  };
  /** A changed setting withdraws the proposal and goes back to the plane. */
  const touch = (nextAxis: Axis = axis, nextAlong: number = along): void => {
    if (proposal) setChanged(true);
    setProposal(null);
    showPlane(nextAxis, nextAlong);
  };

  // Live status: the two lengths, whether both halves fit, and how many
  // separate areas the plane cuts through.
  const status = useMemo(() => {
    if (!mesh || !open) return null;
    const section = sliceMesh(mesh, axis, bounds.lo[a] + along);
    const islands = section.loops.filter((l) => l.depth % 2 === 0).length;
    const chamber = [chamberMm.x, chamberMm.y, chamberMm.z].sort((p, q) => p - q);
    const fits = (len: number): boolean => {
      const dims = [...sizes];
      dims[a] = len;
      dims.sort((p, q) => p - q);
      return dims.every((d, i) => d <= chamber[i] + 1e-6);
    };
    return { islands, a: along, b: sizes[a] - along, fit: fits(along) && fits(sizes[a] - along) };
    // `sizes` is derived from `bounds`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mesh, open, axis, a, along, bounds, chamberMm.x, chamberMm.y, chamberMm.z]);

  const build = async (): Promise<void> => {
    if (!mesh) return;
    const r = await onBuild({ axis, offsetMm: bounds.lo[a] + along, connector, fitMm, pinDiameterMm: pinD, pinLengthMm: pinL, pinCount });
    if (!r) return;
    setProposal(r);
    setChanged(false);
    if (r.refusedHe || r.pieces.length < 2) return showPlane(axis, along);
    // The halves 20 mm apart: A blue, B green, whatever A pushes past the plane (pins) orange.
    const [pa, pb] = r.pieces;
    const positions = new Float32Array(pa.mesh.positions.length + pb.mesh.positions.length);
    positions.set(pa.mesh.positions, 0);
    positions.set(pb.mesh.positions, pa.mesh.positions.length);
    for (let i = pa.mesh.positions.length + a; i < positions.length; i += 3) positions[i] += 20;
    const indices = new Uint32Array(pa.mesh.indices.length + pb.mesh.indices.length);
    indices.set(pa.mesh.indices, 0);
    const shift = pa.mesh.positions.length / 3;
    for (let i = 0; i < pb.mesh.indices.length; i++) indices[pa.mesh.indices.length + i] = pb.mesh.indices[i] + shift;
    const colors = new Float32Array(indices.length);
    const plane = bounds.lo[a] + along;
    for (let t = 0; t < indices.length / 3; t++) {
      const isA = t < pa.mesh.indices.length / 3;
      const c = (positions[indices[t * 3] * 3 + a] + positions[indices[t * 3 + 1] * 3 + a] + positions[indices[t * 3 + 2] * 3 + a]) / 3;
      colors.set(isA ? (c > plane + 0.05 ? [0.98, 0.45, 0.09] : [0.23, 0.51, 0.96]) : [0.13, 0.65, 0.35], t * 3);
    }
    onPreview({ mesh: { positions, indices }, triangleColors: colors, legendHe: "כתום: פינים · כחול: חלק א · ירוק: חלק ב (מוצגים מופרדים ב-20 מ״מ)" });
  };

  const approved = initials.trim().length >= 2 && reference.trim().length >= 2;
  const ok = proposal && !proposal.refusedHe && proposal.pieces.length >= 2 ? proposal : null;
  return (
    <details
      className="rounded-lg border border-slate-200 p-3"
      data-testid="prep-cut"
      open={open}
      onToggle={(e) => {
        const now = e.currentTarget.open;
        if (now === open) return;
        onOpenChange(now);
        if (now) showPlane(axis, along);
        else {
          setProposal(null);
          onPreview(null);
        }
      }}
    >
      <summary className="cursor-pointer max-lg:py-2.5 text-sm font-bold text-slate-700">
        חיתוך לחלקים
        <span className="ms-2 text-xs font-normal text-slate-500">חלק שאינו נכנס לתא נחתך לשניים, עם פינים שמיישרים את ההרכבה</span>
      </summary>
      <div className="mt-3 flex flex-col gap-3 text-sm">
        <div className="grid grid-cols-2 gap-3">
          <label className="flex flex-col gap-1">
            <span className="text-slate-600">ציר החיתוך</span>
            <select className="rounded-md border border-slate-300 px-2 py-1.5 max-lg:min-h-11" value={axis} data-testid="prep-cut-axis" onChange={(e) => { const next = e.target.value as Axis; setAxisChoice(next); setDistance(null); touch(next, sizes[AXES.indexOf(next)] / 2); }}>
              {AXES.map((id, i) => (
                <option key={id} value={id}>{id.toUpperCase()} ({sizes[i].toFixed(0)} מ״מ)</option>
              ))}
            </select>
          </label>
          <NumberInput labelHe="מרחק מהקצה" unitHe="מ״מ" value={Number(along.toFixed(2))} min={0} max={Number(sizes[a].toFixed(2))} step={0.5} onChange={(v) => { setDistance(v); touch(axis, v); }} testId="prep-cut-offset-input" />
        </div>
        <input
          type="range"
          dir="ltr"
          min={0}
          max={sizes[a]}
          step={0.5}
          value={along}
          aria-label="מרחק מישור החיתוך מקצה החלק, במילימטרים"
          data-testid="prep-cut-offset"
          className="w-full max-lg:min-h-11"
          onChange={(e) => { const v = Number(e.target.value); setDistance(v); touch(axis, v); }}
          onKeyDown={(e) => {
            if (!e.shiftKey || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
            e.preventDefault();
            const v = Math.min(sizes[a], Math.max(0, along + (e.key === "ArrowRight" ? 5 : -5)));
            setDistance(v);
            touch(axis, v);
          }}
        />
        <button
          type="button"
          className="self-start text-blue-700 underline disabled:text-slate-300 max-lg:min-h-11"
          data-testid="prep-cut-suggest"
          disabled={busy || !mesh}
          onClick={() =>
            void onSuggest().then((s) => {
              if (!s) return;
              const i = AXES.indexOf(s.axis);
              setAxisChoice(s.axis);
              setDistance(s.offsetMm - bounds.lo[i]);
              touch(s.axis, s.offsetMm - bounds.lo[i]);
            })
          }
        >
          הצע מקום שנכנס לתא
        </button>
        {status && (
          <p className="rounded bg-slate-50 px-2 py-1.5 text-slate-700" data-testid="prep-cut-status" aria-live="polite">
            חלק א: <span dir="ltr">{status.a.toFixed(0)} mm</span> · חלק ב: <span dir="ltr">{status.b.toFixed(0)} mm</span> ·{" "}
            {status.fit ? "שניהם נכנסים לתא ✓" : "לפחות אחד מהם עדיין אינו נכנס לתא ✕"} ·{" "}
            {status.islands === 0 ? "המישור אינו חותך את החלק" : status.islands === 1 ? "אזור חתך אחד" : `${status.islands} אזורי חתך`}
          </p>
        )}
        <label className="flex flex-col gap-1">
          <span className="text-slate-600">חיבור</span>
          <select className="rounded-md border border-slate-300 px-2 py-1.5 max-lg:min-h-11" value={connector} data-testid="prep-cut-connector" onChange={(e) => { setConnector(e.target.value as ConnectorKind); touch(); }}>
            <option value="pins">פינים וחורים</option>
            <option value="dowels">חורים בשני הצדדים + פין נפרד</option>
            <option value="none">בלי חיבור</option>
          </select>
          {connector === "dowels" && <span className="text-xs text-slate-400">פין נפרד: שני החצאים נערמים שטוח בעוגה.</span>}
        </label>
        {connector !== "none" && (
          <>
            <label className="flex flex-col gap-1">
              <span className="text-slate-600">התאמה (מרווח קוטרי)</span>
              <select className="rounded-md border border-slate-300 px-2 py-1.5 max-lg:min-h-11" value={fit} data-testid="prep-cut-fit" onChange={(e) => { setFit(e.target.value as "slip" | "glue" | "custom"); touch(); }}>
                <option value="slip">החלקה: {CUT_DEFAULTS.slipFitMm} מ״מ קוטרי</option>
                <option value="glue">להדבקה: {CUT_DEFAULTS.glueFitMm} מ״מ קוטרי</option>
                <option value="custom">אחר…</option>
              </select>
              <span className="text-xs text-slate-400">החור גדול מהפין בערך הזה, בקוטר. הפין נשאר במידה הנומינלית.</span>
            </label>
            {fit === "custom" && <NumberInput labelHe="מרווח קוטרי" unitHe="מ״מ" value={customFit} min={0.1} max={1} step={0.05} onChange={(v) => { setCustomFit(v); touch(); }} testId="prep-cut-fit-custom" />}
            <div className="grid grid-cols-3 gap-2">
              <NumberInput labelHe="קוטר פין" unitHe="מ״מ" value={pinD} min={CUT_DEFAULTS.minPinDiameterMm} max={20} step={0.5} onChange={(v) => { setPinD(v); touch(); }} testId="prep-cut-pin-d" />
              <NumberInput labelHe="אורך פין" unitHe="מ״מ" value={pinL} min={2} max={Number((pinD * CUT_DEFAULTS.maxLengthRatio).toFixed(1))} step={0.5} onChange={(v) => { setPinL(v); touch(); }} testId="prep-cut-pin-l" hintHe={`עד ${(pinD * CUT_DEFAULTS.maxLengthRatio).toFixed(1)}`} />
              <NumberInput labelHe="פינים לאזור" value={pinCount} min={0} max={12} step={1} onChange={(v) => { setPinCount(Math.round(v)); touch(); }} testId="prep-cut-pin-count" hintHe="0 = אוטומטי (2)" />
            </div>
            <p className="text-xs text-slate-400">הפינים מוצבים לא-סימטרית, כדי שאי אפשר יהיה להרכיב הפוך, ובמרחק של רדיוס + {CUT_DEFAULTS.edgeBeyondRadiusMm} מ״מ לפחות מהשפה.</p>
          </>
        )}
        {changed && !proposal && <p className="text-amber-800" data-testid="prep-cut-stale">ההגדרות או החלק השתנו. הציגו הצעה מחדש.</p>}
        {!ok && (
          <SecondaryButton onClick={() => void build()} disabled={busy || !mesh} testId="prep-cut-preview">
            הצג הצעה
          </SecondaryButton>
        )}
        {proposal?.refusedHe && (
          <Notice tone="error" testId="prep-cut-refused">
            החיתוך לא בוצע: {proposal.refusedHe} החלק נשאר כפי שהיה.
          </Notice>
        )}
        {ok && (
          <>
            {ok.warningsHe.map((w, i) => (
              <Notice key={i} tone="warn" testId="prep-cut-warning">{w}</Notice>
            ))}
            <table className="w-full border-collapse" data-testid="prep-cut-proposal">
              <thead>
                <tr className="bg-slate-50 text-xs text-slate-500">
                  <th className="border border-slate-200 px-2 py-1 text-start">מדד</th>
                  <th className="border border-slate-200 px-2 py-1 text-start">לפני</th>
                  <th className="border border-slate-200 px-2 py-1 text-start">אחרי</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td className="border border-slate-200 px-2 py-1">נפח (שני החצאים יחד)</td>
                  <td className="border border-slate-200 px-2 py-1" dir="ltr">{(ok.volumeOriginalMm3 / 1000).toFixed(2)} cm³</td>
                  <td className="border border-slate-200 px-2 py-1 font-bold" dir="ltr" data-testid="prep-cut-volume">{(ok.volumeHalvesMm3 / 1000).toFixed(2)} cm³</td>
                </tr>
                <tr>
                  <td className="border border-slate-200 px-2 py-1">חלקים</td>
                  <td className="border border-slate-200 px-2 py-1">1</td>
                  <td className="border border-slate-200 px-2 py-1 font-bold">{ok.pieces.reduce((n, p) => n + p.quantity, 0)}</td>
                </tr>
                {connector !== "none" && (
                  <>
                    <tr>
                      <td className="border border-slate-200 px-2 py-1">פינים</td>
                      <td className="border border-slate-200 px-2 py-1">—</td>
                      <td className="border border-slate-200 px-2 py-1 font-bold" data-testid="prep-cut-pins">{ok.pinCount}</td>
                    </tr>
                    <tr>
                      <td className="border border-slate-200 px-2 py-1">מרווח קוטרי בפועל</td>
                      <td className="border border-slate-200 px-2 py-1">—</td>
                      <td className="border border-slate-200 px-2 py-1 font-bold" dir="ltr" data-testid="prep-cut-clearance">
                        {(ok.holeDiameterMm - pinD).toFixed(2)} mm (Ø{ok.holeDiameterMm.toFixed(2)} − Ø{pinD.toFixed(2)})
                      </td>
                    </tr>
                  </>
                )}
              </tbody>
            </table>
            <div className="rounded-md border border-amber-200 bg-amber-50 p-2" data-testid="prep-cut-g1b">
              <p className="text-slate-700">חיתוך הוא שינוי בגאומטריה של הלקוח. החלקים נכנסים לרשימת הקינון רק עם אישור:</p>
              <div className="mt-1 grid grid-cols-2 gap-2">
                <label className="flex flex-col gap-1">
                  <span className="text-slate-600">אושר ע״י (ר״ת)</span>
                  <input className="rounded-md border border-slate-300 px-2 py-1.5 max-lg:min-h-11" value={initials} maxLength={6} data-testid="prep-cut-initials" onChange={(e) => setInitials(e.target.value)} />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-slate-600">אסמכתה</span>
                  <input className="rounded-md border border-slate-300 px-2 py-1.5 max-lg:min-h-11" value={reference} maxLength={60} data-testid="prep-cut-reference" onChange={(e) => setReference(e.target.value)} />
                </label>
              </div>
            </div>
            <PrimaryButton
              onClick={() =>
                void onApply(ok, { initials, reference }, `חיתוך בציר ${axis.toUpperCase()} במרחק ${along.toFixed(1)} מ״מ מהקצה; ${ok.messageHe}`).then(() => {
                  setProposal(null);
                  onPreview(null);
                  onOpenChange(false);
                })
              }
              disabled={busy || !approved}
              testId="prep-cut-apply"
            >
              החל: שלח את החלקים לרשימת הקינון
            </PrimaryButton>
            <SecondaryButton onClick={() => { setProposal(null); showPlane(axis, along); }} disabled={busy} testId="prep-cut-discard">
              בטל הצעה
            </SecondaryButton>
          </>
        )}
      </div>
    </details>
  );
}
