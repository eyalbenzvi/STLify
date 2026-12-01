"use client";

/**
 * Module 1 — part preparation for MJF (docs/MJF-PLAN.md §4 and §8א).
 *
 * Five steps: load → check → improve → strength → export. Every finding
 * comes with an explanation and, where one exists, the action that fixes
 * it; every action that changes the part shows before/after numbers and can
 * be undone. A part that is already fine goes straight from the check to the
 * export: the tool does not push a customer's geometry toward being changed.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useWakeLock } from "@/lib/ui/useWakeLock";
import type { MeshData } from "@/lib/geometry/meshData";
import { downloadBlob } from "@/lib/export/download";
import { meshDataToBinaryStl } from "@/lib/export/stlData";
import type { Finding, PartReport } from "@/lib/mjf/checks";
import { runMjfJob, MjfJobCancelled, type MjfJobHandle } from "@/lib/mjf/client";
import { standalonePartEstimate } from "@/lib/mjf/cost";
import { HE } from "@/lib/mjf/hebrew";
import type { LabelPlacement } from "@/lib/mjf/labels";
import { latticeFillFraction, type DrainSide, type LatticeKind } from "@/lib/mjf/lighten";
import { adviseOrientation } from "@/lib/mjf/orientationAdvice";
import {
  DEFAULT_PREP,
  EMPTY_COST_RATES,
  MJF_MATERIALS,
  designRulesFor,
  getMjfMaterial,
  type MjfCostRates,
  type MjfDesignRules,
} from "@/lib/mjf/profiles";
import { PREP_RULES_KEY } from "@/lib/parts/keys/prep";
import { UNIT_LABEL_HE, UNIT_SCALE, type LengthUnit, type UnitGuess } from "@/lib/mjf/units";
import { ORIENTATIONS, rotateMesh } from "@/lib/nesting/orientations";
import { importErrorTextHe, loadPartFile, loadStlBuffer, PART_FILE_ACCEPT, toMillimetres, type LoadedPart } from "@/lib/parts/intake";
import {
  MJF_PREFS_KEY,
  NEST_POOL_KEY,
  PREP_HANDOFF_KEY,
  PREP_RETURN_KEY,
  PREP_SESSION_KEY,
  storeDelete,
  storeGet,
  storeSet,
} from "@/lib/parts/poolStore";
import { SCENARIO_PRESETS, type BoxSide, type RegionPreview, type StrengthResult, type StrengthScenario } from "@/lib/strength";
import { MjfViewer, type ViewerMarker } from "./MjfViewer";
import { newId, type PoolPart } from "./nestPool";
import { StepImportPanel } from "./StepImportPanel";
import {
  DropZone,
  JobProgress,
  Kpi,
  ModuleShell,
  Notice,
  PrimaryButton,
  SecondaryButton,
  type StepDef,
} from "./ModuleShell";
import { CameraFocus } from "./prep/CameraFocus";
import { CutCard } from "./prep/CutCard";
import { DrainCard } from "./prep/DrainCard";
import { CostEstimateCard, ExportPanel } from "./prep/ExportPanel";
import { FindingsList } from "./prep/FindingsList";
import { LabelCard } from "./prep/LabelCard";
import { LightenCard } from "./prep/LightenCard";
import { MassPanel, centreOfGravity } from "./prep/MassPanel";
import { useDesktop } from "./prep/useDesktop";
import { useViewerTools } from "./prep/ViewerTools";
import { overlayColors } from "./prep/overlayColors";
import { RepairWizard } from "./prep/RepairWizard";
import { RulesEditor } from "./prep/RulesEditor";
import { StrengthPanel } from "./prep/StrengthPanel";
import { TextureCard } from "./prep/TextureCard";
import {
  customerChangeRecordHe,
  newBlockersHe,
  g1,
  grams,
  machine,
  type GeometryApproval,
  type HistoryEntry,
  type HoleSpec,
  type Message,
  type Overlay,
  type PrepSession,
  type StepId,
  type ViewerPreview,
} from "./prep/shared";

let holeId = 1;

const LABEL_FIELD_LOST_HE = "אזור התווית למזהה של כל עותק הוסר, כי הוא הוגדר על הצורה הקודמת של החלק. הגדירו אותו מחדש בכרטיס ״תווית״.";

const SAMPLES = [
  { file: "trimesh_featuretype.stl", labelHe: "חלק מעובד (באינצ׳ים)" },
  { file: "nasa_fablab_artifact.stl", labelHe: "חלק מבחן ייצור" },
  { file: "trimesh_idler_riser.stl", labelHe: "תושבת קטנה (באינצ׳ים)" },
];


/** Largest dimension a raw mesh would have in each unit, for the unit question. */
function largestIn(mesh: MeshData, unit: LengthUnit): string {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < mesh.positions.length; i += 3) {
    for (let a = 0; a < 3; a++) {
      const v = mesh.positions[i + a];
      if (v < lo[a]) lo[a] = v;
      if (v > hi[a]) hi[a] = v;
    }
  }
  const size = Math.max(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) * UNIT_SCALE[unit];
  return size >= 100 ? size.toFixed(0) : size >= 10 ? size.toFixed(1) : size.toFixed(2);
}


