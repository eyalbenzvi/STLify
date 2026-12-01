"use client";

/**
 * Label card (F-02) of the improve step: fixed text, or a reserved field that
 * gets a different identifier on every copy when the build is exported.
 *
 * The face is always a SUGGESTION: five candidates with a description in
 * words, one marked as recommended, each of which can be marked "no label".
 * Nothing is written on the part without "apply", also when the face was
 * chosen automatically — it may be the customer's show side.
 */

import { useState } from "react";
import type { MeshData } from "@/lib/geometry/meshData";
import { LABEL_DEFAULTS, labelSizeMm, type LabelCheck, type LabelFaceCandidate, type LabelPlacement, type LabelStyle } from "@/lib/mjf/labels";
import { Notice, NumberInput, PrimaryButton, SecondaryButton } from "../ModuleShell";
import { CameraFocus } from "./CameraFocus";
import { DesktopOnlyLine } from "./useDesktop";
import type { ViewerPreview } from "./shared";

type V3 = [number, number, number];
type Face = { origin: V3; normal: V3; right: V3 };

export interface LabelPreviewResult {
  refusedHe: string | null;
  check: LabelCheck | null;
  placement: LabelPlacement | null;
  mesh: MeshData | null;
  inkAreaMm2: number;
  volumeChangeMm3: number;
}

export interface LabelCardProps {
  desktop: boolean;
  busy: boolean;
  /** The part as it is now; a proposal made for another shape is dropped. */
  mesh: MeshData | null;
  /** Faces marked "no label" (kept with the part). */
  banned: string[];
  onBannedChange: (banned: string[]) => void;
  /** A per-copy field already reserved on this part. */
  field: LabelPlacement | null;
  onSuggest: (chars: number, style: LabelStyle) => Promise<LabelFaceCandidate[] | null>;
  onBuild: (face: Face, chars: number, style: LabelStyle, text: string) => Promise<LabelPreviewResult | null>;
  /** Write fixed text on the part. */
  onApplyText: (mesh: MeshData, text: string, noteHe: string) => Promise<void>;
  /** Reserve a field for a per-copy identifier (the part itself is not changed). */
  onApplyField: (placement: LabelPlacement | null) => void;
  onPreview: (preview: ViewerPreview | null) => void;
  /** Ask for one click on the part; null cancels. */
  onRequestPick: (handler: ((point: { x: number; y: number; z: number }, normal: { x: number; y: number; z: number }) => void) | null) => void;
  picking: boolean;
}

const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

