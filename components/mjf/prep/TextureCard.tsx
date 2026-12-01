"use client";

/**
 * Texture card (F-14), desktop only: a pattern of dots, stripes or diamonds
 * raised from or sunk into one flat face picked on the model. On a phone the
 * card says so in one line; a part that already has a texture is shown and
 * exported as usual.
 */

import { useState } from "react";
import type { MeshData } from "@/lib/geometry/meshData";
import { TEXTURE_DEFAULTS, type TexturePattern, type TextureResult, type TextureSettings } from "@/lib/mjf/texture";
import { Notice, NumberInput, PrimaryButton, SecondaryButton } from "../ModuleShell";
import { DesktopOnlyLine } from "./useDesktop";
import type { ViewerPreview } from "./shared";

type V3 = [number, number, number];
const PATTERNS: { id: TexturePattern; labelHe: string }[] = [
  { id: "dots", labelHe: "נקודות" },
  { id: "stripes", labelHe: "פסים" },
  { id: "diamonds", labelHe: "יהלום" },
];

export function TextureCard({ desktop, busy, mesh, picking, onRequestPick, onBuild, onApply, onPreview }: {
  desktop: boolean;
  busy: boolean;
  /** The part as it is now; a proposal made for another shape is dropped. */
  mesh: MeshData | null;
  picking: boolean;
  onRequestPick: (handler: ((point: { x: number; y: number; z: number }, normal: { x: number; y: number; z: number }) => void) | null) => void;
  onBuild: (face: { origin: V3; normal: V3 }, settings: TextureSettings) => Promise<TextureResult | null>;
  onApply: (mesh: MeshData, labelHe: string, noteHe: string) => Promise<void>;
  onPreview: (preview: ViewerPreview | null) => void;
}) {
  const [pattern, setPattern] = useState<TexturePattern>("dots");
  const [raised, setRaised] = useState(true);
  const [depthMm, setDepthMm] = useState(TEXTURE_DEFAULTS.depthMm);
  const [pitchMm, setPitchMm] = useState(TEXTURE_DEFAULTS.pitchMm);
  const [face, setFace] = useState<{ origin: V3; normal: V3 } | null>(null);
  const [proposal, setProposal] = useState<TextureResult | null>(null);
  const [changed, setChanged] = useState(false);
  const hasMesh = !!mesh;
  // A picked face and a proposal belong to the shape they were made on.
  const [madeFor, setMadeFor] = useState(mesh);
  if (madeFor !== mesh) {
    setMadeFor(mesh);
    setFace(null);
    if (proposal) {
      setProposal(null);
      setChanged(true);
    }
  }
  const touch = (): void => {
    if (proposal) setChanged(true);
    setProposal(null);
    onPreview(null);
  };
  const name = PATTERNS.find((p) => p.id === pattern)?.labelHe ?? "";

  const body = !desktop ? (
    <DesktopOnlyLine testId="prep-texture-desktop-only" whatHe="הוספת טקסטורה לפאות." />
  ) : (
    <div className="flex flex-col gap-3 text-sm">
      <div role="radiogroup" aria-label="דוגמה" className="flex gap-1" data-testid="prep-texture-pattern">
        {PATTERNS.map((p) => (
          <button key={p.id} type="button" role="radio" aria-checked={pattern === p.id} data-testid={`prep-texture-pattern-${p.id}`} className={`flex-1 rounded-md px-2 py-1.5 ${pattern === p.id ? "bg-slate-800 text-white" : "bg-slate-100 text-slate-700"}`} onClick={() => { setPattern(p.id); touch(); }}>
            {p.labelHe}
          </button>
        ))}
      </div>
      <div role="radiogroup" aria-label="בולט או שקוע" className="flex gap-1" data-testid="prep-texture-dir">
        {([[true, "בולט"], [false, "שקוע"]] as const).map(([value, labelHe]) => (
          <button key={labelHe} type="button" role="radio" aria-checked={raised === value} data-testid={`prep-texture-dir-${value ? "raised" : "sunk"}`} className={`flex-1 rounded-md px-2 py-1.5 ${raised === value ? "bg-slate-800 text-white" : "bg-slate-100 text-slate-700"}`} onClick={() => { setRaised(value); touch(); }}>
            {labelHe}
          </button>
        ))}
      </div>
      <div className="grid grid-cols-2 gap-3">
        <NumberInput labelHe="עומק" unitHe="מ״מ" value={depthMm} min={TEXTURE_DEFAULTS.minDepthMm} max={TEXTURE_DEFAULTS.maxDepthMm} step={0.1} onChange={(v) => { setDepthMm(v); touch(); }} testId="prep-texture-depth" />
        <NumberInput labelHe="פסיעה" unitHe="מ״מ" value={pitchMm} min={TEXTURE_DEFAULTS.minPitchMm} max={10} step={0.5} onChange={(v) => { setPitchMm(v); touch(); }} testId="prep-texture-pitch" />
      </div>
      <div className="flex items-center gap-2">
        <SecondaryButton
          testId="prep-texture-pick"
          disabled={busy || !hasMesh}
          onClick={() =>
            onRequestPick(
              picking
                ? null
                : (point, normal) => {
                    setFace({ origin: [point.x, point.y, point.z], normal: [normal.x, normal.y, normal.z] });
                    onRequestPick(null);
                    touch();
                  }
            )
          }
        >
          {picking ? "בטל בחירה" : face ? "בחר פאה אחרת" : "בחר פאה"}
        </SecondaryButton>
        <span className="text-xs text-slate-500" data-testid="prep-texture-face">{picking ? "הקישו על פאה ישרה בחלק" : face ? "נבחרה פאה אחת" : "טקסטורה אפשרית רק על פאה ישרה"}</span>
        {face && (
          <button type="button" className="text-xs text-blue-700 underline" data-testid="prep-texture-clear" onClick={() => { setFace(null); touch(); }}>
            נקה בחירה
          </button>
        )}
      </div>
      {changed && !proposal && <p className="text-amber-800" data-testid="prep-texture-stale">ההגדרות או החלק השתנו. {face ? "הציגו הצעה מחדש." : "בחרו פאה והציגו הצעה מחדש."}</p>}
      {face && !proposal?.mesh && (
        <SecondaryButton
          testId="prep-texture-preview"
          disabled={busy}
          onClick={() =>
            void onBuild(face, { pattern, raised, depthMm, pitchMm }).then((r) => {
              if (!r) return;
              setProposal(r);
              setChanged(false);
              onPreview(r.mesh ? { mesh: r.mesh, legendHe: `הצעה: ${name} ${raised ? "בולטות" : "שקועות"} על הפאה שנבחרה` } : null);
            })
          }
        >
          הצג הצעה
        </SecondaryButton>
      )}
      {proposal?.refusedHe && (
        <Notice tone="error" testId="prep-texture-refused">
          הטקסטורה לא נוספה: {proposal.refusedHe} החלק נשאר כפי שהיה.
        </Notice>
      )}
      {proposal?.mesh && (
        <>
          <table className="w-full border-collapse" data-testid="prep-texture-proposal">
            <tbody>
              {(
                [
                  ["מספר איברים", proposal.elements.toLocaleString("en-US")],
                  ["דופן מינימלית אחרי", `${Number.isFinite(proposal.wallLeftMm) ? proposal.wallLeftMm.toFixed(2) : "—"} mm`],
                  ["שינוי נפח", `${proposal.volumeChangeMm3.toFixed(1)} mm³`],
                  ["משולשים שנוספו", proposal.trianglesAdded.toLocaleString("en-US")],
                ] as const
              ).map(([k, v]) => (
                <tr key={k}>
                  <td className="border border-slate-200 px-2 py-1">{k}</td>
                  <td className="border border-slate-200 px-2 py-1 font-bold" dir="ltr">{v}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <PrimaryButton
            testId="prep-texture-apply"
            disabled={busy}
            onClick={() => {
              const m = proposal.mesh as MeshData;
              const note = `נוספה טקסטורת ${name} ${raised ? "בולטת" : "שקועה"}: ${proposal.elements} איברים בעומק ${depthMm} מ״מ ובפסיעה ${pitchMm} מ״מ.`;
              setProposal(null);
              setFace(null);
              void onApply(m, `טקסטורה: ${name}`, note);
            }}
          >
            החל
          </PrimaryButton>
          <SecondaryButton testId="prep-texture-discard" disabled={busy} onClick={() => { setProposal(null); onPreview(null); }}>
            בטל הצעה
          </SecondaryButton>
        </>
      )}
    </div>
  );
  return (
    <details className="rounded-lg border border-slate-200 p-3" data-testid="prep-texture">
      <summary className="cursor-pointer max-lg:py-2.5 text-sm font-bold text-slate-700">
        טקסטורה
        <span className="ms-2 text-xs font-normal text-slate-500">דוגמה של נקודות, פסים או יהלומים על פאה ישרה</span>
      </summary>
      <div className="mt-3">{body}</div>
    </details>
  );
}
