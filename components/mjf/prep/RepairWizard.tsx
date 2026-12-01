"use client";

/**
 * Repair wizard (F-04) with the shrink-wrap (F-03) as its last stage.
 *
 * Four stages in a fixed order: diagnose → standard repair → close holes →
 * shrink-wrap. Each shows what it measured before and after. The first three
 * never move a surface. The shrink-wrap changes the customer's geometry, so
 * it is only ever a PROPOSAL: deviation map, volume change, the list of what
 * closed, an explicit acknowledgement, and a button whose name says what it
 * does. There is no "fix everything" button.
 */

import { useEffect, useMemo, useState, type ReactNode } from "react";
import { downloadBlob } from "@/lib/export/download";
import type { MeshData } from "@/lib/geometry/meshData";
import type { RepairDiagnosis } from "@/lib/mjf/repairWizard";
import { SHRINK_WRAP_DEFAULTS, smallestWrapVoxelMm, type ShrinkWrapResult } from "@/lib/mjf/shrinkWrap";
import { Notice, NumberInput, PrimaryButton, SecondaryButton } from "../ModuleShell";
import { MeshOutline } from "./MeshOutline";
import type { ViewerPreview } from "./shared";

type StageState = "waiting" | "running" | "ok" | "partial" | "skipped";
const STATE_HE: Record<StageState, string> = { waiting: "ממתין", running: "רץ", ok: "הצליח", partial: "לא הספיק", skipped: "דולג" };
const STATE_CLASS: Record<StageState, string> = {
  waiting: "bg-slate-100 text-slate-600",
  running: "bg-blue-100 text-blue-800",
  ok: "bg-emerald-100 text-emerald-800",
  partial: "bg-amber-100 text-amber-900",
  skipped: "bg-slate-100 text-slate-400",
};

interface StageOutput {
  mesh: MeshData;
  changed: boolean;
  notesHe: string[];
  diagnosis: RepairDiagnosis;
}

export interface RepairWizardProps {
  /** The part as it is now. */
  mesh: MeshData;
  /** Its size, for the smallest voxel the wrap can use. */
  sizeMm: { x: number; y: number; z: number };
  busy: boolean;
  /** Progress and message of the module, already rendered. */
  status: ReactNode;
  onDiagnose: (mesh: MeshData) => Promise<RepairDiagnosis | null>;
  onStage: (mesh: MeshData, stage: "standard" | "holes") => Promise<StageOutput | null>;
  onWrap: (mesh: MeshData, voxelMm: number) => Promise<ShrinkWrapResult | null>;
  /** Replace the part. `customerChangeHe` marks a change the customer must approve. */
  onCommit: (labelHe: string, mesh: MeshData, noteHe: string, customerChangeHe?: string) => Promise<void>;
  onPreview: (preview: ViewerPreview | null) => void;
  onFocus: (point: { x: number; y: number; z: number }) => void;
  onBack: () => void;
}

const ROWS: { key: keyof RepairDiagnosis; labelHe: string }[] = [
  { key: "openEdges", labelHe: "קצוות פתוחים" },
  { key: "holes", labelHe: "חורים" },
  { key: "nonManifoldEdges", labelHe: "קצוות משותפים ל-3 פאות" },
  { key: "flippedEdges", labelHe: "פאות בכיוון הפוך" },
  { key: "selfIntersections", labelHe: "חיתוכים עצמיים" },
  { key: "bodies", labelHe: "גופים" },
];

const n = (v: number): string => v.toLocaleString("en-US");

/** Grey below 0.05 mm, through yellow, to red at one voxel and above. */
export function deviationColors(deviationMm: Float32Array, voxelMm: number): Float32Array {
  const out = new Float32Array(deviationMm.length * 3);
  for (let t = 0; t < deviationMm.length; t++) {
    const d = deviationMm[t];
    let c: [number, number, number];
    if (d < 0.05) c = [0.62, 0.66, 0.72];
    else {
      const k = Math.min(1, (d - 0.05) / Math.max(1e-6, voxelMm - 0.05));
      c = k < 0.5 ? [0.95, 0.85, 0.2] : k < 1 ? [0.96, 0.85 - (k - 0.5) * 1.3, 0.12] : [0.86, 0.15, 0.15];
    }
    out.set(c, t * 3);
  }
  return out;
}