export function LabelCard(props: LabelCardProps) {
  const { desktop, busy, mesh, banned, onBannedChange, field, onSuggest, onBuild, onApplyText, onApplyField, onPreview, onRequestPick, picking } = props;
  const hasMesh = !!mesh;
  const [kind, setKind] = useState<"text" | "field">("text");
  const [text, setText] = useState("");
  const [chars, setChars] = useState(8);
  const [mode, setMode] = useState<LabelStyle["mode"]>("deboss");
  const [capHeightMm, setCapHeightMm] = useState(LABEL_DEFAULTS.capHeightMm);
  const [depthMm, setDepthMm] = useState(LABEL_DEFAULTS.depthMm);
  const [faces, setFaces] = useState<LabelFaceCandidate[] | null>(null);
  const [chosen, setChosen] = useState(0);
  const [picked, setPicked] = useState<Face | null>(null);
  const [du, setDu] = useState(0);
  const [dv, setDv] = useState(0);
  const [quarterTurns, setQuarterTurns] = useState(0);
  const [proposal, setProposal] = useState<LabelPreviewResult | null>(null);
  const [changed, setChanged] = useState(false);
  /** Counts proposals shown, so the camera turns to each new one. */
  const [shown, setShown] = useState(0);
  // The faces and the proposal belong to the shape they were computed on.
  // When the part changes under them (hollowed, drilled, undone), applying
  // the old proposal would put the OLD shape back, with a label on it.
  const [madeFor, setMadeFor] = useState(mesh);
  if (madeFor !== mesh) {
    setMadeFor(mesh);
    setFaces(null);
    setPicked(null);
    if (proposal) {
      setProposal(null);
      setChanged(true);
    }
  }

  const style: LabelStyle = { mode, capHeightMm, depthMm };
  const cleanText = text.trim().toUpperCase();
  const cells = kind === "text" ? Math.max(1, cleanText.length) : chars;
  const badChar = [...cleanText].find((ch) => ch !== " " && !"ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-./".includes(ch));
  const size = labelSizeMm(cells, style);
  /** Any change of a setting makes the proposal on screen a proposal for something else. */
  const touch = (): void => {
    if (proposal) {
      setProposal(null);
      setChanged(true);
      onPreview(null);
    }
  };
  const base: Face | null = picked ?? (faces && faces[chosen] ? { origin: faces[chosen].origin, normal: faces[chosen].normal, right: faces[chosen].right } : null);
  const face = (): Face | null => {
    if (!base) return null;
    let right = base.right;
    for (let i = 0; i < ((quarterTurns % 4) + 4) % 4; i++) right = cross(base.normal, right);
    const up = cross(base.normal, right);
    return { normal: base.normal, right, origin: [base.origin[0] + right[0] * du + up[0] * dv, base.origin[1] + right[1] * du + up[1] * dv, base.origin[2] + right[2] * du + up[2] * dv] };
  };

  const suggest = async (): Promise<void> => {
    const list = await onSuggest(cells, style);
    if (!list) return;
    setFaces(list);
    setChosen(0);
    setPicked(null);
    touch();
  };

  const build = async (): Promise<void> => {
    const f = face();
    if (!f) return;
    const sample = kind === "text" ? cleanText : "0123456789ABCDEF".slice(0, chars);
    const r = await onBuild(f, cells, style, sample);
    if (!r) return;
    setProposal(r);
    setShown((k) => k + 1);
    setChanged(false);
    onPreview(
      r.mesh
        ? {
            mesh: r.mesh,
            legendHe: kind === "text" ? "הצעה: התווית כפי שתיראה על החלק" : "הצעה: אזור התווית, עם מזהה לדוגמה. המזהה האמיתי נכתב לכל עותק בקינון",
            // Turn the view to the labelled face.
            extra: (
              <CameraFocus
                point={{ x: f.origin[0], y: f.origin[1], z: f.origin[2] }}
                from={{ x: f.normal[0], y: f.normal[1], z: f.normal[2] }}
                distanceMm={Math.max(30, size.widthMm * 4)}
                focusKey={shown + 1}
              />
            ),
          }
        : null
    );
  };

  const apply = async (): Promise<void> => {
    if (!proposal?.mesh || !proposal.placement) return;
    const where = faces && !picked && faces[chosen] ? faces[chosen].sideHe : "הפאה שנבחרה";
    const applied = proposal;
    // Withdrawn first: once the part changes, this proposal is history.
    onPreview(null);
    setProposal(null);
    setFaces(null);
    setPicked(null);
    if (kind === "text") {
      await onApplyText(applied.mesh as MeshData, cleanText, `התווית ״${cleanText}״ נוספה ב${where}, ${mode === "deboss" ? "בעומק" : "בגובה"} ${depthMm} מ״מ.`);
    } else onApplyField(applied.placement);
  };

  const fieldHe = (n: number): string => `נוסף אזור תווית ל-${n} תווים. המזהה ייכתב לכל עותק בשלב הייצוא של הקינון.`;
  return (
    <details className="rounded-lg border border-slate-200 p-3" data-testid="prep-label">
      <summary className="cursor-pointer max-lg:py-2.5 text-sm font-bold text-slate-700">
        תווית
        <span className="ms-2 text-xs font-normal text-slate-500">טקסט או מספר הזמנה על החלק, או מקום למזהה של כל עותק</span>
      </summary>
      <div className="mt-3 flex flex-col gap-3 text-sm">
        {field && (
          <Notice tone="ok" testId="prep-label-field">
            {fieldHe(field.chars)}{" "}
            <button type="button" className="underline" data-testid="prep-label-field-remove" onClick={() => onApplyField(null)}>
              הסר את האזור
            </button>
          </Notice>
        )}
        <label className="flex flex-col gap-1">
          <span className="text-slate-600">סוג</span>
          <select className="rounded-md border border-slate-300 px-2 py-1.5 max-lg:min-h-11" value={kind} data-testid="prep-label-kind" onChange={(e) => { setKind(e.target.value as "text" | "field"); touch(); setFaces(null); }}>
            <option value="text">טקסט קבוע</option>
            <option value="field">אזור למזהה של כל עותק (נכתב בקינון)</option>
          </select>
        </label>
        {kind === "text" ? (
          <label className="flex flex-col gap-1">
            <span className="text-slate-600">הטקסט</span>
            <input
              dir="ltr"
              className="rounded-md border border-slate-300 px-2 py-1.5 max-lg:min-h-11"
              value={text}
              maxLength={LABEL_DEFAULTS.maxChars}
              aria-invalid={!!badChar}
              data-testid="prep-label-text"
              onChange={(e) => { setText(e.target.value); touch(); setFaces(null); }}
            />
            <span className={`text-xs ${badChar ? "text-red-700" : "text-slate-400"}`} data-testid="prep-label-text-hint">
              {badChar ? `התו ״${badChar}״ אינו נתמך. ` : ""}אותיות לטיניות, ספרות והתווים - . / בלבד: אות עברית קטנה לא נקראת בהדפסה.
            </span>
          </label>
        ) : (
          <NumberInput labelHe="מקום למספר תווים" value={chars} min={3} max={16} step={1} onChange={(v) => { setChars(Math.round(v)); touch(); setFaces(null); }} testId="prep-label-chars" />
        )}
        <div role="radiogroup" aria-label="הטבעה או הבלטה" className="flex gap-1">
          {([["deboss", "הטבעה (שקוע)"], ["emboss", "הבלטה"]] as const).map(([id, labelHe]) => (
            <button key={id} type="button" role="radio" aria-checked={mode === id} data-testid={`prep-label-mode-${id}`} className={`flex-1 rounded-md px-2 py-1.5 max-lg:min-h-11 ${mode === id ? "bg-slate-800 text-white" : "bg-slate-100 text-slate-700"}`} onClick={() => { setMode(id); touch(); }}>
              {labelHe}
            </button>
          ))}
        </div>
        <p className="text-xs text-slate-400">הטבעה שורדת ניקוי בחול; הבלטה נשחקת בו.</p>
        <div className="grid grid-cols-2 gap-3">
          <NumberInput labelHe="גובה אות" unitHe="מ״מ" value={capHeightMm} min={2} max={10} step={0.5} onChange={(v) => { setCapHeightMm(v); touch(); setFaces(null); }} testId="prep-label-height" />
          <NumberInput labelHe={mode === "deboss" ? "עומק" : "גובה ההבלטה"} unitHe="מ״מ" value={depthMm} min={0.3} max={2} step={0.1} onChange={(v) => { setDepthMm(v); touch(); }} testId="prep-label-depth" />
        </div>
        <p className="text-xs text-slate-500" dir="rtl">
          גודל התווית: <span dir="ltr">{size.widthMm.toFixed(1)} × {size.heightMm.toFixed(1)} mm</span>
        </p>
        <SecondaryButton onClick={() => void suggest()} disabled={busy || !hasMesh || !!badChar || (kind === "text" && cleanText.length === 0)} testId="prep-label-suggest">
          הצע פאות לתווית
        </SecondaryButton>
        {faces && faces.length === 0 && (
          <Notice tone="warn" testId="prep-label-empty">
            אין פאה ישרה וגדולה מספיק לטקסט בגובה {capHeightMm} מ״מ. הקטינו את גובה האות ל-{LABEL_DEFAULTS.minCapHeightMm} מ״מ, או קצרו את הטקסט.
          </Notice>
        )}
        {faces && faces.length > 0 && (
          <div role="radiogroup" aria-label="פאה לתווית" className="flex flex-col gap-1.5" data-testid={desktop ? "prep-label-faces" : "prep-label-face-sheet"}>
            {faces.map((f, i) => (
              <div key={f.key} className={`flex items-center gap-2 rounded-md border p-2 ${!picked && chosen === i ? "border-blue-500 bg-blue-50" : "border-slate-200"}`}>
                <button type="button" role="radio" aria-checked={!picked && chosen === i} className="flex-1 text-start max-lg:min-h-11" data-testid={`prep-label-face-${i}`} onClick={() => { setChosen(i); setPicked(null); touch(); }}>
                  <span className="font-bold">{i + 1}. {f.sideHe}</span>
                  {i === 0 && <span className="ms-2 rounded bg-emerald-100 px-1.5 py-0.5 text-xs text-emerald-800">מומלצת</span>}
                  <span className="block text-xs text-slate-500" dir="rtl">
                    <span dir="ltr">{f.faceWidthMm.toFixed(0)}×{f.faceHeightMm.toFixed(0)} mm</span> · דופן <span dir="ltr">{Number.isFinite(f.wallMm) ? f.wallMm.toFixed(1) : "—"} mm</span>
                    {f.tiltDeg > LABEL_DEFAULTS.flatBelowDeg && f.tiltDeg < LABEL_DEFAULTS.shallowBelowDeg ? ` · נוטה ${f.tiltDeg.toFixed(0)}° מהמצע` : ""}
                  </span>
                </button>
                <button type="button" className="text-xs text-slate-500 underline max-lg:min-h-11" data-testid={`prep-label-face-ban-${i}`} onClick={() => { onBannedChange([...banned, f.key]); setFaces(faces.filter((x) => x.key !== f.key)); setChosen(0); touch(); }}>
                  אל תציע פאה זו
                </button>
              </div>
            ))}
          </div>
        )}
        {banned.length > 0 && (
          <p className="text-xs text-slate-500" data-testid="prep-label-banned">
            {banned.length === 1 ? "פאה אחת סומנה" : `${banned.length} פאות סומנו`} ״בלי תווית״.{" "}
            <button type="button" className="underline" data-testid="prep-label-unban" onClick={() => onBannedChange([])}>
              בטל את הסימון
            </button>
          </p>
        )}
        {desktop ? (
          <div className="flex items-center gap-2">
            <SecondaryButton
              testId="prep-label-pick"
              disabled={busy || !hasMesh}
              onClick={() =>
                onRequestPick(
                  picking
                    ? null
                    : (point, normal) => {
                        const n: V3 = [normal.x, normal.y, normal.z];
                        const ref: V3 = Math.abs(n[2]) > 0.9 ? [1, 0, 0] : [0, 0, 1];
                        // Read level: the reading direction is horizontal on a side face.
                        const r0 = cross(ref, n);
                        const len = Math.hypot(r0[0], r0[1], r0[2]) || 1;
                        const right: V3 = Math.abs(n[2]) > 0.9 ? [1, 0, 0] : [r0[0] / len, r0[1] / len, r0[2] / len];
                        setPicked({ origin: [point.x, point.y, point.z], normal: n, right });
                        onRequestPick(null);
                        touch();
                      }
                )
              }
            >
              {picking ? "בטל בחירה" : "בחר פאה על המודל"}
            </SecondaryButton>
            {picked && <span className="text-xs text-blue-800" data-testid="prep-label-picked">נבחרה פאה על המודל</span>}
          </div>
        ) : (
          <DesktopOnlyLine testId="prep-label-pick-desktop-only" whatHe="בחירת פאה אחרת על המודל." />
        )}
        {base && (
          <div className="grid grid-cols-3 gap-2">
            <NumberInput labelHe="הזזה אופקית" unitHe="מ״מ" value={du} min={-200} max={200} step={0.5} onChange={(v) => { setDu(v); touch(); }} testId="prep-label-u" />
            <NumberInput labelHe="הזזה אנכית" unitHe="מ״מ" value={dv} min={-200} max={200} step={0.5} onChange={(v) => { setDv(v); touch(); }} testId="prep-label-v" />
            <NumberInput labelHe="סיבוב" unitHe="°" value={quarterTurns * 90} min={0} max={270} step={90} onChange={(v) => { setQuarterTurns(Math.round(v / 90)); touch(); }} testId="prep-label-rot" />
          </div>
        )}
        {changed && !proposal && <p className="text-amber-800" data-testid="prep-label-stale">ההגדרות או החלק השתנו. הציגו הצעה מחדש.</p>}
        {base && !proposal?.mesh && (
          <SecondaryButton onClick={() => void build()} disabled={busy || !!badChar || (kind === "text" && cleanText.length === 0)} testId="prep-label-preview">
            הצג הצעה
          </SecondaryButton>
        )}
        {proposal?.refusedHe && (
          <Notice tone="error" testId="prep-label-refused">
            התווית לא נוספה: {proposal.refusedHe} החלק נשאר כפי שהיה.
          </Notice>
        )}
        {proposal?.mesh && proposal.check && (
          <>
            <table className="w-full border-collapse" data-testid="prep-label-proposal">
              <tbody>
                {(
                  [
                    [mode === "deboss" ? "עומק בפועל" : "גובה בפועל", `${depthMm.toFixed(2)} mm`],
                    ["עובי קו", `${proposal.check.strokeMm.toFixed(2)} mm`],
                    ["דופן שנשארת מאחור", `${Number.isFinite(proposal.check.wallLeftMm) ? proposal.check.wallLeftMm.toFixed(2) : "—"} mm`],
                    ["שינוי נפח", `${proposal.volumeChangeMm3.toFixed(1)} mm³`],
                  ] as const
                ).map(([k, v]) => (
                  <tr key={k}>
                    <td className="border border-slate-200 px-2 py-1">{k}</td>
                    <td className="border border-slate-200 px-2 py-1 font-bold" dir="ltr">{v}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <PrimaryButton onClick={() => void apply()} disabled={busy} testId="prep-label-apply">
              החל
            </PrimaryButton>
            <SecondaryButton onClick={() => { setProposal(null); onPreview(null); }} disabled={busy} testId="prep-label-discard">
              בטל הצעה
            </SecondaryButton>
          </>
        )}
      </div>
    </details>
  );
}