export function PrepModule() {
  const [step, setStepRaw] = useState<StepId>("load");
  const [materialId, setMaterialId] = useState("pa12");
  const [name, setName] = useState("");
  const [pending, setPending] = useState<{ name: string; rawMesh: MeshData; guess: UnitGuess } | null>(null);
  /** The file as loaded, and the unit it was read in — so the unit can be corrected later. */
  const [source, setSource] = useState<{ rawMesh: MeshData; unit: LengthUnit } | null>(null);
  const [mesh, setMesh] = useState<MeshData | null>(null);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [report, setReport] = useState<PartReport | null>(null);
  /** The report on screen, for comparing a result with what it replaced. */
  const reportRef = useRef<PartReport | null>(null);
  const [job, setJob] = useState<{ fraction: number; labelHe: string } | null>(null);
  const [message, setMessage] = useState<Message | null>(null);
  const [overlay, setOverlay] = useState<Overlay>("none");
  const [frameKey, setFrameKey] = useState("0");
  const [restored, setRestored] = useState(false);
  const handle = useRef<MjfJobHandle<unknown> | null>(null);
  const drainCard = useRef<HTMLElement | null>(null);
  /** The user's edits to the check thresholds, per material id. */
  const [ruleEdits, setRuleEdits] = useState<Record<string, Partial<MjfDesignRules>>>({});
  const ruleEditsRef = useRef<Record<string, Partial<MjfDesignRules>>>({});
  const [rulesOpen, setRulesOpen] = useState(false);
  /** The repair wizard is a sub-view of the check step. */
  const [repairOpen, setRepairOpen] = useState(false);
  /** A proposal shown in the viewer instead of the part (nothing is changed yet). */
  const [preview, setPreview] = useState<ViewerPreview | null>(null);
  /** Gate G1b: the pricer's sign-off on changes to the customer's geometry. */
  const [approval, setApproval] = useState<GeometryApproval | null>(null);
  /** Faces marked "no label", and a field reserved for a per-copy identifier. */
  const [labelBans, setLabelBans] = useState<string[]>([]);
  const [labelField, setLabelField] = useState<LabelPlacement | null>(null);
  /** A card waiting for one click on the part. */
  const [cutOpen, setCutOpen] = useState(false);
  const [pickRequest, setPickRequest] = useState<{ owner?: string; handler: (point: { x: number; y: number; z: number }, normal: { x: number; y: number; z: number }) => void } | null>(null);
  /** Where the camera was last sent (a finding's occurrence). */
  const [focus, setFocus] = useState<{ point: { x: number; y: number; z: number }; key: number } | null>(null);

  // Improve
  const [mode, setMode] = useState<"hollow" | "lattice">("hollow");
  const [shellMm, setShellMm] = useState(DEFAULT_PREP.hollowWallMm);
  const [cellMm, setCellMm] = useState(DEFAULT_PREP.latticeCellMm);
  const [latticeWallMm, setLatticeWallMm] = useState(DEFAULT_PREP.latticeWallMm);
  const [latticeKind, setLatticeKind] = useState<LatticeKind>(DEFAULT_PREP.latticeKind);
  const [latticeAxis, setLatticeAxis] = useState<"x" | "y" | "z">("z");
  const [targetGrams, setTargetGrams] = useState(0);
  const [drainSides, setDrainSides] = useState<DrainSide[]>(["z-", "z+"]);
  /**
   * The drain holes of this part, as an editable list. Holes are cut into
   * the mesh by a boolean, which cannot be undone hole by hole — so the mesh
   * from BEFORE drilling is kept, and any change to the list re-drills the
   * whole set from it. That is what makes a hole removable or resizable
   * after the fact.
   */
  const [holeSpecs, setHoleSpecs] = useState<HoleSpec[]>([]);
  const [drainBase, setDrainBase] = useState<MeshData | null>(null);
  /** The list differs from what is cut into the part. */
  const [drainDirty, setDrainDirty] = useState(false);
  /** Why the planner did not put a hole where it was asked to. */
  const [drainNotes, setDrainNotes] = useState<string[]>([]);
  const [picking, setPicking] = useState(false);
  /** Set when the part came from the nesting list, to save it back there. */
  const [origin, setOrigin] = useState<{ partId: string; name: string } | null>(null);
  const [drainDiameter, setDrainDiameter] = useState(DEFAULT_PREP.drainHoleDiameterMm);
  const [upChoice, setUpChoice] = useState(-1);

  // Strength
  const [presetId, setPresetId] = useState("bending");
  const [magnitude, setMagnitude] = useState(50);
  const [fixedSide, setFixedSide] = useState<BoxSide>("x-");
  const [loadSide, setLoadSide] = useState<BoxSide>("x+");
  const [gravitySide, setGravitySide] = useState<BoxSide>("z-");
  const [extraMass, setExtraMass] = useState(0);
  const [quality, setQuality] = useState(60_000);
  const [strength, setStrength] = useState<StrengthResult | null>(null);
  const [regions, setRegions] = useState<RegionPreview | null>(null);
  const [rates, setRates] = useState<MjfCostRates>(EMPTY_COST_RATES);
  const [nestQuantity, setNestQuantity] = useState(1);

  const material = getMjfMaterial(materialId);
  const desktop = useDesktop();
  const [showCog, setShowCog] = useState(false);
  // Measuring and sectioning act on the part itself, not on a proposal.
  const tools = useViewerTools({ mesh, desktop, enabled: !preview && step !== "load" && !picking && !pickRequest, scope: step });
  const rules = useMemo(() => designRulesFor(materialId, ruleEdits[materialId]), [materialId, ruleEdits]);
  const preset = SCENARIO_PRESETS.find((p) => p.id === presetId) ?? SCENARIO_PRESETS[0];

  const setStep = (next: StepId): void => {
    setStepRaw(next);
    // A note about one step makes no sense on another.
    setMessage((m) => (m && m.tone === "error" ? m : null));
    setPicking(false);
    setPreview(null);
    setPickRequest(null);
    if (next !== "improve") setCutOpen(false);
    if (next !== "check") setRepairOpen(false);
    if (next !== "strength" && (overlay === "stress" || overlay === "regions")) setOverlay("none");
  };

  // Material and prices are shared with the nesting module.
  useEffect(() => {
    let alive = true;
    void storeGet<{ materialId?: string; rates?: MjfCostRates }>(MJF_PREFS_KEY).then((prefs) => {
      if (!alive) return;
      if (prefs?.rates) setRates({ ...EMPTY_COST_RATES, ...prefs.rates });
      if (prefs?.materialId && !window.location.search.includes("handoff")) setMaterialId(prefs.materialId);
      setRestored(true);
    });
    return () => {
      alive = false;
    };
  }, []);
  useEffect(() => {
    if (!restored) return;
    const timer = setTimeout(() => void storeSet(MJF_PREFS_KEY, { materialId, rates }), 500);
    return () => clearTimeout(timer);
  }, [materialId, rates, restored]);

  // The work itself is saved on the device; what leaving still loses is a
  // calculation in progress.
  const dirty = job !== null;
  useEffect(() => {
    if (!dirty) return;
    const guard = (e: BeforeUnloadEvent): void => e.preventDefault();
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, [dirty]);

  /** Run a worker job with the shared progress / error handling. */
  const run = useCallback(
    async <T,>(labelHe: string, start: (opts: { onProgress: (f: number, l: string) => void }) => MjfJobHandle<T>): Promise<T | null> => {
      setJob({ fraction: 0, labelHe });
      setMessage(null);
      const h = start({ onProgress: (fraction, l) => setJob({ fraction, labelHe: l }) });
      handle.current = h as MjfJobHandle<unknown>;
      try {
        return await h.promise;
      } catch (err) {
        if (!(err instanceof MjfJobCancelled)) {
          setMessage({ tone: "error", text: err instanceof Error ? err.message : "הפעולה נכשלה" });
        }
        return null;
      } finally {
        handle.current = null;
        setJob(null);
      }
    },
    []
  );

  /**
   * Reports already computed, by shape. The same shape in the same material
   * under the same thresholds has the same report: undoing a step, or
   * switching the material back, need not wait for the check again.
   */
  const checked = useRef(new WeakMap<MeshData, Map<string, PartReport>>());
  const runCheck = useCallback(
    async (target: MeshData, material_: string): Promise<PartReport | null> => {
      const usedRules = designRulesFor(material_, ruleEditsRef.current[material_]);
      const key = `${material_}|${JSON.stringify(usedRules)}`;
      const known = checked.current.get(target)?.get(key);
      const r =
        known ??
        (await run("בודק את החלק", (o) => runMjfJob("check", { mesh: target, machineId: machine.id, materialId: material_, rules: usedRules }, o)));
      if (r && !known) {
        const byKey = checked.current.get(target) ?? new Map<string, PartReport>();
        byKey.set(key, r);
        checked.current.set(target, byKey);
      }
      if (known) setMessage(null);
      // A check that failed or was cancelled leaves NO report: the numbers of
      // the previous shape (or material) must not stand in for this one.
      setReport(r);
      reportRef.current = r;
      setFocus(null);
      return r;
    },
    [run]
  );

  const resetDrain = useCallback(() => {
    setHoleSpecs([]);
    setDrainBase(null);
    setDrainDirty(false);
    setPicking(false);
    setDrainNotes([]);
  }, []);

  const clearStrength = useCallback(() => {
    setStrength(null);
    setRegions(null);
    setOverlay((o) => (o === "stress" || o === "regions" ? "none" : o));
  }, []);

  const accept = useCallback(
    async (partName: string, rawMesh: MeshData, unit: LengthUnit, material_?: string) => {
      const mm = toMillimetres(rawMesh, unit);
      setPending(null);
      setName(partName);
      setSource({ rawMesh, unit });
      setMesh(mm);
      setReport(null);
      clearStrength();
      setOverlay("none");
      setHistory([]);
      resetDrain();
      setUpChoice(-1);
      setRepairOpen(false);
      setPreview(null);
      setApproval(null);
      setLabelBans([]);
      setLabelField(null);
      setFrameKey(String(Date.now()));
      setStepRaw("check");
      const r = await runCheck(mm, material_ ?? materialId);
      if (r) setHistory([{ labelHe: "החלק כפי שנטען", mesh: mm, volumeMm3: r.mass.volumeMm3 }]);
    },
    [runCheck, materialId, clearStrength, resetDrain]
  );

  const receiveLoaded = useCallback(
    (loaded: LoadedPart) => {
      setMessage(null);
      setOrigin(null);
      if (loaded.guess.confident) void accept(loaded.name, loaded.rawMesh, "mm");
      else {
        setStepRaw("load");
        setPending({ name: loaded.name, rawMesh: loaded.rawMesh, guess: loaded.guess });
      }
    },
    [accept]
  );

  const receive = useCallback(
    (partName: string, buffer: ArrayBuffer) => {
      try {
        receiveLoaded(loadStlBuffer(partName, buffer));
      } catch (err) {
        setMessage({ tone: "error", text: importErrorTextHe(err, partName) });
      }
    },
    [receiveLoaded]
  );

  // A file from the picker or a drop: STL is parsed, STEP is converted first.
  const receiveFile = useCallback(
    (file: File) => void loadPartFile(file).then(receiveLoaded, (err) => setMessage({ tone: "error", text: importErrorTextHe(err, file.name) })),
    [receiveLoaded]
  );

  // The part being worked on is kept on the device, so a reload, a closed
  // tab or a phone that froze the page comes back to the same place.
  const [sessionReady, setSessionReady] = useState(false);
  const restoreSession = useCallback(async (): Promise<void> => {
    const saved = await storeGet<PrepSession>(PREP_SESSION_KEY);
    if (saved?.mesh && saved.source) {
      setName(saved.name);
      setSource(saved.source);
      setMesh(saved.mesh);
      setHistory(saved.history ?? []);
      setOrigin(saved.origin ?? null);
      setHoleSpecs(saved.holeSpecs ?? []);
      setDrainBase(saved.drainBase ?? null);
      setDrainDirty(saved.drainDirty ?? false);
      setUpChoice(saved.upChoice ?? -1);
      setApproval(saved.approval ?? null);
      setLabelBans(saved.labelBans ?? []);
      setLabelField(saved.labelField ?? null);
      if (saved.materialId) setMaterialId(saved.materialId);
      setFrameKey(String(Date.now()));
      // Results of the strength step are not kept; it reopens on the check.
      setStepRaw(saved.step === "strength" || saved.step === "load" ? "check" : saved.step);
      setSessionReady(true);
      await runCheck(saved.mesh, saved.materialId ?? materialId);
      setMessage({ tone: "info", text: `שוחזרה העבודה על ״${saved.name}״ מהפעם הקודמת. היא נשמרת במכשיר הזה בלבד.` });
      return;
    }
    setSessionReady(true);
    // Deliberately not reactive: this runs once, on arrival.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const busy = job !== null;
  const pendingSession = useRef<(() => Promise<boolean>) | null>(null);
  useEffect(() => {
    if (!sessionReady || busy) return;
    if (!mesh || !source) {
      pendingSession.current = null;
      // A new file waiting for its units is not a reason to forget the old one.
      return;
    }
    const save = (): Promise<boolean> => {
      pendingSession.current = null;
      return storeSet(PREP_SESSION_KEY, {
        name, source, mesh, history, origin, holeSpecs, drainBase, drainDirty, upChoice, step, materialId, approval, labelBans, labelField,
      } satisfies PrepSession);
    };
    pendingSession.current = save;
    const timer = setTimeout(() => void save(), 700);
    return () => clearTimeout(timer);
  }, [sessionReady, busy, name, source, mesh, history, origin, holeSpecs, drainBase, drainDirty, upChoice, step, materialId, approval, labelBans, labelField]);
  useEffect(() => {
    const flush = (): void => {
      if (document.visibilityState === "hidden") void pendingSession.current?.();
    };
    // Leaving the page is not always "hidden" yet when pagehide fires.
    const leave = (): void => void pendingSession.current?.();
    document.addEventListener("visibilitychange", flush);
    window.addEventListener("pagehide", leave);
    return () => {
      document.removeEventListener("visibilitychange", flush);
      window.removeEventListener("pagehide", leave);
    };
  }, []);
  // A phone that locks its screen freezes the calculation.
  useWakeLock(busy);

  // A part handed over from the nesting table or from the editor.
  useEffect(() => {
    if (typeof window === "undefined") return;
    type Handoff = { name: string; rawMesh: MeshData; unit: LengthUnit; partId?: string; materialId?: string };
    const arriving = window.location.search.includes("handoff");
    let alive = true;
    void (async () => {
      // The thresholds are read first, so the first check already uses them.
      const edits = await storeGet<Record<string, Partial<MjfDesignRules>>>(PREP_RULES_KEY);
      if (alive && edits) {
        ruleEditsRef.current = edits;
        setRuleEdits(edits);
      }
      return arriving ? storeGet<Handoff>(PREP_HANDOFF_KEY) : undefined;
    })().then((h) => {
      if (!alive) return;
      // The hand-off is read once; a reload of the same address finds it
      // gone and continues from the saved session instead.
      if (!h) return void restoreSession();
      setSessionReady(true);
      void storeDelete(PREP_HANDOFF_KEY);
      if (h.partId) setOrigin({ partId: h.partId, name: h.name });
      // The part is checked in the material of the list it came from.
      if (h.materialId) setMaterialId(h.materialId);
      void accept(h.name, h.rawMesh, h.unit, h.materialId);
    });
    return () => {
      alive = false;
    };
    // Runs once on arrival.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /**
   * Commit a changed mesh: push history (or replace its last entry), re-check.
   * `keepDrain` is for the drain tool itself, which manages its own state.
   */
  const commit = useCallback(
    async (
      labelHe: string,
      next: MeshData,
      note?: (report: PartReport | null) => Message,
      options: { replaceLast?: boolean; keepDrain?: boolean; reframe?: boolean; customerChangeHe?: string; customerChangeBlocks?: boolean; expects?: string[] } = {}
    ) => {
      const before = reportRef.current;
      const lostField = labelField !== null;
      setMesh(next);
      setPreview(null);
      // A new shape is a new thing to approve, and a label field reserved on
      // the old shape may no longer lie on a face.
      setApproval(null);
      setLabelField(null);
      clearStrength();
      setOverlay("none");
      // Planned and drilled holes belong to the previous geometry.
      if (!options.keepDrain) resetDrain();
      if (options.reframe) setFrameKey(String(Date.now()));
      const r = await runCheck(next, materialId);
      const entry: HistoryEntry = { labelHe, mesh: next, volumeMm3: r?.mass.volumeMm3 ?? 0, customerChangeHe: options.customerChangeHe, customerChangeBlocks: options.customerChangeBlocks };
      setHistory((h) => (options.replaceLast ? [...h.slice(0, -1), entry] : [...h, entry]));
      // The note is written AFTER the re-check, so it can only claim what
      // the new geometry actually shows.
      if (!r) {
        setMessage({
          tone: "error",
          text: `״${labelHe}״ בוצע, אבל בדיקת החלק שאחריו לא הושלמה, ולכן אין נתונים על החלק החדש (משקל, אבקה כלואה, דפנות). בדקו שוב בשלב ״בדיקה״, או בטלו את הפעולה האחרונה.`,
        });
      } else if (note) {
        const said = note(r);
        // An operation may succeed at what it was asked and still leave the
        // part worse somewhere else (a lattice strand below the minimum
        // wall, a hole that opened the mesh). The note must not hide that.
        const worse = newBlockersHe(before, r, options.expects);
        // A field reserved for per-copy identifiers sat on the old shape.
        const field = lostField ? LABEL_FIELD_LOST_HE : "";
        setMessage(
          worse || field
            ? { ...said, tone: said.tone === "error" ? "error" : "warn", text: [said.text, worse, field].filter(Boolean).join(" ") }
            : said
        );
      }
    },
    [runCheck, materialId, resetDrain, clearStrength, labelField]
  );

  const undo = useCallback(async () => {
    if (history.length < 2) return;
    const previous = history[history.length - 2];
    setHistory((h) => h.slice(0, -1));
    const lostField = labelField !== null;
    setMesh(previous.mesh);
    setPreview(null);
    setApproval(null);
    setLabelField(null);
    clearStrength();
    setOverlay("none");
    resetDrain();
    setFrameKey(String(Date.now()));
    await runCheck(previous.mesh, materialId);
    setMessage(lostField ? { tone: "warn", text: `הפעולה האחרונה בוטלה. ${LABEL_FIELD_LOST_HE}` } : { tone: "info", text: "הפעולה האחרונה בוטלה." });
  }, [history, runCheck, materialId, resetDrain, clearStrength, labelField]);

  const lighten = async (): Promise<void> => {
    if (!mesh) return;
    const settings = {
      shellMm,
      lattice: mode === "lattice" ? { kind: latticeKind, cellMm, wallMm: latticeWallMm, axis: latticeAxis } : null,
    };
    const r = await run(mode === "lattice" ? "בונה שריג פנימי" : "מרוקן את החלק", (o) => runMjfJob("lighten", { mesh, settings }, o));
    if (!r) return;
    const saved = (r.savedFraction * 100).toFixed(0);
    const extra = r.warningsHe.length ? ` ${r.warningsHe.join(" ")}` : "";
    await commit(mode === "lattice" ? `שריג פנימי (דופן ${shellMm} מ״מ)` : `ריקון (דופן ${shellMm} מ״מ)`, r.mesh, (after) => {
      const trapped = after?.findings.some((f) => f.id === "trappedPowder") ?? false;
      return {
        tone: r.warningsHe.length ? "warn" : "ok",
        text:
          `נחסכו ${saved}% מהחומר. ` +
          (trapped ? "האבקה כלואה בחלל שנוצר, והחלק יישאר כבד עד שיקדחו בו חורי ניקוז." : "החלל שנוצר פתוח החוצה, ולא נמצאה אבקה כלואה.") +
          extra,
        action: trapped ? "drain" : undefined,
      };
    }, { customerChangeHe: `${mode === "lattice" ? "שריג פנימי" : "ריקון"}, דופן ${shellMm} מ״מ: נחסכו ${saved}% מהחומר`, expects: ["trappedPowder"] });
  };

  const solveTarget = async (): Promise<void> => {
    if (!mesh || !(targetGrams > 0)) return;
    const targetVolumeMm3 = (targetGrams / material.partDensityGCm3) * 1000;
    const r = await run("מחפש עובי דופן מתאים", (o) => runMjfJob("weightTarget", { mesh, targetVolumeMm3, minShellMm: 1 }, o));
    if (!r) return;
    if (r.shellMm !== null) {
      setShellMm(r.shellMm);
      setMode("hollow");
      setMessage({ tone: "ok", text: `${r.messageHe} הערך הוזן בשדה עובי הדופן. לחצו ״רוקן את החלק״ כדי לבצע.` });
    } else {
      setMessage({ tone: "warn", text: r.messageHe });
    }
  };

  /** Plan automatic holes on the un-drilled part. Returns the new list. */
  const suggestHoles = async (): Promise<HoleSpec[] | null> => {
    const base = drainBase ?? mesh;
    if (!base) return null;
    const r = await run("מאתר היכן לקדוח", (o) =>
      runMjfJob(
        "drainPlan",
        { mesh: base, sides: drainSides, diameterMm: drainDiameter, passageMm: rules.minPowderPassageMm },
        o
      )
    );
    if (!r) return null;
    // Automatic holes are replaced as a set; clicked ones are the user's.
    const next: HoleSpec[] = [
      ...r.holes.map((hole) => ({ id: holeId++, kind: "auto" as const, hole, diameterMm: hole.diameterMm })),
      ...holeSpecs.filter((h) => h.kind === "manual"),
    ];
    setHoleSpecs(next);
    setDrainDirty(true);
    setDrainNotes(r.notesHe);
    return next;
  };

  const previewDrain = async (): Promise<void> => {
    const next = await suggestHoles();
    if (!next) return;
    const auto = next.filter((h) => h.kind === "auto").length;
    setMessage(
      auto === 0
        ? { tone: "info", text: desktop ? "לא נמצא חלל שהאבקה כלואה בו. אם בכל זאת דרוש חור, הוסיפו אותו בלחיצה על החלק." : "לא נמצא חלל שהאבקה כלואה בו. חור ידני אפשר להוסיף במחשב." }
        : { tone: "info", text: `${auto === 1 ? "חור אחד מסומן" : `${auto} חורים מסומנים`} באדום על החלק. אפשר לשנות קוטר, להסיר חור או להוסיף חור בלחיצה, ואז לקדוח.` }
    );
  };

  /** Cut the current list into the part (always from the un-drilled mesh). */
  const drillHoles = async (specs: HoleSpec[]): Promise<void> => {
    const base = drainBase ?? mesh;
    if (!base) return;
    const wasDrilled = drainBase !== null;
    if (specs.length === 0) {
      if (!wasDrilled) return;
      // Every hole removed: the part goes back to how it was before drilling.
      setDrainBase(null);
      setDrainDirty(false);
      setHistory((h) => h.slice(0, -1));
      setMesh(base);
      setApproval(null);
      setLabelField(null);
      clearStrength();
      await runCheck(base, materialId);
      setMessage({ tone: "info", text: "כל חורי הניקוז הוסרו." });
      return;
    }
    const r = await run("קודח חורי ניקוז", (o) =>
      runMjfJob(
        "drain",
        {
          mesh: base,
          holes: specs.flatMap((h) => (h.kind === "auto" ? [{ ...h.hole, diameterMm: h.diameterMm }] : [])),
          manual: specs.flatMap((h) => (h.kind === "manual" ? [{ point: h.point, normal: h.normal, diameterMm: h.diameterMm }] : [])),
        },
        o
      )
    );
    if (!r) return;
    setDrainBase(base);
    setDrainDirty(false);
    setPicking(false);
    await commit(
      `${HE.holes(r.holes.length).replace("חור אחד", "חור ניקוז אחד").replace(/^(\d+) חורים$/, "$1 חורי ניקוז")}`,
      r.mesh,
      () => ({
        tone: r.warningsHe.length ? "warn" : "ok",
        text: r.warningsHe.length
          ? r.warningsHe.join(" ")
          : `${r.holes.length === 1 ? "חור אחד קדוח" : `${r.holes.length} חורים קדוחים`} בחלק, ולא נשאר חלל סגור. אפשר עדיין לשנות או להסיר כל חור.`,
      }),
      { replaceLast: wasDrilled, keepDrain: true, customerChangeHe: `${r.holes.length} חורי ניקוז נקדחו בחלק` }
    );
  };

  const drain = async (): Promise<void> => {
    let specs = holeSpecs;
    // One-click path: nothing planned yet, so plan first.
    if (specs.length === 0 && drainBase === null) {
      const planned = await suggestHoles();
      if (!planned) return;
      if (planned.length === 0) {
        setMessage({ tone: "info", text: "לא נמצא חלל שהאבקה כלואה בו, ולכן לא נקדחו חורים. אפשר להוסיף חור ידנית בלחיצה על החלק." });
        return;
      }
      specs = planned;
    }
    await drillHoles(specs);
  };

  const editHole = (id: number, patch: { diameterMm?: number } | null): void => {
    setHoleSpecs((list) => (patch === null ? list.filter((h) => h.id !== id) : list.map((h) => (h.id === id ? { ...h, ...patch } : h))));
    setDrainDirty(true);
  };

  /** Turn the part so a chosen direction points up, and stand it on z = 0. */
  const rotateTo = async (orientationIndex: number, labelHe: string): Promise<void> => {
    if (!mesh) return;
    const rotated = toMillimetres(rotateMesh(mesh, ORIENTATIONS[orientationIndex]), "mm");
    setUpChoice(-1);
    await commit(`סיבוב: ${labelHe}`, rotated, () => ({ tone: "ok", text: "החלק סובב. בטבלת הקינון בחרו ״סיבוב אופקי בלבד״ או ״נעול״ כדי שהכיוון הזה יישמר." }), { reframe: true });
  };

  /** Changes to the customer's geometry made here, and their sign-off as one line. */
  const customerChanges = history.flatMap((h) => (h.customerChangeHe ? [h.customerChangeHe] : []));
  const signed = !!approval && approval.initials.trim().length >= 2 && approval.reference.trim().length >= 2;
  const mustSign = history.some((h) => h.customerChangeHe && h.customerChangeBlocks);
  const approved = !mustSign || signed;
  // The record travels with the part whether or not it was signed: a change
  // that does not block nesting (hollowing, drain holes, thickening) must
  // still be on the row, and an unsigned one must say so.
  const approvalHe = customerChangeRecordHe(customerChanges, signed ? approval : null);

  /** Hand the part back to the nesting list it came from. */
  const saveToNest = async (): Promise<void> => {
    if (!mesh || !origin || !approved) return;
    const ok = await storeSet(PREP_RETURN_KEY, { partId: origin.partId, name: origin.name, mesh, geometryApproval: approvalHe, labelField });
    if (ok) {
      // The part on screen is the one to come back to, also when the
      // hand-over followed the last change by less than the save delay.
      await pendingSession.current?.();
      // Saved: nothing is lost by leaving, so do not ask.
      setHistory((h) => h.slice(-1));
      setTimeout(() => (window.location.href = "/mjf-nest"), 0);
    } else setMessage({ tone: "error", text: "לא ניתן לשמור חזרה לרשימת הקינון (האחסון המקומי חסום). הורידו את ה-STL וטענו אותו שם." });
  };

  /** Add a part loaded here directly to the nesting list. */
  /** Thicken thin walls, or open narrow gaps, just as far as the rule asks. */
  const reshapeTo = async (kind: "thicken" | "widenGap", targetMm: number): Promise<void> => {
    if (!mesh) return;
    const r = await run(kind === "thicken" ? "מעבה דפנות דקות" : "מרחיב מרווחים צרים", (o) => runMjfJob("reshape", { mesh, kind, targetMm }, o));
    if (!r) return;
    if (r.rejectedHe) {
      // Nothing was changed. Say why, and what to do by hand instead.
      setOverlay(kind === "thicken" ? "thin" : "gap");
      setMessage({
        tone: "warn",
        text:
          `החלק לא שונה: ${r.rejectedHe} ` +
          (kind === "thicken"
            ? `האזורים הדקים מסומנים על החלק; יש לעבות אותם ל-${targetMm} מ״מ בתוכנת התכן.`
            : `המרווחים הצרים מסומנים על החלק; יש להרחיב אותם ל-${targetMm} מ״מ בתוכנת התכן.`),
      });
      return;
    }
    if (r.changedAreaMm2 === 0) {
      setMessage({ tone: "info", text: "לא נמצא מה לשנות: מה שנמדד מתחת לסף הוא משטחים צמודים של רשת פגומה, לא דופן או מרווח אמיתיים. תיקון הרשת יסיר אותם." });
      return;
    }
    const what = kind === "thicken" ? "הדפנות הדקות עובו" : "המרווחים הצרים הורחבו";
    const reached = r.remainingAreaMm2 === 0;
    await commit(kind === "thicken" ? `עיבוי דפנות ל-${targetMm} מ״מ` : `הרחבת מרווחים ל-${targetMm} מ״מ`, r.mesh, () => ({
      tone: reached ? "ok" : "warn",
      text:
        `${what}: מ-${r.beforeMm.toFixed(2)} ל-${r.afterMm.toFixed(2)} מ״מ במקום הקיצוני, הזזה של עד ${r.maxOffsetMm.toFixed(2)} מ״מ לכל משטח, על ${r.changedAreaMm2.toFixed(0)} ממ״ר. שאר החלק לא השתנה.` +
        (reached ? "" : " נשארו אזורים מתחת לסף שהתיקון האוטומטי לא הצליח להביא אליו; בדקו אותם בסימון על החלק."),
    }), { customerChangeHe: `${kind === "thicken" ? "עיבוי דפנות" : "הרחבת מרווחים"} ל-${targetMm} מ״מ: הזזה של עד ${r.maxOffsetMm.toFixed(2)} מ״מ על ${r.changedAreaMm2.toFixed(0)} ממ״ר` });
  };

  /** Change one threshold (or reset them all) for this material, and check again. */
  const editRules = (next: Partial<MjfDesignRules> | null): void => {
    const edits = { ...ruleEditsRef.current };
    if (next === null) delete edits[materialId];
    else edits[materialId] = { ...edits[materialId], ...next };
    ruleEditsRef.current = edits;
    setRuleEdits(edits);
    void storeSet(PREP_RULES_KEY, edits);
    if (mesh) void runCheck(mesh, materialId);
  };

  /** F-31: weld near-coincident vertices and flip flat triangles. */
  const cleanMesh = async (): Promise<void> => {
    if (!mesh) return;
    const r = await run("מנקה את הרשת", (o) => runMjfJob("cleanMesh", { mesh, shortEdgeMm: rules.shortEdgeMm, sliverAspectRatio: rules.sliverAspectRatio }, o));
    if (!r) return;
    if (r.refusedHe) {
      setMessage({ tone: "warn", text: `הרשת לא נוקתה: ${r.refusedHe} החלק נשאר כפי שהיה.` });
      return;
    }
    const left = r.after.degenerate.length + r.after.slivers.length + r.after.shortEdgeCount;
    await commit("ניקוי רשת", r.mesh, () => ({
      tone: left === 0 ? "ok" : "warn",
      text:
        `הרשת נוקתה: אוחדו ${r.weldedVertices} קודקודים, תוקנו ${r.flippedCaps + r.removedTriangles} משולשים בלי שטח. הנפח לא השתנה.` +
        (left > 0 ? ` נשארו ${left} פגמים שהניקוי לא יכול להסיר בלי לשנות את הצורה; הם אינם חוסמים הדפסה.` : ""),
    }));
  };

  /** F-32 / F-33: a kernel fix that either improves the part or leaves it alone. */
  const ruleFix = async (kind: "enlargeHoles" | "unionBodies", f: Finding): Promise<void> => {
    if (!mesh) return;
    const r =
      kind === "enlargeHoles"
        ? await run("מגדיל חורים", (o) =>
            runMjfJob("enlargeHoles", { mesh, holes: f.holes ?? [], targetDiameterMm: f.fixTargetMm ?? rules.minHoleDiameterMm, minWallMm: rules.minWallErrorMm }, o)
          )
        : await run("מאחד גופים", (o) => runMjfJob("unionBodies", { mesh }, o));
    if (!r) return;
    if (r.refusedHe) {
      setMessage({ tone: "error", text: `${kind === "enlargeHoles" ? "החורים לא הוגדלו" : "הגופים לא אוחדו"}: ${r.refusedHe} החלק נשאר כפי שהיה.` });
      return;
    }
    await commit(kind === "enlargeHoles" ? `הגדלת חורים ל-${f.fixTargetMm} מ״מ` : "איחוד גופים", r.mesh, () => ({ tone: "ok", text: r.messageHe }), {
      customerChangeHe: r.messageHe,
    });
  };

  /** Turn the part to the diagonal orientation in which it fits the chamber. */
  const rotateBy = async (rotation: number[], labelHe = "סיבוב לאלכסון שנכנס לתא", noteHe = "החלק סובב לכיוון שבו הוא נכנס לתא. בטבלת הקינון בחרו ״נעול״ בכיוון ההדפסה שלו, אחרת הקינון יסובב אותו חזרה."): Promise<void> => {
    if (!mesh) return;
    const p = mesh.positions;
    const out = new Float32Array(p.length);
    for (let i = 0; i < p.length; i += 3) {
      for (let r = 0; r < 3; r++) out[i + r] = rotation[r * 3] * p[i] + rotation[r * 3 + 1] * p[i + 1] + rotation[r * 3 + 2] * p[i + 2];
    }
    const rotated = toMillimetres({ positions: out, indices: mesh.indices }, "mm");
    resetDrain();
    await commit(labelHe, rotated, () => ({ tone: "ok", text: noteHe }), { reframe: true });
  };

  /** Cut to fit the chamber, or separate bodies; the pieces go to the nesting list. */
  const toPieces = async (kind: "chamber" | "bodies"): Promise<void> => {
    if (!mesh || !report) return;
    const r = await run(kind === "chamber" ? "חותך את החלק" : "מפריד את הגופים", (o) =>
      runMjfJob("pieces", { mesh, kind, chamberMm: report.usableChamberMm }, o)
    );
    if (!r) return;
    if (r.pieces.length < 2) {
      setMessage({ tone: "warn", text: r.pieces.length === 0 ? r.messageHe : "החלק לא התחלק: נמצא בו גוף אחד בלבד." });
      return;
    }
    const base = (name || "part.stl").replace(/\.stl$/i, "");
    const saved = await storeGet<{ pool: PoolPart[] }>(NEST_POOL_KEY);
    // The pieces take the place of the row the part came from, if any.
    const kept = (saved?.pool ?? []).filter((p) => p.id !== origin?.partId);
    const rows: PoolPart[] = r.pieces.map((piece, i) => ({
      id: newId(),
      name: `${base}_${i + 1}.stl`,
      rawMesh: toMillimetres(piece, "mm"),
      unit: "mm",
      unitGuessed: false,
      quantity: 1,
      mandatory: false,
      priority: 3,
      orientation: "free",
      sameOrientation: false,
      orderRef: "",
      check: "pending",
    }));
    const ok = await storeSet(NEST_POOL_KEY, { ...(saved ?? {}), pool: [...kept, ...rows] });
    if (!ok) {
      setMessage({ tone: "error", text: "לא ניתן לשמור את החלקים ברשימת הקינון (האחסון המקומי חסום)." });
      return;
    }
    setMessage({ tone: "ok", text: `${r.messageHe} החלקים נוספו לרשימת הקינון בשמות ${base}_1 עד ${base}_${rows.length}.`, action: "nest" });
  };

  const addToNest = async (): Promise<void> => {
    if (!mesh) return;
    const saved = await storeGet<{ pool: PoolPart[] }>(NEST_POOL_KEY);
    const row: PoolPart = {
      id: newId(),
      name: name || "part.stl",
      rawMesh: mesh,
      unit: "mm",
      unitGuessed: false,
      quantity: Math.max(1, nestQuantity),
      mandatory: false,
      priority: 3,
      orientation: "free",
      sameOrientation: false,
      orderRef: "",
      check: "pending",
    };
    // The record of what was changed travels with the row.
    const ok = await storeSet(NEST_POOL_KEY, { ...(saved ?? {}), pool: [...(saved?.pool ?? []), approvalHe || labelField ? { ...row, geometryApproval: approvalHe, labelField } : row] });
    if (ok) {
      // The part on screen is the one to come back to, also when the
      // hand-over followed the last change by less than the save delay.
      await pendingSession.current?.();
      setHistory((h) => h.slice(-1));
      setTimeout(() => (window.location.href = "/mjf-nest"), 0);
    } else setMessage({ tone: "error", text: "לא ניתן להוסיף לרשימת הקינון (האחסון המקומי חסום). הורידו את ה-STL וטענו אותו שם." });
  };

  const buildScenario = (): StrengthScenario => {
    const scenario = preset.build(magnitude, {
      fixedSide,
      // For gravity the "load side" is the direction the part is pulled in.
      loadSide: preset.kind === "gravity" ? gravitySide : loadSide,
    });
    if (scenario.kind === "drop" && extraMass > 0) scenario.extraMassGrams = extraMass;
    return scenario;
  };

  const showRegions = async (): Promise<void> => {
    if (!mesh) return;
    const r = await run("מאתר את אזורי הקיבוע והעומס", (o) => runMjfJob("regions", { mesh, scenario: buildScenario(), maxElements: quality }, o));
    if (r) {
      setRegions(r);
      setOverlay("regions");
    }
  };

  const analyze = async (): Promise<void> => {
    if (!mesh) return;
    const r = await run("מכין את מודל החוזק", (o) =>
      runMjfJob("strength", { mesh, materialId, scenario: buildScenario(), maxElements: quality, requiredSafetyFactor: DEFAULT_PREP.requiredSafetyFactor }, o)
    );
    if (r) {
      setStrength(r);
      setRegions(null);
      setOverlay("stress");
    }
  };

  const stressLimit = strength?.allowableMpa ?? material.strengthMpa / DEFAULT_PREP.requiredSafetyFactor;
  const triangleColors = useMemo(
    () => overlayColors(overlay, report, strength, regions ?? strength, stressLimit, rules),
    [overlay, report, strength, regions, stressLimit, rules]
  );

  const markers = useMemo<ViewerMarker[]>(() => {
    const out: ViewerMarker[] = [];
    for (const h of holeSpecs) {
      if (h.kind === "auto") {
        out.push({ fromMm: h.hole.fromMm, direction: h.hole.direction, lengthMm: h.hole.lengthMm, diameterMm: h.diameterMm });
      } else {
        // A stub through the clicked spot; the real depth is measured when drilling.
        const d = h.diameterMm;
        out.push({
          fromMm: { x: h.point.x - h.normal.x * d * 1.5, y: h.point.y - h.normal.y * d * 1.5, z: h.point.z - h.normal.z * d * 1.5 },
          direction: h.normal,
          lengthMm: d * 3,
          diameterMm: d,
        });
      }
    }
    return out;
  }, [holeSpecs]);

  const orientation = useMemo(() => (mesh ? adviseOrientation(mesh) : null), [mesh]);
  const density = material.partDensityGCm3;
  const weight = report ? grams(report.mass.volumeMm3, density) : 0;
  const original = history[0] ?? null;
  const estimate = report
    ? standalonePartEstimate(
        { volumeMm3: report.mass.volumeMm3, boxVolumeMm3: report.mass.sizeMm.x * report.mass.sizeMm.y * report.mass.sizeMm.z },
        machine,
        material,
        rates,
        10
      )
    : null;
  // A rough forecast shown BEFORE the operator waits for the real thing.
  const forecast = report
    ? (() => {
        const v = report.mass.volumeMm3;
        const shellVolume = Math.min(v, report.mass.surfaceAreaMm2 * shellMm);
        const kept = mode === "lattice" ? shellVolume + (v - shellVolume) * latticeFillFraction(latticeKind, cellMm, latticeWallMm) : shellVolume;
        return grams(Math.min(v, kept), density);
      })()
    : null;

  const steps: StepDef[] = [
    { id: "load", labelHe: "טעינה", enabled: true, done: !!mesh },
    { id: "check", labelHe: "בדיקה", enabled: !!mesh, done: !!report },
    { id: "improve", labelHe: "שיפור", enabled: !!report, done: history.length > 1 },
    { id: "strength", labelHe: "חוזק", enabled: !!report, done: !!strength },
    { id: "export", labelHe: "ייצוא", enabled: !!report, done: false },
  ];

  const progress = job && (
    <JobProgress fraction={job.fraction} labelHe={job.labelHe} onCancel={() => handle.current?.cancel()} />
  );
  const note = message && (
    <Notice tone={message.tone} testId={`prep-message-${message.tone}`}>
      {message.text}
      {message.action === "drain" && (
        <>
          {" "}
          <button
            type="button"
            className="font-bold underline"
            data-testid="prep-goto-drain"
            onClick={() => {
              drainCard.current?.scrollIntoView({ behavior: "smooth", block: "start" });
              void previewDrain();
            }}
          >
            הצג הצעה לחורי ניקוז
          </button>
        </>
      )}
      {message.action === "nest" && (
        <>
          {" "}
          <a className="font-bold underline" href="/mjf-nest" data-testid="prep-goto-nest">
            עבור לרשימת הקינון
          </a>
        </>
      )}
    </Notice>
  );
  const applyFix = (f: Finding): void => {
    if (f.fix === "repair") {
      setOverlay("none");
      setRepairOpen(true);
    } else if (f.fix === "thicken" || f.fix === "widenGap") void reshapeTo(f.fix, f.fixTargetMm ?? 1);
    else if (f.fix === "rotateToFit" && f.fixRotation) void rotateBy(f.fixRotation);
    else if (f.fix === "reorient" && f.fixRotation)
      void rotateBy(f.fixRotation, "סיבוב נגד מדרגות שכבה", "החלק סובב. בטבלת הקינון בחרו ״סיבוב אופקי בלבד״ או ״נעול״ כדי שהכיוון הזה יישמר.");
    else if (f.fix === "cleanMesh") void cleanMesh();
    else if (f.fix === "enlargeHoles" || f.fix === "unionBodies") void ruleFix(f.fix, f);
    else if (f.fix === "split") {
      // The cut is a proposal with connectors, made in the improve step.
      setStep("improve");
      setCutOpen(true);
      setMessage({ tone: "info", text: "בכרטיס ״חיתוך לחלקים״ לחצו ״הצע מקום שנכנס לתא״, בדקו את ההצעה והחילו." });
    }
    else if (f.fix === "separate") void toPieces("bodies");
    else setStep("improve");
  };
  const toExport = (
    <SecondaryButton onClick={() => setStep("export")} testId="prep-skip-to-export">
      המשך לייצוא
    </SecondaryButton>
  );

  let panel: React.ReactNode;
  if (step === "load") {
    panel = (
      <div className="flex flex-col gap-3">
        {/* Present only once the page is interactive: a file handed to the
            input before that is lost, and browser tests wait for this. */}
        {restored && <span hidden data-testid="prep-ready" />}
        <DropZone
          titleHe="גררו לכאן קובץ STL או STEP"
          hintHe="אפשר לגרור לכל מקום במסך, או ללחוץ לבחירת קובץ. הקובץ נשאר במחשב הזה ואינו נשלח לשום מקום."
          accept={PART_FILE_ACCEPT}
          onFiles={(files) => receiveFile(files[0])}
          testId="prep-file-input"
        />
        <StepImportPanel screen="prep" onFiles={(files) => receiveFile(files[0])} />
        {pending && (
          <Notice tone="warn" testId="prep-unit-question">
            <p className="mb-2">{pending.guess.questionHe} באילו יחידות הוא שורטט?</p>
            <div className="flex flex-col gap-1.5">
              {/* Each choice says what size it would make the part. */}
              <SecondaryButton testId="prep-unit-accept" onClick={() => void accept(pending.name, pending.rawMesh, pending.guess.suggested)}>
                {UNIT_LABEL_HE[pending.guess.suggested]} ← החלק יהיה {largestIn(pending.rawMesh, pending.guess.suggested)} מ״מ
              </SecondaryButton>
              <SecondaryButton testId="prep-unit-mm" onClick={() => void accept(pending.name, pending.rawMesh, "mm")}>
                מילימטרים ← החלק באמת קטן: {largestIn(pending.rawMesh, "mm")} מ״מ
              </SecondaryButton>
              {(["cm", "inch", "m"] as LengthUnit[])
                .filter((u) => u !== pending.guess.suggested)
                .map((u) => (
                  <SecondaryButton key={u} onClick={() => void accept(pending.name, pending.rawMesh, u)}>
                    {UNIT_LABEL_HE[u]} ← {largestIn(pending.rawMesh, u)} מ״מ
                  </SecondaryButton>
                ))}
            </div>
          </Notice>
        )}
        {note}
        <div>
          <h3 className="mb-1.5 text-sm font-bold text-slate-700">אין קובץ בהישג יד? נסו חלק לדוגמה</h3>
          <div className="flex flex-col gap-1.5">
            {SAMPLES.map((s) => (
              <SecondaryButton
                key={s.file}
                testId={`prep-sample-${s.file}`}
                onClick={() =>
                  void fetch(`/mjf-samples/${s.file}`)
                    .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error("missing"))))
                    .then((b) => receive(s.file, b))
                    .catch(() => setMessage({ tone: "error", text: "קובץ הדוגמה לא נטען. נסו לטעון קובץ משלכם." }))
                }
              >
                {s.labelHe}
              </SecondaryButton>
            ))}
          </div>
        </div>
      </div>
    );
  } else if (step === "check" && repairOpen && mesh) {
    panel = (
      <RepairWizard
        mesh={mesh}
        sizeMm={report?.mass.sizeMm ?? { x: 100, y: 100, z: 100 }}
        busy={busy}
        status={
          <>
            {progress}
            {note}
          </>
        }
        onDiagnose={(target) => run("מאבחן את הרשת", (o) => runMjfJob("diagnose", { mesh: target }, o))}
        onStage={(target, stage) => run(stage === "standard" ? "מתקן את הרשת" : "סוגר חורים", (o) => runMjfJob("repairStage", { mesh: target, stage }, o))}
        onWrap={(target, voxelMm) => run("בונה מעטפת", (o) => runMjfJob("shrinkWrap", { mesh: target, voxelMm }, o))}
        // What the wizard changes (patched holes, a new surface) must be signed off.
        onCommit={(labelHe, next, noteHe, customerChangeHe) => commit(labelHe, next, () => ({ tone: "ok", text: noteHe }), { customerChangeHe, customerChangeBlocks: !!customerChangeHe })}
        onPreview={setPreview}
        onFocus={(point) => setFocus((f) => ({ point, key: (f?.key ?? 0) + 1 }))}
        onBack={() => setRepairOpen(false)}
      />
    );
  } else if (step === "check") {
    const clean = !!report && report.printable && report.warnCount === 0;
    panel = (
      <div className="flex flex-col gap-3">
        {progress}
        {note}
        {mesh && !report && !busy && (
          <Notice tone="warn" testId="prep-check-incomplete">
            הבדיקה לא הושלמה.{" "}
            <button type="button" className="font-bold underline" data-testid="prep-check-retry" onClick={() => void runCheck(mesh, materialId)}>
              בדוק שוב
            </button>{" "}
            ·{" "}
            <button type="button" className="underline" onClick={() => setStep("load")}>
              טען קובץ אחר
            </button>
          </Notice>
        )}
        {report && !busy && (
          <>
            <div
              data-testid="prep-readiness"
              className={`rounded-lg border p-3 ${report.printable ? (report.warnCount ? "border-amber-200 bg-amber-50" : "border-emerald-200 bg-emerald-50") : "border-red-200 bg-red-50"}`}
            >
              <p className="text-base font-bold">
                {report.printable ? (report.warnCount ? "אפשר להדפיס, עם הערות" : "מוכן להדפסה") : "לא מוכן להדפסה"}
              </p>
              <p className="text-sm text-slate-600">
                {report.errorCount === 0 ? "אין בעיות חוסמות" : HE.blockers(report.errorCount)} · {report.warnCount === 0 ? "אין הערות" : HE.notes(report.warnCount)}
              </p>
            </div>
            {report.findings.length === 0 && <Notice tone="ok">לא נמצאו בעיות בבדיקות התכן.</Notice>}
            <FindingsList
              findings={report.findings}
              busy={busy}
              overlay={overlay}
              onApplyFix={applyFix}
              onOverlayChange={setOverlay}
              onFocus={(point) => setFocus((f) => ({ point, key: (f?.key ?? 0) + 1 }))}
            />
            <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
              <dt className="text-slate-500">מידות</dt>
              <dd dir="ltr" className="text-end" data-testid="prep-dims">{report.mass.sizeMm.x.toFixed(1)} × {report.mass.sizeMm.y.toFixed(1)} × {report.mass.sizeMm.z.toFixed(1)} mm</dd>
              <dt className="text-slate-500">יחידות הקובץ</dt>
              <dd>
                {source && history.length <= 1 ? (
                  <select
                    aria-label="יחידות הקובץ"
                    className="rounded border border-slate-300 bg-white px-1 py-0.5 text-sm"
                    value={source.unit}
                    data-testid="prep-unit-select"
                    onChange={(e) => void accept(name, source.rawMesh, e.target.value as LengthUnit)}
                  >
                    {(Object.keys(UNIT_LABEL_HE) as LengthUnit[]).map((u) => (
                      <option key={u} value={u}>{UNIT_LABEL_HE[u]}</option>
                    ))}
                  </select>
                ) : (
                  <span title="אחרי שינוי בחלק אי אפשר לשנות יחידות; בטלו את השינויים או טענו את הקובץ מחדש">{source ? UNIT_LABEL_HE[source.unit] : "מילימטרים"}</span>
                )}
              </dd>
              <dt className="text-slate-500">דופן דקה ביותר</dt>
              <dd>{Number.isFinite(report.minWallMm) ? `${report.minWallMm.toFixed(2)} מ״מ` : "—"}</dd>
              <dt className="text-slate-500">חתך עבה ביותר</dt>
              <dd>{report.maxSectionMm.toFixed(1)} מ״מ</dd>
              <dt className="text-slate-500">שטח פנים</dt>
              <dd>{(report.mass.surfaceAreaMm2 / 100).toFixed(1)} סמ״ר</dd>
            </dl>
            <MassPanel report={report} material={material} showCog={showCog} onShowCogChange={setShowCog} />
            {orientation && (
              <div className="rounded-md border border-slate-200 p-3 text-sm" data-testid="prep-orientation">
                <p className="font-bold text-slate-700">כיוון הדפסה מומלץ: {orientation[0].labelHe}</p>
                <p className="mt-1 text-slate-600">{orientation[0].reasonsHe.join(" · ")}</p>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  {orientation[0].orientationIndex !== 0 && (
                    <SecondaryButton onClick={() => void rotateTo(orientation[0].orientationIndex, orientation[0].labelHe)} disabled={busy} testId="prep-rotate-recommended">
                      סובב לכיוון המומלץ
                    </SecondaryButton>
                  )}
                  <select
                    aria-label="בחירת כיוון אחר"
                    className="rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm"
                    value={upChoice}
                    data-testid="prep-rotate-choice"
                    disabled={busy}
                    onChange={(e) => {
                      const i = Number(e.target.value);
                      setUpChoice(i);
                      const option = orientation.find((o) => o.orientationIndex === i);
                      if (option && i !== 0) void rotateTo(i, option.labelHe);
                    }}
                  >
                    <option value={-1}>כיוון אחר…</option>
                    {orientation
                      .filter((o) => o.orientationIndex !== 0)
                      .map((o) => (
                        <option key={o.orientationIndex} value={o.orientationIndex}>
                          {o.labelHe} · גובה {o.heightMm.toFixed(0)} מ״מ
                        </option>
                      ))}
                  </select>
                </div>
                <p className="mt-2 text-xs text-slate-400">ההמלצה לפי גובה בנייה, מדרגות שכבה ומשטחים עליונים. הקינון רשאי לבחור כיוון אחר אם החלק לא ננעל בטבלה.</p>
              </div>
            )}
            <RulesEditor
              materialId={materialId}
              materialNameHe={material.nameHe}
              rules={rules}
              disabled={busy}
              onChange={(key, value) => editRules({ [key]: value })}
              onReset={() => editRules(null)}
              open={rulesOpen}
              onOpenChange={setRulesOpen}
            />
            {clean ? (
              <>
                <PrimaryButton onClick={() => setStep("export")} testId="prep-to-export">
                  המשך לייצוא
                </PrimaryButton>
                <SecondaryButton onClick={() => setStep("improve")} testId="prep-to-improve">
                  שיפור החלק: ריקון, שריג, ניקוז
                </SecondaryButton>
              </>
            ) : (
              <>
                <PrimaryButton onClick={() => setStep("improve")} testId="prep-to-improve">
                  המשך לשיפור החלק
                </PrimaryButton>
                {toExport}
              </>
            )}
          </>
        )}
      </div>
    );
  } else if (step === "improve") {
    const trapped = report?.findings.some((f) => f.id === "trappedPowder") ?? false;
    panel = (
      <div className="flex flex-col gap-4">
        {progress}
        {note}
        {material.flexible && (
          <Notice tone="warn">ב-TPU ריקון או שריג משנים מאוד את הקשיחות והתחושה של החלק. ודאו עם הלקוח לפני ביצוע.</Notice>
        )}
        <LightenCard
          mode={mode}
          onModeChange={setMode}
          shellMm={shellMm}
          onShellMmChange={setShellMm}
          cellMm={cellMm}
          onCellMmChange={setCellMm}
          latticeWallMm={latticeWallMm}
          onLatticeWallMmChange={setLatticeWallMm}
          latticeKind={latticeKind}
          onLatticeKindChange={setLatticeKind}
          latticeAxis={latticeAxis}
          onLatticeAxisChange={setLatticeAxis}
          forecast={forecast}
          weight={weight}
          busy={busy}
          hasMesh={!!mesh}
          onLighten={() => void lighten()}
          targetGrams={targetGrams}
          onTargetGramsChange={setTargetGrams}
          onSolveTarget={() => void solveTarget()}
        />

        <DrainCard
          cardRef={drainCard}
          trapped={trapped}
          drainSides={drainSides}
          onDrainSidesChange={setDrainSides}
          drainDiameter={drainDiameter}
          onDrainDiameterChange={setDrainDiameter}
          disabled={busy || !mesh}
          picking={picking}
          onTogglePicking={() => setPicking((v) => !v)}
          drainNotes={drainNotes}
          holeSpecs={holeSpecs}
          drilled={drainBase !== null}
          drainDirty={drainDirty}
          onPreview={() => void previewDrain()}
          onEditHole={editHole}
          onDrill={() => void (drainBase !== null ? drillHoles(holeSpecs) : drain())}
        />

        <CutCard
          mesh={mesh}
          chamberMm={report?.usableChamberMm ?? machine.buildVolumeMm}
          busy={busy}
          open={cutOpen}
          onOpenChange={setCutOpen}
          onPreview={setPreview}
          onSuggest={async () => (mesh ? run("מחפש מקום לחיתוך", (o) => runMjfJob("cutSuggest", { mesh, chamberMm: report?.usableChamberMm ?? machine.buildVolumeMm }, o)) : null)}
          onBuild={async (settings) => (mesh ? run("חותך ובונה חיבורים", (o) => runMjfJob("cutPreview", { mesh, settings }, o)) : null)}
          onApply={async (result, sign, summaryHe) => {
            const base = (name || "part.stl").replace(/\.stl$/i, "");
            const saved = await storeGet<{ pool: PoolPart[] }>(NEST_POOL_KEY);
            // The pieces take the place of the row the part came from, if any.
            const kept = (saved?.pool ?? []).filter((p) => p.id !== origin?.partId);
            const geometryApproval = `שונה: ${summaryHe} אושר ע״י ${sign.initials}, אסמכתה ${sign.reference}`;
            const rows = result.pieces.map((piece) => ({
              id: newId(),
              name: `${base}-${piece.nameSuffix}.stl`,
              rawMesh: toMillimetres(piece.mesh, "mm"),
              unit: "mm" as const,
              unitGuessed: false,
              quantity: piece.quantity,
              mandatory: false,
              priority: 3,
              orientation: "free" as const,
              sameOrientation: false,
              orderRef: "",
              check: "pending" as const,
              geometryApproval,
            }));
            const ok = await storeSet(NEST_POOL_KEY, { ...(saved ?? {}), pool: [...kept, ...rows] });
            setPreview(null);
            setMessage(
              ok
                ? { tone: "ok", text: `${result.messageHe} החלקים נוספו לרשימת הקינון בשמות ${rows.map((r) => r.name.replace(/\.stl$/, "")).join(", ")}. החלק השלם נשאר כאן כפי שהיה.`, action: "nest" }
                : { tone: "error", text: "לא ניתן לשמור את החלקים ברשימת הקינון (האחסון המקומי חסום)." }
            );
          }}
        />

        <LabelCard
          desktop={desktop}
          busy={busy}
          mesh={mesh}
          banned={labelBans}
          onBannedChange={setLabelBans}
          field={labelField}
          picking={pickRequest?.owner === "label"}
          onRequestPick={(handler) => setPickRequest(handler ? { owner: "label", handler } : null)}
          onPreview={setPreview}
          onSuggest={async (chars, style) => (mesh ? run("מחפש פאות מתאימות", (o) => runMjfJob("labelFaces", { mesh, chars, style, banned: labelBans }, o)) : null)}
          onBuild={async (face, chars, style, text) =>
            mesh ? run("בונה את התווית", (o) => runMjfJob("labelPreview", { mesh, face, chars, style, text, minWallMm: rules.minWallErrorMm }, o)) : null
          }
          onApplyText={(next, text, noteHe) => commit(`תווית ״${text}״`, next, () => ({ tone: "ok", text: noteHe }), { customerChangeHe: noteHe })}
          onApplyField={(placement) => {
            setLabelField(placement);
            setPreview(null);
            setMessage(placement ? { tone: "ok", text: `נוסף אזור תווית ל-${placement.chars} תווים. המזהה ייכתב לכל עותק בשלב הייצוא של הקינון.` } : { tone: "info", text: "אזור התווית הוסר." });
          }}
        />

        <TextureCard
          desktop={desktop}
          busy={busy}
          mesh={mesh}
          picking={pickRequest?.owner === "texture"}
          onRequestPick={(handler) => setPickRequest(handler ? { owner: "texture", handler } : null)}
          onPreview={setPreview}
          onBuild={async (face, settings) => (mesh ? run("בונה את הדוגמה", (o) => runMjfJob("texturePreview", { mesh, face, settings, minWallMm: rules.minWallErrorMm }, o)) : null)}
          onApply={(next, labelHe, noteHe) => commit(labelHe, next, () => ({ tone: "ok", text: noteHe }), { customerChangeHe: noteHe })}
        />

        {history.length > 0 && (
          <section>
            <h3 className="mb-1.5 text-sm font-bold text-slate-700">מה נעשה עד כה</h3>
            <ol className="flex flex-col gap-1 text-sm" data-testid="prep-history">
              {history.map((h, i) => (
                <li key={i} className="flex justify-between rounded bg-slate-50 px-2 py-1">
                  <span>{h.labelHe}</span>
                  <span className="text-slate-500">{g1(grams(h.volumeMm3, density))} ג׳</span>
                </li>
              ))}
            </ol>
            <div className="mt-2">
              <SecondaryButton onClick={() => void undo()} disabled={busy || history.length < 2} testId="prep-undo">
                בטל את הפעולה האחרונה
              </SecondaryButton>
            </div>
          </section>
        )}
        <div className="flex gap-2">
          <SecondaryButton onClick={() => setStep("strength")}>בדיקת חוזק</SecondaryButton>
          {toExport}
        </div>
      </div>
    );
  } else if (step === "strength") {
    panel = (
      <StrengthPanel
        inputs={{ presetId, magnitude, fixedSide, loadSide, gravitySide, extraMass, quality }}
        // Any change of input makes the result on screen a result for something else.
        onInputsChange={(patch) => {
          if (patch.presetId !== undefined) setPresetId(patch.presetId);
          if (patch.magnitude !== undefined) setMagnitude(patch.magnitude);
          if (patch.fixedSide !== undefined) setFixedSide(patch.fixedSide);
          if (patch.loadSide !== undefined) setLoadSide(patch.loadSide);
          if (patch.gravitySide !== undefined) setGravitySide(patch.gravitySide);
          if (patch.extraMass !== undefined) setExtraMass(patch.extraMass);
          if (patch.quality !== undefined) setQuality(patch.quality);
          clearStrength();
        }}
        status={
          <>
            {progress}
            {note}
          </>
        }
        busy={busy}
        hasMesh={!!mesh}
        onAnalyze={() => void analyze()}
        onShowRegions={() => void showRegions()}
        regions={regions}
        strength={strength}
        material={material}
        overlay={overlay}
        onOverlayChange={setOverlay}
        onRecomputeFine={() => {
          setQuality(150000);
          setStrength(null);
          setMessage({ tone: "info", text: "הדיוק הועלה ל״מדויק״. לחצו ״חשב״ שוב." });
        }}
        footer={toExport}
      />
    );
  } else {
    const before = original ? grams(original.volumeMm3, density) : 0;
    panel = (
      <ExportPanel
        status={
          <>
            {progress}
            {note}
          </>
        }
        report={report}
        onSeeProblems={() => setStep("check")}
        beforeGrams={before}
        afterGrams={weight}
        changesHe={history.length > 1 ? history.slice(1).map((h) => h.labelHe).join(", ") : "ללא שינוי"}
        costCard={estimate && <CostEstimateCard estimate={estimate} rates={rates} onRatesChange={setRates} />}
        customerChanges={customerChanges}
        mustSign={mustSign}
        approval={approval}
        onApprovalChange={setApproval}
        fromNest={!!origin}
        onSaveToNest={() => void saveToNest()}
        nestQuantity={nestQuantity}
        onNestQuantityChange={setNestQuantity}
        onAddToNest={() => void addToNest()}
        disabled={!mesh || busy}
        canDownload={!!mesh}
        onDownload={() => {
          if (!mesh) return;
          const base = name.replace(/\.stl$/i, "") || "part";
          downloadBlob(meshDataToBinaryStl(mesh), `${base}-mjf.stl`);
        }}
      />
    );
  }


  const cog = report ? centreOfGravity(report, material) : { x: 0, y: 0, z: 0 };
  const statusTone = report && !report.printable ? "error" : report?.warnCount ? "warn" : report ? "ok" : undefined;
  const statusKpi = report && (
    <Kpi
      labelHe="מצב"
      value={report.printable ? (report.warnCount ? HE.notes(report.warnCount) : "מוכן") : report.errorCount === 1 ? "בעיה חוסמת" : `${report.errorCount} חוסמות`}
      tone={statusTone}
      testId="kpi-status"
      titleHe="הצג את הממצאים"
      onClick={report.errorCount + report.warnCount > 0 ? () => setStep("check") : undefined}
    />
  );
  return (
    <ModuleShell
      current="/mjf-prep"
      titleHe="HP Jet Fusion 5620"
      steps={steps}
      activeStep={step}
      onStep={(id) => setStep(id as StepId)}
      onDropFiles={busy ? undefined : (files) => receiveFile(files[0])}
      headerExtra={
        <>
          {origin && (
            <button
              type="button"
              onClick={() => void saveToNest()}
              disabled={!mesh || busy || !approved}
              data-testid="prep-save-to-nest-header"
              title={approved ? `החלק נפתח מרשימת הקינון: ${origin.name}` : "החלק שונה: נדרש אישור בשלב הייצוא לפני השמירה לרשימה"}
              className="rounded-md bg-emerald-600 px-3 py-1.5 text-sm font-bold text-white hover:bg-emerald-700 disabled:bg-slate-300"
            >
              שמור וחזור לקינון
            </button>
          )}
          <label className="flex items-center gap-2 text-sm">
            <span className="text-slate-500">חומר</span>
            <select
              className="rounded-md border border-slate-300 px-2 py-1.5 text-sm max-lg:min-h-11 max-lg:text-base"
              value={materialId}
              data-testid="material-select"
              disabled={busy}
              onChange={(e) => {
                setMaterialId(e.target.value);
                clearStrength();
                if (mesh) void runCheck(mesh, e.target.value);
              }}
            >
              {MJF_MATERIALS.map((m) => (
                <option key={m.id} value={m.id}>{m.nameHe}</option>
              ))}
            </select>
          </label>
        </>
      }
      panel={panel}
      view={
        mesh ? (
          <>
            <MjfViewer
              chamberMm={machine.buildVolumeMm}
              part={preview ? { mesh: preview.mesh, triangleColors: preview.triangleColors } : { mesh, triangleColors }}
              frame="part"
              frameKey={frameKey}
              showAxes
              markers={step === "improve" ? markers : undefined}
              partChildren={
                <>
                  {focus && report && (
                    <CameraFocus point={focus.point} focusKey={focus.key} distanceMm={Math.max(12, Math.max(report.mass.sizeMm.x, report.mass.sizeMm.y, report.mass.sizeMm.z) * 0.45)} />
                  )}
                  {preview?.extra}
                  {tools.partChildren}
                  {showCog && report && !preview && step === "check" && (
                    <group position={[cog.x, cog.y, cog.z]}>
                      <mesh renderOrder={22}>
                        <sphereGeometry args={[Math.max(0.6, Math.max(report.mass.sizeMm.x, report.mass.sizeMm.y, report.mass.sizeMm.z) * 0.02), 20, 12]} />
                        <meshBasicMaterial color="#f97316" depthTest={false} transparent />
                      </mesh>
                      <axesHelper args={[Math.max(4, Math.max(report.mass.sizeMm.x, report.mass.sizeMm.y, report.mass.sizeMm.z) * 0.12)]} renderOrder={22} />
                    </group>
                  )}
                </>
              }
              // Never null: the viewer wraps its canvas only when there is an
              // overlay, and switching between the two remounts the 3D view.
              overlay={tools.overlay ?? <></>}
              onPick={
                picking && step === "improve"
                  ? (point, normal) => {
                      setHoleSpecs((list) => [...list, { id: holeId++, kind: "manual", point, normal, diameterMm: drainDiameter }]);
                      setDrainDirty(true);
                    }
                  : pickRequest
                    ? pickRequest.handler
                    : tools.onPick
              }
            />
            {preview?.legendHe && (
              <div className="pointer-events-none absolute bottom-3 start-3 rounded-md bg-white/90 px-3 py-2 text-xs shadow" data-testid="prep-legend">
                {preview.legendHe}
              </div>
            )}
            {!preview && overlay !== "none" && (
              <div className="pointer-events-none absolute bottom-3 start-3 rounded-md bg-white/90 px-3 py-2 text-xs shadow" data-testid="prep-legend">
                {overlay === "thin" && "אדום: דק מדי · כתום: דק · אפור: תקין"}
                {overlay === "thick" && "כתום עד אדום: אזור עבה מדי · אפור: תקין"}
                {overlay === "gap" && "כתום: פונה אל מרווח צר מדי · אפור: תקין"}
                {overlay.startsWith("mark:") &&
                  (overlay === "mark:bodies-overlap" || overlay === "mark:bodyClearance"
                    ? "אדום: הפאות שבהן הגופים חופפים או קרובים מדי · אפור: תקין"
                    : overlay === "mark:shallow-face"
                      ? "מסומן: פאות כמעט שטוחות, ייראו בהן מדרגות · אפור: תקין"
                      : ["mark:degenerate-tris", "mark:short-edges", "mark:sliver-faces"].includes(overlay)
                        ? "מסומן: משולשים בעייתיים · אפור: תקין"
                        : "אדום: מתחת לסף · אפור: תקין")}
                {overlay === "regions" && "כחול: מקובע · סגול: עמוס · אפור: חופשי"}
                {overlay === "stress" && `כחול: לא עמוס · אדום: ${stressLimit.toFixed(1)} MPa ומעלה (חוזק ${material.strengthMpa} חלקי מקדם ביטחון ${DEFAULT_PREP.requiredSafetyFactor})`}
              </div>
            )}
          </>
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-1 text-center text-sm text-slate-400">
            <p>החלק יוצג כאן אחרי הטעינה</p>
            <p className="text-xs">אפשר לגרור קובץ STL לכל מקום במסך</p>
          </div>
        )
      }
      summary={
        report ? (
          <>
            {/* On a phone the bar is one scrolling line: what matters most comes first. */}
            {!desktop && statusKpi}
            {/* A very long file name must not push the bar wider than the screen. */}
            <Kpi labelHe="חלק" value={name.length > 48 ? `${name.slice(0, 30)}…${name.slice(-14)}` : name} />
            <Kpi labelHe="משקל" value={`${g1(weight)} ג׳`} testId="kpi-weight" />
            {report.trappedPowderGrams > 0 && <Kpi labelHe="אבקה כלואה" value={report.trappedPowderGrams < 0.05 ? "פחות מ-0.1 ג׳" : `+${g1(report.trappedPowderGrams)} ג׳`} tone="error" testId="kpi-trapped" />}
            <Kpi labelHe="נפח" value={`${(report.mass.volumeMm3 / 1000).toFixed(1)} סמ״ק`} testId="kpi-volume" />
            {desktop && statusKpi}
          </>
        ) : (
          <span className="text-slate-400">{!mesh ? "טענו חלק כדי לראות משקל, נפח ומצב" : busy ? "בודק את החלק…" : "בדיקת החלק לא הושלמה: אין משקל, נפח ומצב. בדקו שוב בשלב ״בדיקה״."}</span>
        )
      }
    />
  );
}