function DiagnosisTable({ before, after, testId }: { before: RepairDiagnosis; after?: RepairDiagnosis; testId: string }) {
  return (
    <table className="mt-2 w-full border-collapse text-sm" data-testid={testId}>
      <thead>
        <tr className="bg-slate-50 text-xs text-slate-500">
          <th className="border border-slate-200 px-2 py-1 text-start">מדד</th>
          <th className="border border-slate-200 px-2 py-1 text-start">{after ? "לפני" : "נמצא"}</th>
          {after && <th className="border border-slate-200 px-2 py-1 text-start">אחרי</th>}
        </tr>
      </thead>
      <tbody>
        {ROWS.map((r) => (
          <tr key={r.key}>
            <td className="border border-slate-200 px-2 py-1">{r.labelHe}</td>
            <td className="border border-slate-200 px-2 py-1" dir="ltr">{n(before[r.key] as number)}</td>
            {after && <td className="border border-slate-200 px-2 py-1 font-bold" dir="ltr">{n(after[r.key] as number)}</td>}
          </tr>
        ))}
        {after && (
          <tr>
            <td className="border border-slate-200 px-2 py-1">נפח</td>
            <td className="border border-slate-200 px-2 py-1" dir="ltr">{(before.volumeMm3 / 1000).toFixed(2)} cm³</td>
            <td className="border border-slate-200 px-2 py-1 font-bold" dir="ltr">{(after.volumeMm3 / 1000).toFixed(2)} cm³</td>
          </tr>
        )}
      </tbody>
    </table>
  );
}

export function RepairWizard(props: RepairWizardProps) {
  const { mesh, sizeMm, busy, status, onDiagnose, onStage, onWrap, onCommit, onPreview, onFocus, onBack } = props;
  const [initial, setInitial] = useState<RepairDiagnosis | null>(null);
  const [basic, setBasic] = useState<StageOutput | null>(null);
  const [holes, setHoles] = useState<StageOutput | null>(null);
  const [running, setRunning] = useState<"basic" | "holes" | "wrap" | null>(null);
  const [wrapOpen, setWrapOpen] = useState(false);
  const floorMm = useMemo(() => smallestWrapVoxelMm(sizeMm), [sizeMm]);
  const [voxelMm, setVoxelMm] = useState(() => Math.max(SHRINK_WRAP_DEFAULTS.voxelMm, smallestWrapVoxelMm(sizeMm)));
  const [proposal, setProposal] = useState<{ result: ShrinkWrapResult; base: MeshData; voxelMm: number } | null>(null);
  const [view, setView] = useState<"wrap" | "source" | "both">("wrap");
  const [ack, setAck] = useState(false);
  const [wrapped, setWrapped] = useState<RepairDiagnosis | null>(null);

  // Diagnose once, on opening. The stages report their own diagnosis after.
  useEffect(() => {
    let alive = true;
    void onDiagnose(mesh).then((d) => {
      if (alive && d) setInitial(d);
    });
    return () => {
      alive = false;
    };
    // Runs once: later diagnoses come back with each stage.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const latest = wrapped ?? holes?.diagnosis ?? basic?.diagnosis ?? initial;
  const sound = latest?.sound ?? false;
  const stale = proposal !== null && (proposal.base !== mesh || proposal.voxelMm !== voxelMm);

  const showProposal = (p: { result: ShrinkWrapResult; base: MeshData }, which: "wrap" | "source" | "both"): void => {
    const r = p.result;
    if (!r.mesh || !r.deviationMm) return onPreview(null);
    if (which === "source") return onPreview(null);
    onPreview({
      mesh: r.mesh,
      triangleColors: deviationColors(r.deviationMm, r.voxelMm),
      legendHe: `מפת סטייה (מה נוסף: מרחק המעטפת מהמקור) · אפור: מתחת ל-0.05 מ״מ · צהוב עד אדום: עד ${r.voxelMm.toFixed(2)} מ״מ (ווקסל אחד) ומעלה`,
      extra: which === "both" ? <MeshOutline mesh={p.base} /> : undefined,
    });
  };

  const runStage = async (stage: "standard" | "holes"): Promise<void> => {
    setRunning(stage === "standard" ? "basic" : "holes");
    const r = await onStage(mesh, stage);
    setRunning(null);
    if (!r) return;
    if (stage === "standard") setBasic(r);
    else setHoles(r);
    if (r.changed) {
      await onCommit(
        stage === "standard" ? "תיקון רשת רגיל" : "סגירת חורים ברשת",
        r.mesh,
        r.diagnosis.sound ? "הרשת סגורה ותקינה. אין צורך בשלבים הבאים של האשף; בדיקת החלק רצה מחדש." : `${r.notesHe.join(". ")}.`,
        // Closing a hole invents a patch of surface the customer did not draw.
        stage === "holes" ? `סגירת חורים ברשת (${r.notesHe[0]})` : undefined
      );
    }
  };

  const runWrap = async (): Promise<void> => {
    setRunning("wrap");
    setAck(false);
    const r = await onWrap(mesh, voxelMm);
    setRunning(null);
    if (!r) return;
    const next = { result: r, base: mesh, voxelMm };
    setProposal(next);
    setView("wrap");
    showProposal(next, "wrap");
  };

  const discard = (): void => {
    setProposal(null);
    setAck(false);
    onPreview(null);
  };

  const applyWrap = async (): Promise<void> => {
    if (!proposal?.result.mesh || !ack) return;
    const r = proposal.result;
    const wrap = r.mesh as MeshData;
    const dv = r.volumeAfterMm3 - r.volumeBeforeMm3;
    const summary = `אבד מהמקור עד ${r.originalToWrapMm.toFixed(2)} מ״מ, נוסף עליו עד ${r.wrapToOriginalMm.toFixed(2)} מ״מ, שינוי נפח ${(dv / 1000).toFixed(2)} סמ״ק, ${r.closed.length} פרטים נסגרו, ווקסל ${r.voxelMm.toFixed(2)} מ״מ`;
    onPreview(null);
    setProposal(null);
    // Diagnosed BEFORE the part is replaced: the note about the replacement
    // is then the last word on screen, not wiped by the diagnosis job.
    const d = await onDiagnose(wrap);
    await onCommit(`עטיפה מחדש (ווקסל ${r.voxelMm.toFixed(2)} מ״מ)`, wrap, `החלק הוחלף במעטפת. ${summary}.`, `עטיפה מחדש: ${summary}`);
    if (d) setWrapped(d);
  };

  const basicState: StageState = running === "basic" ? "running" : basic ? (basic.diagnosis.sound ? "ok" : "partial") : initial?.sound ? "skipped" : "waiting";
  // Nothing to close: the mesh is shut and what is wrong with it is something
  // else (it cuts through itself). The stage is skipped, not run for show.
  const noHoles = !!basic && !basic.diagnosis.sound && basic.diagnosis.holes === 0;
  const beforeWrap = holes?.diagnosis ?? (noHoles ? basic?.diagnosis : undefined);
  const holesState: StageState =
    running === "holes" ? "running" : holes ? (holes.diagnosis.sound ? "ok" : "partial") : (basic?.diagnosis.sound ?? initial?.sound) || noHoles ? "skipped" : "waiting";
  const wrapState: StageState =
    running === "wrap" ? "running" : wrapped ? (wrapped.sound ? "ok" : "partial") : proposal?.result.refusedHe ? "partial" : sound ? "skipped" : "waiting";
  const active = !initial ? 1 : sound ? 0 : !basic ? 2 : !holes && !noHoles ? 3 : 4;

  const stage = (index: number, titleHe: string, state: StageState, body: ReactNode) => (
    <li className="rounded-md border border-slate-200 p-3" aria-current={active === index ? "step" : undefined} data-testid={`prep-repair-stage-${index}`}>
      <p className="flex items-center gap-2 text-sm font-bold">
        <span className="flex h-5 w-5 flex-none items-center justify-center rounded-full bg-slate-200 text-xs">{index}</span>
        {titleHe}
        <span className={`ms-auto rounded px-1.5 py-0.5 text-xs font-normal ${STATE_CLASS[state]}`} data-testid={`prep-repair-state-${index}`}>
          {STATE_HE[state]}
        </span>
      </p>
      {body}
    </li>
  );

  const r = proposal?.result ?? null;
  return (
    <div className="flex flex-col gap-3" data-testid="prep-repair">
      <button type="button" className="self-start text-sm text-blue-700 underline max-lg:min-h-11" data-testid="prep-repair-back" onClick={() => { onPreview(null); onBack(); }}>
        ‹ חזרה לממצאים
      </button>
      {status}
      {sound && (
        <Notice tone="ok" testId="prep-repair-sound">
          הרשת סגורה ותקינה. אין צורך בשלבים הבאים. שאר הממצאים (דפנות, אבקה כלואה) נבדקים מחדש בשלב ״בדיקה״.
        </Notice>
      )}
      <ol className="flex flex-col gap-2">
        {stage(
          1,
          "אבחון",
          initial ? "ok" : "running",
          initial ? <DiagnosisTable before={initial} testId="prep-repair-diagnosis" /> : <p className="mt-1 text-sm text-slate-500">מאבחן את הרשת…</p>
        )}
        {stage(
          2,
          "תיקון רגיל",
          basicState,
          <>
            <p className="mt-1 text-xs leading-relaxed text-slate-500">מאחה קודקודים כפולים, מסיר משולשים בלי שטח ומיישר את כיווני הפאות. אינו מזיז ואינו מוסיף משטח.</p>
            {basic && initial && (
              <>
                <DiagnosisTable before={initial} after={basic.diagnosis} testId="prep-repair-basic-result" />
                <p className="mt-1 text-sm text-slate-600">{basic.notesHe.join(" · ")}</p>
              </>
            )}
            {!basic && initial && !initial.sound && (
              <div className="mt-2">
                <PrimaryButton onClick={() => void runStage("standard")} disabled={busy} testId="prep-repair-run-basic">
                  תקן
                </PrimaryButton>
              </div>
            )}
          </>
        )}
        {stage(
          3,
          "סגירת חורים",
          holesState,
          <>
            <p className="mt-1 text-xs leading-relaxed text-slate-500">סוגר כל פתח בטלאי של משולשים. הטלאי הוא משטח שלא היה בקובץ, ולכן השינוי נרשם לאישור מול הלקוח.</p>
            {holes && basic && (
              <>
                <DiagnosisTable before={basic.diagnosis} after={holes.diagnosis} testId="prep-repair-holes-result" />
                <p className="mt-1 text-sm text-slate-600">{holes.notesHe.join(" · ")}</p>
                {holes.diagnosis.holeList.slice(0, 5).map((h, i) => (
                  <p key={i} className="mt-1 flex items-center gap-2 text-sm">
                    <span>חור פתוח בהיקף {h.perimeterMm.toFixed(1)} מ״מ</span>
                    <button type="button" className="text-blue-700 underline max-lg:min-h-11" onClick={() => onFocus(h.center)}>
                      הצג
                    </button>
                  </p>
                ))}
              </>
            )}
            {noHoles && <p className="mt-1 text-sm text-slate-600" data-testid="prep-repair-no-holes">ברשת אין חורים לסגור. מה שנשאר (חיתוכים עצמיים) נפתר רק בעטיפה מחדש.</p>}
            {basic && !basic.diagnosis.sound && !holes && !noHoles && (
              <div className="mt-2">
                <PrimaryButton onClick={() => void runStage("holes")} disabled={busy} testId="prep-repair-run-holes">
                  המשך: סגור חורים
                </PrimaryButton>
              </div>
            )}
          </>
        )}
        {stage(
          4,
          "עטיפה מחדש (ShrinkWrap)",
          wrapState,
          <>
            {beforeWrap && !beforeWrap.sound && !wrapOpen && !wrapped && (
              <div className="mt-2">
                <SecondaryButton onClick={() => setWrapOpen(true)} disabled={busy} testId="prep-repair-to-wrap">
                  המשך: עטיפה מחדש
                </SecondaryButton>
              </div>
            )}
            {wrapOpen && !wrapped && (
              <div className="mt-2 flex flex-col gap-2" data-testid="prep-wrap">
                <p className="text-sm leading-relaxed text-slate-700">
                  העטיפה בונה משטח חדש סביב החלק. היא סוגרת כל רשת, אבל גם מעגלת פינות וסוגרת חריצים צרים. זה שינוי בגאומטריה של הלקוח, ולכן הוא דורש את אישורכם.
                </p>
                <NumberInput
                  labelHe="גודל הווקסל"
                  unitHe="מ״מ"
                  value={voxelMm}
                  min={Math.max(0.05, floorMm)}
                  max={Math.max(1, floorMm)}
                  step={0.05}
                  onChange={setVoxelMm}
                  testId="prep-wrap-voxel"
                  hintHe={`קטן יותר = נאמן יותר למקור, ואיטי יותר. פתחים וחריצים צרים מ-${(voxelMm * 2 * SHRINK_WRAP_DEFAULTS.closingRadiusVoxels).toFixed(2)} מ״מ נסגרים.`}
                />
                {floorMm > SHRINK_WRAP_DEFAULTS.voxelMm && (
                  <Notice tone="warn" testId="prep-wrap-voxel-warning">
                    החלק גדול: הווקסל הקטן ביותר האפשרי הוא {floorMm.toFixed(2)} מ״מ, ולא {SHRINK_WRAP_DEFAULTS.voxelMm} מ״מ. דפנות ופרטים דקים מ-{floorMm.toFixed(2)} מ״מ ייעלמו, ופתחים וחריצים צרים מ-{(floorMm * 2 * SHRINK_WRAP_DEFAULTS.closingRadiusVoxels).toFixed(2)} מ״מ ייסגרו.
                  </Notice>
                )}
                {(!proposal || stale) && (
                  <>
                    {stale && <p className="text-sm text-amber-800">ההגדרות השתנו. הציגו הצעה מחדש.</p>}
                    <SecondaryButton onClick={() => void runWrap()} disabled={busy} testId="prep-wrap-preview">
                      הצג הצעה
                    </SecondaryButton>
                  </>
                )}
                {r && !stale && r.refusedHe && (
                  <Notice tone="error" testId="prep-wrap-refused">
                    {r.refusedHe} החלק נשאר כפי שהיה.
                  </Notice>
                )}
                {r && !stale && r.mesh && (
                  <div className="flex flex-col gap-2 rounded-md border border-blue-200 bg-blue-50/40 p-3" data-testid="prep-wrap-proposal">
                    <table className="w-full border-collapse text-sm">
                      <tbody>
                        <tr>
                          <td className="border border-slate-200 px-2 py-1">
                            מה אבד: המרחק הגדול ביותר מנקודה על המקור אל המעטפת
                            <span className="block text-xs text-slate-500">נקודה שהמעטפת מכסה (דופן של חור שנסגר) נספרת כאפס. מעל ווקסל אחד ההצעה נדחית.</span>
                          </td>
                          <td className="border border-slate-200 px-2 py-1 font-bold" dir="ltr" data-testid="prep-wrap-dev-out">{r.originalToWrapMm.toFixed(2)} mm</td>
                        </tr>
                        <tr>
                          <td className="border border-slate-200 px-2 py-1">
                            מה נוסף: המרחק הגדול ביותר מנקודה על המעטפת אל המקור
                            <span className="block text-xs text-slate-500">גדול במקום שבו נסגר חור, חריץ או חלל; זה המספר שמפת הצבעים מציגה.</span>
                          </td>
                          <td className="border border-slate-200 px-2 py-1 font-bold" dir="ltr" data-testid="prep-wrap-dev-in">{r.wrapToOriginalMm.toFixed(2)} mm</td>
                        </tr>
                        <tr>
                          <td className="border border-slate-200 px-2 py-1">גודל הווקסל</td>
                          <td className="border border-slate-200 px-2 py-1" dir="ltr">{r.voxelMm.toFixed(2)} mm</td>
                        </tr>
                        <tr>
                          <td className="border border-slate-200 px-2 py-1">שינוי נפח{r.volumeBeforeReliable ? "" : " (הנפח המקורי מקורב: הרשת פתוחה)"}</td>
                          <td className="border border-slate-200 px-2 py-1" dir="ltr" data-testid="prep-wrap-volume">
                            {((r.volumeAfterMm3 - r.volumeBeforeMm3) / 1000).toFixed(2)} cm³
                            {r.volumeBeforeMm3 > 0 ? ` (${(((r.volumeAfterMm3 - r.volumeBeforeMm3) / r.volumeBeforeMm3) * 100).toFixed(1)}%)` : ""}
                          </td>
                        </tr>
                        <tr>
                          <td className="border border-slate-200 px-2 py-1">משולשים במעטפת</td>
                          <td className="border border-slate-200 px-2 py-1" dir="ltr">{n(r.triangleCount)}</td>
                        </tr>
                      </tbody>
                    </table>
                    <div>
                      <p className="text-sm font-bold text-slate-700">מה נסגר</p>
                      {r.closed.length === 0 ? (
                        <p className="text-sm text-slate-600" data-testid="prep-wrap-closed-list">לא נמצא חור, חריץ או חלל שנסגר.</p>
                      ) : (
                        <ul className="flex flex-col gap-1 text-sm" data-testid="prep-wrap-closed-list">
                          {r.closed.map((c, i) => (
                            <li key={i} className="flex items-center gap-2">
                              <span>{c.labelHe}</span>
                              <button type="button" className="text-blue-700 underline max-lg:min-h-11" data-testid={`prep-wrap-closed-show-${i}`} onClick={() => onFocus(c.at)}>
                                הצג
                              </button>
                            </li>
                          ))}
                        </ul>
                      )}
                      {!r.closedListComplete && <p className="mt-1 text-xs text-slate-500">הרשת המקורית פתוחה, ולכן הרשימה נבנתה מהמשטח בלבד וייתכן שאינה מלאה. בדקו את מפת הסטייה.</p>}
                    </div>
                    <div role="radiogroup" aria-label="מה מוצג" className="flex gap-1" data-testid="prep-wrap-view">
                      {([["source", "מקור"], ["wrap", "מעטפת"], ["both", "שניהם"]] as const).map(([id, labelHe]) => (
                        <button
                          key={id}
                          type="button"
                          role="radio"
                          aria-checked={view === id}
                          data-testid={`prep-wrap-view-${id}`}
                          className={`flex-1 rounded-md px-2 py-1.5 text-sm max-lg:min-h-11 ${view === id ? "bg-slate-800 text-white" : "bg-slate-100 text-slate-700"}`}
                          onClick={() => {
                            setView(id);
                            if (proposal) showProposal(proposal, id);
                          }}
                        >
                          {labelHe}
                        </button>
                      ))}
                    </div>
                    <label className="flex items-start gap-2 text-sm">
                      <input type="checkbox" className="mt-1" checked={ack} onChange={(e) => setAck(e.target.checked)} data-testid="prep-wrap-ack" />
                      <span>ראיתי את מפת הסטייה ואת רשימת מה שנסגר, והשינוי מקובל.</span>
                    </label>
                    <PrimaryButton onClick={() => void applyWrap()} disabled={busy || !ack} testId="prep-wrap-apply">
                      החלף את החלק במעטפת
                    </PrimaryButton>
                    <SecondaryButton onClick={discard} disabled={busy} testId="prep-wrap-discard">
                      בטל הצעה
                    </SecondaryButton>
                  </div>
                )}
              </div>
            )}
            {wrapped && beforeWrap && <DiagnosisTable before={beforeWrap} after={wrapped} testId="prep-repair-wrap-result" />}
          </>
        )}
      </ol>
      {sound && (
        <PrimaryButton onClick={() => { onPreview(null); onBack(); }} disabled={busy} testId="prep-repair-done">
          סיים וחזור לבדיקה
        </PrimaryButton>
      )}
      {latest && !sound && (wrapped || r?.refusedHe) && (
        <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm" data-testid="prep-repair-summary">
          <p className="font-bold text-amber-900">לא נשאר מה לנסות אוטומטית. מה שנשאר:</p>
          <ul className="mt-1 list-disc ps-5 text-amber-900">
            {ROWS.filter((row) => row.key !== "bodies" && (latest[row.key] as number) > 0).map((row) => (
              <li key={row.key}>
                {row.labelHe}: {n(latest[row.key] as number)}
              </li>
            ))}
            {!latest.kernelAccepts && <li>ליבת הגאומטריה אינה מקבלת את הרשת כגוף סגור</li>}
          </ul>
          <p className="mt-1 text-amber-900">בקשו מהלקוח קובץ תקין, או תקנו את הקובץ בתוכנת התכן.</p>
          <div className="mt-2">
            <SecondaryButton
              testId="prep-repair-report"
              onClick={() =>
                downloadBlob(
                  new Blob([JSON.stringify({ initial, afterStandardRepair: basic?.diagnosis, afterHoleClosing: holes?.diagnosis, afterShrinkWrap: wrapped, shrinkWrapRefusal: r?.refusedHe ?? null }, null, 2)], { type: "application/json" }),
                  "repair-diagnosis.json"
                )
              }
            >
              הורד דוח אבחון
            </SecondaryButton>
          </div>
        </div>
      )}
    </div>
  );
}
