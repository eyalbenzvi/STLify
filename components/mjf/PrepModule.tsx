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
import { StlImportError } from "@/lib/import/stl";
import type { Finding, PartReport } from "@/lib/mjf/checks";
import { runMjfJob, MjfJobCancelled, type MjfJobHandle } from "@/lib/mjf/client";
import { standalonePartEstimate } from "@/lib/mjf/cost";
import { HE } from "@/lib/mjf/hebrew";
import { DRAIN_SIDES, latticeFillFraction, type DrainHole, type DrainSide } from "@/lib/mjf/lighten";
import { adviseOrientation } from "@/lib/mjf/orientationAdvice";
import {
  DEFAULT_DESIGN_RULES,
  DEFAULT_PREP,
  EMPTY_COST_RATES,
  MJF_MATERIALS,
  getMjfMachine,
  getMjfMaterial,
  type MjfCostRates,
} from "@/lib/mjf/profiles";
import { UNIT_LABEL_HE, UNIT_SCALE, type LengthUnit, type UnitGuess } from "@/lib/mjf/units";
import { ORIENTATIONS, rotateMesh } from "@/lib/nesting/orientations";
import { loadStlBuffer, toMillimetres } from "@/lib/parts/intake";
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
import {
  BOX_SIDES,
  BOX_SIDE_LABELS_HE,
  SCENARIO_PRESETS,
  oppositeSide,
  type BoxSide,
  type RegionPreview,
  type StrengthResult,
  type StrengthScenario,
} from "@/lib/strength";
import { MjfViewer, type ViewerMarker } from "./MjfViewer";
import { newId, type PoolPart } from "./nestPool";
import {
  DropZone,
  JobProgress,
  Kpi,
  ModuleShell,
  Notice,
  NumberInput,
  PrimaryButton,
  QuantityStepper,
  SecondaryButton,
  type StepDef,
} from "./ModuleShell";

type StepId = "load" | "check" | "improve" | "strength" | "export";
type Vec3 = { x: number; y: number; z: number };
/** One drain hole in the editable list. */
type HoleSpec =
  | { id: number; kind: "auto"; hole: DrainHole; diameterMm: number }
  | { id: number; kind: "manual"; point: Vec3; normal: Vec3; diameterMm: number };
let holeId = 1;

type Overlay = "none" | "thin" | "thick" | "gap" | "stress" | "regions";
type Message = { tone: "error" | "warn" | "info" | "ok"; text: string; action?: "drain" | "nest" };

interface PrepSession {
  name: string;
  source: { rawMesh: MeshData; unit: LengthUnit };
  mesh: MeshData;
  history: HistoryEntry[];
  origin: { partId: string; name: string } | null;
  holeSpecs: HoleSpec[];
  drainBase: MeshData | null;
  drainDirty: boolean;
  upChoice: number;
  step: StepId;
  materialId: string;
}

interface HistoryEntry {
  labelHe: string;
  mesh: MeshData;
  /** Volume, not grams: the material can change after the entry is made. */
  volumeMm3: number;
}

const machine = getMjfMachine("hpJetFusion5620");
const SAMPLES = [
  { file: "trimesh_featuretype.stl", labelHe: "חלק מעובד (באינצ׳ים)" },
  { file: "nasa_fablab_artifact.stl", labelHe: "חלק מבחן ייצור" },
  { file: "trimesh_idler_riser.stl", labelHe: "תושבת קטנה (באינצ׳ים)" },
];

const SEVERITY_STYLE: Record<Finding["severity"], { dot: string; labelHe: string }> = {
  error: { dot: "bg-red-500", labelHe: "חוסם הדפסה" },
  warn: { dot: "bg-amber-500", labelHe: "כדאי לבדוק" },
  info: { dot: "bg-slate-400", labelHe: "לידיעה" },
};

/** Button label for a finding's fix, or null when there is no tool for it yet. */
function fixLabelHe(fix: Finding["fix"], targetMm?: number): string | null {
  if (fix === "repair") return "תקן אוטומטית";
  if (fix === "thicken") return targetMm ? `עבה את הדפנות הדקות ל-${targetMm} מ״מ` : "עבה את הדפנות הדקות";
  if (fix === "widenGap") return targetMm ? `הרחב את המרווחים ל-${targetMm} מ״מ` : "הרחב את המרווחים";
  if (fix === "rotateToFit") return "סובב לכיוון שנכנס לתא";
  if (fix === "split") return "חתוך לחלקים שנכנסים לתא";
  if (fix === "separate") return "הפרד לחלקים נפרדים";
  if (fix === "hollow" || fix === "lattice") return "עבור לריקון";
  if (fix === "drain") return "עבור לניקוז";
  return null;
}

const g1 = (v: number): string => (v >= 100 ? v.toFixed(0) : v.toFixed(1));
const grams = (volumeMm3: number, density: number): number => (volumeMm3 / 1000) * density;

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

/** Per-triangle RGB for the active overlay. */
function overlayColors(
  overlay: Overlay,
  report: PartReport | null,
  strength: StrengthResult | null,
  regions: Pick<RegionPreview, "fixedTriangles" | "loadTriangles"> | null,
  limitMpa: number
): Float32Array | null {
  const base = [0.62, 0.66, 0.72];
  const paint = (n: number, pick: (t: number) => [number, number, number] | null): Float32Array => {
    const out = new Float32Array(n * 3);
    for (let t = 0; t < n; t++) {
      const c = pick(t) ?? base;
      out[t * 3] = c[0];
      out[t * 3 + 1] = c[1];
      out[t * 3 + 2] = c[2];
    }
    return out;
  };
  if (overlay === "thin" && report) {
    const w = report.wallThickness;
    return paint(w.length, (t) =>
      w[t] < DEFAULT_DESIGN_RULES.minWallErrorMm ? [0.86, 0.15, 0.15] : w[t] < DEFAULT_DESIGN_RULES.minWallWarnMm ? [0.96, 0.62, 0.04] : null
    );
  }
  if (overlay === "thick" && report) {
    const s = report.sectionThickness;
    const limit = DEFAULT_DESIGN_RULES.thickSectionWarnMm;
    return paint(s.length, (t) => {
      if (s[t] <= limit) return null;
      const k = Math.min(1, (s[t] - limit) / limit);
      return [0.96, 0.62 - 0.45 * k, 0.04];
    });
  }
  if (overlay === "gap" && report) {
    const g = report.gapWidth;
    return paint(g.length, (t) => (g[t] < DEFAULT_DESIGN_RULES.minBodyClearanceMm ? [0.96, 0.62, 0.04] : null));
  }
  if (overlay === "regions" && regions) {
    // Blue = held, magenta = loaded: neither is a status colour.
    return paint(regions.fixedTriangles.length, (t) =>
      regions.fixedTriangles[t] ? [0.15, 0.39, 0.92] : regions.loadTriangles[t] ? [0.75, 0.15, 0.83] : null
    );
  }
  if (overlay === "stress" && strength) {
    const s = strength.triangleStressMpa;
    return paint(s.length, (t) => {
      if (!Number.isFinite(s[t])) return null;
      // Blue (unloaded) through green and yellow to red (at the limit).
      const k = Math.min(1, Math.max(0, s[t] / limitMpa));
      if (k < 0.33) return [0.15, 0.35 + k * 1.5, 0.9 - k * 1.5];
      if (k < 0.66) return [0.15 + (k - 0.33) * 2.5, 0.85, 0.4 - (k - 0.33) * 1.0];
      return [0.97, 0.85 - (k - 0.66) * 2.2, 0.08];
    });
  }
  return null;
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
  const [job, setJob] = useState<{ fraction: number; labelHe: string } | null>(null);
  const [message, setMessage] = useState<Message | null>(null);
  const [overlay, setOverlay] = useState<Overlay>("none");
  const [frameKey, setFrameKey] = useState("0");
  const [restored, setRestored] = useState(false);
  const handle = useRef<MjfJobHandle<unknown> | null>(null);
  const drainCard = useRef<HTMLElement | null>(null);

  // Improve
  const [mode, setMode] = useState<"hollow" | "lattice">("hollow");
  const [shellMm, setShellMm] = useState(DEFAULT_PREP.hollowWallMm);
  const [cellMm, setCellMm] = useState(DEFAULT_PREP.latticeCellMm);
  const [latticeWallMm, setLatticeWallMm] = useState(DEFAULT_PREP.latticeWallMm);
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
  const preset = SCENARIO_PRESETS.find((p) => p.id === presetId) ?? SCENARIO_PRESETS[0];

  const setStep = (next: StepId): void => {
    setStepRaw(next);
    // A note about one step makes no sense on another.
    setMessage((m) => (m && m.tone === "error" ? m : null));
    setPicking(false);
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

  const runCheck = useCallback(
    async (target: MeshData, material_: string): Promise<PartReport | null> => {
      const r = await run("בודק את החלק", (o) =>
        runMjfJob("check", { mesh: target, machineId: machine.id, materialId: material_, rules: DEFAULT_DESIGN_RULES }, o)
      );
      if (r) setReport(r);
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
      setFrameKey(String(Date.now()));
      setStepRaw("check");
      const r = await runCheck(mm, material_ ?? materialId);
      if (r) setHistory([{ labelHe: "החלק כפי שנטען", mesh: mm, volumeMm3: r.mass.volumeMm3 }]);
    },
    [runCheck, materialId, clearStrength, resetDrain]
  );

  const receive = useCallback(
    (partName: string, buffer: ArrayBuffer) => {
      try {
        const loaded = loadStlBuffer(partName, buffer);
        setMessage(null);
        setOrigin(null);
        if (loaded.guess.confident) void accept(partName, loaded.rawMesh, "mm");
        else {
          setStepRaw("load");
          setPending({ name: partName, rawMesh: loaded.rawMesh, guess: loaded.guess });
        }
      } catch (err) {
        setMessage({
          tone: "error",
          text: err instanceof StlImportError ? err.message : "הקובץ לא נקרא. ודאו שזה קובץ STL תקין.",
        });
      }
    },
    [accept]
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
  const pendingSession = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (!sessionReady || busy) return;
    if (!mesh || !source) {
      pendingSession.current = null;
      // A new file waiting for its units is not a reason to forget the old one.
      return;
    }
    const save = (): void => {
      pendingSession.current = null;
      void storeSet(PREP_SESSION_KEY, {
        name, source, mesh, history, origin, holeSpecs, drainBase, drainDirty, upChoice, step, materialId,
      } satisfies PrepSession);
    };
    pendingSession.current = save;
    const timer = setTimeout(save, 700);
    return () => clearTimeout(timer);
  }, [sessionReady, busy, name, source, mesh, history, origin, holeSpecs, drainBase, drainDirty, upChoice, step, materialId]);
  useEffect(() => {
    const flush = (): void => {
      if (document.visibilityState === "hidden") pendingSession.current?.();
    };
    document.addEventListener("visibilitychange", flush);
    window.addEventListener("pagehide", flush);
    return () => {
      document.removeEventListener("visibilitychange", flush);
      window.removeEventListener("pagehide", flush);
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
    void (arriving ? storeGet<Handoff>(PREP_HANDOFF_KEY) : Promise.resolve<Handoff | undefined>(undefined)).then((h) => {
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
      options: { replaceLast?: boolean; keepDrain?: boolean; reframe?: boolean } = {}
    ) => {
      setMesh(next);
      clearStrength();
      setOverlay("none");
      // Planned and drilled holes belong to the previous geometry.
      if (!options.keepDrain) resetDrain();
      if (options.reframe) setFrameKey(String(Date.now()));
      const r = await runCheck(next, materialId);
      const entry = { labelHe, mesh: next, volumeMm3: r?.mass.volumeMm3 ?? 0 };
      setHistory((h) => (options.replaceLast ? [...h.slice(0, -1), entry] : [...h, entry]));
      // The note is written AFTER the re-check, so it can only claim what
      // the new geometry actually shows.
      if (note) setMessage(note(r));
    },
    [runCheck, materialId, resetDrain, clearStrength]
  );

  const undo = useCallback(async () => {
    if (history.length < 2) return;
    const previous = history[history.length - 2];
    setHistory((h) => h.slice(0, -1));
    setMesh(previous.mesh);
    clearStrength();
    setOverlay("none");
    resetDrain();
    setFrameKey(String(Date.now()));
    await runCheck(previous.mesh, materialId);
    setMessage({ tone: "info", text: "הפעולה האחרונה בוטלה." });
  }, [history, runCheck, materialId, resetDrain, clearStrength]);

  const repair = async (): Promise<void> => {
    if (!mesh) return;
    const r = await run("מתקן את הרשת", (o) => runMjfJob("repair", { mesh }, o));
    if (!r) return;
    if (r.succeeded && r.mesh) await commit("תיקון רשת", r.mesh, () => ({ tone: "ok", text: r.messageHe }));
    else setMessage({ tone: "error", text: r.messageHe || "התיקון האוטומטי לא הצליח לסגור את הרשת." });
  };

  const lighten = async (): Promise<void> => {
    if (!mesh) return;
    const settings = {
      shellMm,
      lattice: mode === "lattice" ? { kind: DEFAULT_PREP.latticeKind, cellMm, wallMm: latticeWallMm } : null,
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
    });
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
        { mesh: base, sides: drainSides, diameterMm: drainDiameter, passageMm: DEFAULT_DESIGN_RULES.minPowderPassageMm },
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
        ? { tone: "info", text: "לא נמצא חלל שהאבקה כלואה בו. אם בכל זאת דרוש חור, הוסיפו אותו בלחיצה על החלק." }
        : { tone: "info", text: `${HE.holes(auto)} מסומנים באדום על החלק. אפשר לשנות קוטר, להסיר חור או להוסיף חור בלחיצה, ואז לקדוח.` }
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
          : `${HE.holes(r.holes.length)} קדוחים בחלק, ולא נשאר חלל סגור. אפשר עדיין לשנות או להסיר כל חור.`,
      }),
      { replaceLast: wasDrilled, keepDrain: true }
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

  /** Hand the part back to the nesting list it came from. */
  const saveToNest = async (): Promise<void> => {
    if (!mesh || !origin) return;
    const ok = await storeSet(PREP_RETURN_KEY, { partId: origin.partId, name: origin.name, mesh });
    if (ok) {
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
    }));
  };

  /** Turn the part to the diagonal orientation in which it fits the chamber. */
  const rotateBy = async (rotation: number[]): Promise<void> => {
    if (!mesh) return;
    const p = mesh.positions;
    const out = new Float32Array(p.length);
    for (let i = 0; i < p.length; i += 3) {
      for (let r = 0; r < 3; r++) out[i + r] = rotation[r * 3] * p[i] + rotation[r * 3 + 1] * p[i + 1] + rotation[r * 3 + 2] * p[i + 2];
    }
    const rotated = toMillimetres({ positions: out, indices: mesh.indices }, "mm");
    resetDrain();
    await commit("סיבוב לאלכסון שנכנס לתא", rotated, () => ({ tone: "ok", text: "החלק סובב לכיוון שבו הוא נכנס לתא. בטבלת הקינון בחרו ״נעול״ בכיוון ההדפסה שלו, אחרת הקינון יסובב אותו חזרה." }), { reframe: true });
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
    const ok = await storeSet(NEST_POOL_KEY, { ...(saved ?? {}), pool: [...(saved?.pool ?? []), row] });
    if (ok) {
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
    () => overlayColors(overlay, report, strength, regions ?? strength, stressLimit),
    [overlay, report, strength, regions, stressLimit]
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
        const kept = mode === "lattice" ? shellVolume + (v - shellVolume) * latticeFillFraction(DEFAULT_PREP.latticeKind, cellMm, latticeWallMm) : shellVolume;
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
    if (f.fix === "repair") void repair();
    else if (f.fix === "thicken" || f.fix === "widenGap") void reshapeTo(f.fix, f.fixTargetMm ?? 1);
    else if (f.fix === "rotateToFit" && f.fixRotation) void rotateBy(f.fixRotation);
    else if (f.fix === "split") void toPieces("chamber");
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
        <DropZone
          titleHe="גררו לכאן קובץ STL"
          hintHe="אפשר לגרור לכל מקום במסך, או ללחוץ לבחירת קובץ. הקובץ נשאר במחשב הזה ואינו נשלח לשום מקום."
          onFiles={(files) => void files[0].arrayBuffer().then((b) => receive(files[0].name, b))}
          testId="prep-file-input"
        />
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
            <ul className="flex flex-col gap-2" data-testid="prep-findings">
              {report.findings.map((f, i) => {
                const actionLabel = fixLabelHe(f.fix, f.fixTargetMm);
                const style = SEVERITY_STYLE[f.severity];
                return (
                  <li key={i} data-testid={`prep-finding-${f.id}`} className="rounded-md border border-slate-200 p-3">
                    <p className="flex items-center gap-2 text-sm font-bold">
                      <span className={`h-2.5 w-2.5 flex-none rounded-full ${style.dot}`} aria-hidden />
                      {f.titleHe}
                      <span className="ms-auto text-xs font-normal text-slate-400">{style.labelHe}</span>
                    </p>
                    <p className="mt-1 text-sm leading-relaxed text-slate-600">{f.detailHe}</p>
                    {f.fixHintHe && (
                      <p className="mt-1 text-sm leading-relaxed text-slate-800" data-testid={`prep-hint-${f.id}`}>{f.fixHintHe}</p>
                    )}
                    <div className="mt-2 flex flex-wrap gap-2">
                      {actionLabel && (
                        <SecondaryButton onClick={() => applyFix(f)} disabled={busy} testId={`prep-fix-${f.id}`}>
                          {actionLabel}
                        </SecondaryButton>
                      )}
                      {f.overlay && (
                        <SecondaryButton onClick={() => setOverlay(overlay === f.overlay ? "none" : (f.overlay as Overlay))} testId={`prep-show-${f.id}`}>
                          {overlay === f.overlay ? "הסתר סימון" : "הצג על החלק"}
                        </SecondaryButton>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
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
    const lightenLabel = mode === "lattice" ? "בנה שריג פנימי" : "רוקן את החלק";
    const DrainButton = trapped || drainBase !== null ? PrimaryButton : SecondaryButton;
    panel = (
      <div className="flex flex-col gap-4">
        {progress}
        {note}
        {material.flexible && (
          <Notice tone="warn">ב-TPU ריקון או שריג משנים מאוד את הקשיחות והתחושה של החלק. ודאו עם הלקוח לפני ביצוע.</Notice>
        )}
        <section className="rounded-lg border border-slate-200 p-3">
          <h3 className="mb-2 text-sm font-bold text-slate-700">הפחתת משקל</h3>
          <div role="radiogroup" aria-label="שיטה" className="mb-3 flex gap-1">
            {([["hollow", "ריקון (Hollow)"], ["lattice", "שריג פנימי (Lattice)"]] as const).map(([value, labelHe]) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={mode === value}
                data-testid={`prep-mode-${value}`}
                onClick={() => setMode(value)}
                className={`flex-1 rounded-md px-3 py-1.5 text-sm ${mode === value ? "bg-slate-800 text-white" : "bg-slate-100 text-slate-700 hover:bg-slate-200"}`}
              >
                {labelHe}
              </button>
            ))}
          </div>
          <p className="mb-3 text-xs leading-relaxed text-slate-500">
            {mode === "hollow"
              ? "מרוקן את פנים החלק ומשאיר דופן חיצונית. חוסך הכי הרבה חומר, ומחליש את החלק."
              : "ממלא את הפנים במבנה גירואיד. חוסך פחות, והחלק נשאר קשיח יותר מחלק מרוקן."}
          </p>
          <div className="grid grid-cols-2 gap-3">
            <NumberInput labelHe="עובי דופן חיצונית" unitHe="מ״מ" value={shellMm} min={0.8} max={20} step={0.5} onChange={setShellMm} testId="prep-shell" />
            {mode === "lattice" && (
              <>
                <NumberInput labelHe="גודל תא" unitHe="מ״מ" value={cellMm} min={4} max={40} onChange={setCellMm} />
                <NumberInput labelHe="עובי דופן השריג (מינימלי)" unitHe="מ״מ" value={latticeWallMm} min={0.5} max={5} step={0.1} onChange={setLatticeWallMm} />
              </>
            )}
          </div>
          {forecast !== null && (
            <p className="mt-2 text-xs text-slate-500" data-testid="prep-forecast">
              משקל צפוי: כ-{g1(forecast)} ג׳ במקום {g1(weight)} ג׳ (הערכה גסה לפני החישוב).
            </p>
          )}
          {mode === "lattice" && cellMm / 2 - latticeWallMm < DEFAULT_DESIGN_RULES.minPowderPassageMm && (
            <p className="mt-2 text-xs text-amber-700">
              המעבר בין דפנות השריג ({(cellMm / 2 - latticeWallMm).toFixed(1)} מ״מ) צר מ-{DEFAULT_DESIGN_RULES.minPowderPassageMm} מ״מ, והאבקה עלולה להיתקע בו.
            </p>
          )}
          <div className="mt-3">
            <PrimaryButton onClick={() => void lighten()} disabled={busy || !mesh} testId="prep-lighten">
              {lightenLabel}
            </PrimaryButton>
          </div>
          <details className="mt-3">
            <summary className="cursor-pointer text-sm text-slate-600">יש לי משקל יעד</summary>
            <div className="mt-2 flex items-end gap-2">
              <NumberInput labelHe="משקל רצוי" unitHe="גרם" value={targetGrams} min={0} max={100000} onChange={setTargetGrams} testId="prep-target" />
              <SecondaryButton onClick={() => void solveTarget()} disabled={busy || !(targetGrams > 0)} testId="prep-target-solve">
                מצא עובי דופן
              </SecondaryButton>
            </div>
          </details>
        </section>

        <section className="rounded-lg border border-slate-200 p-3" data-testid="prep-drain-card" ref={drainCard}>
          <h3 className="mb-2 text-sm font-bold text-slate-700">חורי ניקוז</h3>
          <p className="mb-3 text-xs leading-relaxed text-slate-500">
            {trapped
              ? "יש בחלק חלל שהאבקה כלואה בו. חורי הניקוז משמשים לניקוי האבקה אחרי ההדפסה, בהתזה ובאוויר דחוס: שני חורים בצדדים מנוגדים מאפשרים לנשוף מצד אחד ולהוציא מהשני. בחרו צדדים שאינם פאות נראות; הצדדים מתייחסים לחלק כפי שהוא מוצג כאן."
              : "לא נמצא כרגע חלל שהאבקה כלואה בו. אפשר עדיין להוסיף חור ידנית בלחיצה על החלק."}
          </p>
          <fieldset className="mb-3">
            <legend className="mb-1 text-sm text-slate-600">מאילו צדדים לקדוח</legend>
            <div className="grid grid-cols-2 gap-x-3 gap-y-1">
              {DRAIN_SIDES.map((side) => (
                <label key={side.id} className="flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={drainSides.includes(side.id)}
                    data-testid={`prep-drain-side-${side.id}`}
                    onChange={(e) => {
                      setDrainSides((list) => (e.target.checked ? [...list, side.id] : list.filter((x) => x !== side.id)));
                    }}
                  />
                  {side.labelHe}
                </label>
              ))}
            </div>
          </fieldset>
          <NumberInput
            labelHe="קוטר לחורים חדשים"
            unitHe="מ״מ"
            value={drainDiameter}
            min={DEFAULT_PREP.minDrainHoleDiameterMm}
            max={20}
            step={0.5}
            onChange={setDrainDiameter}
          />
          <div className="mt-3 flex flex-wrap gap-2">
            <SecondaryButton onClick={() => void previewDrain()} disabled={busy || !mesh || drainSides.length === 0} testId="prep-drain-preview">
              הצע חורים והצג על החלק
            </SecondaryButton>
            <SecondaryButton onClick={() => setPicking((v) => !v)} disabled={busy || !mesh} testId="prep-drain-pick">
              {picking ? "סיום הוספה ידנית" : "הוסף חור בלחיצה על החלק"}
            </SecondaryButton>
          </div>
          {picking && (
            <p className="mt-2 rounded bg-blue-50 px-2 py-1.5 text-xs text-blue-800" data-testid="prep-drain-picking">
              לחצו על החלק במקום שבו רוצים חור. החור נקדח בניצב למשטח, בעומק הדופן באותה נקודה.
            </p>
          )}
          {drainNotes.map((note, i) => (
            <p key={i} className="mt-2 rounded bg-amber-50 px-2 py-1.5 text-xs text-amber-900" data-testid="prep-drain-note">
              {note}
            </p>
          ))}
          {holeSpecs.length > 0 && (
            <>
              <p className="mt-3 text-xs text-slate-500" data-testid="prep-drain-status">
                {drainBase === null
                  ? "החורים מתוכננים ועדיין לא נקדחו."
                  : drainDirty
                    ? "הרשימה שונתה. לחצו ״עדכן״ כדי להחיל את השינוי על החלק."
                    : "החורים האלה קדוחים בחלק. אפשר לשנות קוטר או להסיר חור בכל רגע."}
              </p>
              <ul className="mt-1 flex flex-col gap-1 text-sm" data-testid="prep-drain-list">
                {holeSpecs.map((h, i) => (
                  <li key={h.id} className="flex items-center gap-2 rounded bg-slate-50 px-2 py-1.5">
                    <span className="flex-1">
                      {h.kind === "auto"
                        ? `חור אוטומטי ${DRAIN_SIDES.find((d) => d.id === h.hole.side)?.labelHe ?? ""}`
                        : `חור ידני ${holeSpecs.slice(0, i + 1).filter((x) => x.kind === "manual").length}`}
                    </span>
                    <label className="flex items-center gap-1 text-xs text-slate-500">
                      <span>קוטר</span>
                      <select
                        aria-label={`קוטר חור ${i + 1}`}
                        className="rounded border border-slate-300 bg-white px-1 py-0.5 text-xs"
                        value={h.diameterMm}
                        data-testid="prep-drain-hole-diameter"
                        onChange={(e) => editHole(h.id, { diameterMm: Number(e.target.value) })}
                      >
                        {[...new Set([2, 3, 4, 5, 6, 8, 10, h.diameterMm])].sort((a, b) => a - b).map((d) => (
                          <option key={d} value={d}>{d} מ״מ</option>
                        ))}
                      </select>
                    </label>
                    <button type="button" className="text-xs text-red-600 underline" data-testid="prep-drain-hole-remove" onClick={() => editHole(h.id, null)}>
                      הסר
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
          {drainBase !== null && holeSpecs.length === 0 && (
            <p className="mt-3 text-xs text-amber-700" data-testid="prep-drain-status">
              כל החורים הוסרו מהרשימה. לחצו ״עדכן״ כדי להחזיר את החלק למצבו לפני הקידוח.
            </p>
          )}
          <div className="mt-3">
            <DrainButton
              onClick={() => void (drainBase !== null ? drillHoles(holeSpecs) : drain())}
              disabled={busy || !mesh || (drainBase !== null ? !drainDirty : drainSides.length === 0 && holeSpecs.length === 0)}
              testId="prep-drain"
            >
              {drainBase === null ? "קדח חורי ניקוז" : drainDirty ? "עדכן את החורים בחלק" : "החורים מעודכנים"}
            </DrainButton>
          </div>
        </section>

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
    const kind = preset.kind;
    const needsLoadSide = kind !== "gravity" && kind !== "drop";
    // Any change of input makes the result on screen a result for something else.
    const changed = <T,>(setter: (v: T) => void) => (v: T): void => {
      setter(v);
      clearStrength();
    };
    const tone = !strength
      ? ""
      : strength.comparativeOnly
        ? "border-slate-200 bg-slate-50"
        : strength.reliability === "invalid"
          ? "border-amber-300 bg-amber-50"
          : !strength.passes
            ? "border-red-200 bg-red-50"
            : strength.reliability === "limited"
              ? "border-amber-200 bg-amber-50"
              : "border-emerald-200 bg-emerald-50";
    panel = (
      <div className="flex flex-col gap-3">
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-slate-600">תרחיש</span>
          <select
            className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
            value={presetId}
            data-testid="prep-scenario"
            onChange={(e) => {
              const next = SCENARIO_PRESETS.find((p) => p.id === e.target.value) ?? SCENARIO_PRESETS[0];
              setPresetId(next.id);
              setMagnitude(next.defaultMagnitude);
              clearStrength();
            }}
          >
            {SCENARIO_PRESETS.map((p) => (
              <option key={p.id} value={p.id}>{p.nameHe}</option>
            ))}
          </select>
          <span className="text-xs text-slate-500">{preset.descriptionHe}</span>
        </label>
        <NumberInput labelHe={preset.magnitudeLabelHe} unitHe={preset.unitHe} value={magnitude} min={0} step={preset.defaultMagnitude >= 10 ? 10 : 0.1} onChange={changed(setMagnitude)} testId="prep-magnitude" />
        <div className="grid grid-cols-2 gap-3">
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-slate-600">{kind === "drop" ? "הצד שפוגע ברצפה" : "הצד המקובע"}</span>
            <select
              className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
              value={fixedSide}
              data-testid="prep-fixed-side"
              onChange={(e) => {
                const side = e.target.value as BoxSide;
                setFixedSide(side);
                setLoadSide(oppositeSide(side));
                clearStrength();
              }}
            >
              {BOX_SIDES.map((s) => (
                <option key={s} value={s}>{BOX_SIDE_LABELS_HE[s]}</option>
              ))}
            </select>
          </label>
          {needsLoadSide && (
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-slate-600">הצד שעליו פועל העומס</span>
              <select className="rounded-md border border-slate-300 px-2 py-1.5 text-sm" value={loadSide} onChange={(e) => changed(setLoadSide)(e.target.value as BoxSide)}>
                {BOX_SIDES.filter((s) => s !== fixedSide).map((s) => (
                  <option key={s} value={s}>{BOX_SIDE_LABELS_HE[s]}</option>
                ))}
              </select>
            </label>
          )}
          {kind === "gravity" && (
            // Gravity has a direction of its own; it used to be taken, unseen,
            // as "away from the fixture", which is the mildest case there is.
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-slate-600">כיוון הכובד (לאן החלק נמשך)</span>
              <select className="rounded-md border border-slate-300 px-2 py-1.5 text-sm" value={gravitySide} data-testid="prep-gravity-side" onChange={(e) => changed(setGravitySide)(e.target.value as BoxSide)}>
                {BOX_SIDES.map((s) => (
                  <option key={s} value={s}>{BOX_SIDE_LABELS_HE[s]}</option>
                ))}
              </select>
            </label>
          )}
          {kind === "drop" && (
            <NumberInput labelHe="מסה נוספת שהחלק נושא" unitHe="גרם" value={extraMass} min={0} max={100000} step={10} onChange={changed(setExtraMass)} hintHe="תכולה של בית או מארז" />
          )}
        </div>
        <p className="text-xs text-slate-500">הצירים מסומנים בפינת התצוגה. ״הצג אזורים״ צובע את מה שיוחזק ואת מה שיועמס, לפני החישוב.</p>
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-slate-600">דיוק החישוב</span>
          <select className="rounded-md border border-slate-300 px-2 py-1.5 text-sm" value={quality} data-testid="prep-quality" onChange={(e) => changed(setQuality)(Number(e.target.value))}>
            <option value={25000}>מהיר</option>
            <option value={60000}>רגיל</option>
            <option value={150000}>מדויק (איטי)</option>
          </select>
        </label>
        {progress}
        {note}
        <div className="flex gap-2">
          <div className="flex-1">
            <PrimaryButton onClick={() => void analyze()} disabled={busy || !mesh} testId="prep-analyze">
              חשב
            </PrimaryButton>
          </div>
          <SecondaryButton onClick={() => void showRegions()} disabled={busy || !mesh} testId="prep-show-regions">
            הצג אזורים
          </SecondaryButton>
        </div>
        {regions && !strength && !busy && (
          <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm" data-testid="prep-regions">
            <dt className="text-slate-500">שטח מקובע (כחול)</dt><dd>{regions.fixedAreaMm2.toFixed(0)} ממ״ר</dd>
            {regions.loadAreaMm2 > 0 && (
              <>
                <dt className="text-slate-500">שטח עמוס (סגול)</dt><dd>{regions.loadAreaMm2.toFixed(0)} ממ״ר</dd>
              </>
            )}
          </dl>
        )}
        {regions && !strength && !busy && regions.warningsHe.map((w, i) => <Notice key={i} tone="warn">{w}</Notice>)}
        {strength && !busy && (
          <>
            <div data-testid="prep-strength-verdict" data-reliability={strength.reliability} className={`rounded-lg border p-3 ${tone}`}>
              <p className="text-sm font-bold leading-relaxed">{strength.summaryHe}</p>
            </div>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
              {!strength.comparativeOnly && strength.reliability !== "invalid" && (
                <>
                  <dt className="text-slate-500">מקדם ביטחון</dt>
                  <dd data-testid="prep-safety-factor">{Number.isFinite(strength.safetyFactor) ? strength.safetyFactor.toFixed(1) : "גבוה מאוד"}</dd>
                </>
              )}
              <dt className="text-slate-500">מאמץ מרבי</dt>
              <dd>{strength.maxVonMisesMpa.toFixed(1)} MPa · מותר {strength.allowableMpa.toFixed(1)}</dd>
              <dt className="text-slate-500">תזוזה מרבית</dt>
              <dd>{strength.maxDisplacementMm.toFixed(2)} מ״מ</dd>
              <dt className="text-slate-500">מעוות מרבי</dt>
              <dd>{(strength.maxStrain * 100).toFixed(2)}%</dd>
              <dt className="text-slate-500">שטח מקובע / עמוס</dt>
              <dd>{strength.fixedAreaMm2.toFixed(0)} / {strength.loadAreaMm2.toFixed(0)} ממ״ר</dd>
              <dt className="text-slate-500">רזולוציה</dt>
              <dd>{strength.voxelMm.toFixed(2)} מ״מ · {strength.elementCount.toLocaleString("en-US")} אלמנטים</dd>
              <dt className="text-slate-500">נתוני החומר בחישוב</dt>
              <dd>מודול {material.youngMpa.toLocaleString("en-US")} MPa · חוזק {material.strengthMpa} MPa</dd>
            </dl>
            {strength.warningsHe.map((w, i) => (
              <Notice key={i} tone="warn">{w}</Notice>
            ))}
            {strength.reliability !== "ok" && quality < 150000 && !strength.comparativeOnly && (
              <SecondaryButton
                testId="prep-recompute-fine"
                onClick={() => {
                  setQuality(150000);
                  setStrength(null);
                  setMessage({ tone: "info", text: "הדיוק הועלה ל״מדויק״. לחצו ״חשב״ שוב." });
                }}
              >
                העלה את הדיוק וחשב שוב
              </SecondaryButton>
            )}
            <Notice tone="info">
              {strength.notesHe.join(" ")} החישוב ליניארי, לעומס רגעי בטמפרטורת החדר ובחומר יבש. זו הערכה הנדסית, לא אישור תכן: התעייפות, זחילה, קריסה, חום ולחות אינם נבדקים.
            </Notice>
            <div className="flex flex-wrap gap-2">
              <SecondaryButton onClick={() => setOverlay(overlay === "stress" ? "none" : "stress")}>
                {overlay === "stress" ? "הסתר מפת מאמצים" : "הצג מפת מאמצים"}
              </SecondaryButton>
              <SecondaryButton onClick={() => setOverlay(overlay === "regions" ? "stress" : "regions")} testId="prep-toggle-regions">
                {overlay === "regions" ? "חזרה למפת המאמצים" : "הצג אזורי קיבוע ועומס"}
              </SecondaryButton>
            </div>
          </>
        )}
        {toExport}
      </div>
    );
  } else {
    const before = original ? grams(original.volumeMm3, density) : 0;
    const rate = (key: "powderPricePerKg" | "agentsCostPerBuild" | "machineHourRate" | "laborCostPerBuild", labelHe: string, unitHe: string) => (
      <NumberInput labelHe={labelHe} unitHe={unitHe} value={rates[key] ?? Number.NaN} min={0} onChange={(v) => setRates((r) => ({ ...r, [key]: v }))} hintHe={rates[key] === null ? "לא הוזן" : undefined} />
    );
    panel = (
      <div className="flex flex-col gap-3">
        {progress}
        {note}
        {report && !report.printable && (
          <Notice tone="error">
            {report.errorCount === 1 ? "נשארה בעיה חוסמת אחת" : `נשארו ${report.errorCount} בעיות חוסמות`}. אפשר להוריד את הקובץ, אבל הוא אינו מוכן להדפסה.{" "}
            <button type="button" className="font-bold underline" data-testid="prep-export-see-problems" onClick={() => setStep("check")}>
              הצג את הבעיות
            </button>
          </Notice>
        )}
        <table className="w-full border-collapse text-sm" data-testid="prep-before-after">
          <thead>
            <tr className="bg-slate-50 text-xs text-slate-500">
              <th className="border border-slate-200 px-2 py-1.5 text-start" />
              <th className="border border-slate-200 px-2 py-1.5 text-start">לפני</th>
              <th className="border border-slate-200 px-2 py-1.5 text-start">אחרי</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td className="border border-slate-200 px-2 py-1.5">משקל</td>
              <td className="border border-slate-200 px-2 py-1.5">{g1(before)} ג׳</td>
              <td className="border border-slate-200 px-2 py-1.5 font-bold">{g1(weight)} ג׳</td>
            </tr>
            <tr>
              <td className="border border-slate-200 px-2 py-1.5">חיסכון</td>
              <td className="border border-slate-200 px-2 py-1.5">—</td>
              <td className="border border-slate-200 px-2 py-1.5">{before > 0 ? `${(((before - weight) / before) * 100).toFixed(0)}%` : "—"}</td>
            </tr>
            <tr>
              <td className="border border-slate-200 px-2 py-1.5">מה נעשה</td>
              <td className="border border-slate-200 px-2 py-1.5">—</td>
              <td className="border border-slate-200 px-2 py-1.5">{history.length > 1 ? history.slice(1).map((h) => h.labelHe).join(", ") : "ללא שינוי"}</td>
            </tr>
          </tbody>
        </table>
        {estimate && (
          <div className="rounded-lg border border-slate-200 p-3 text-sm">
            <h3 className="mb-1 font-bold text-slate-700">הערכת עלות לחלק בודד</h3>
            <p className="text-slate-600">
              חלקו בעוגה טיפוסית (צפיפות 10%): {(estimate.shareOfBuild * 100).toFixed(2)}%.{" "}
              {estimate.cost.price === null
                ? "לא הוזנו כל המחירים, ולכן אין סכום."
                : `מחיר משוער: ${estimate.cost.price.toFixed(0)} ${rates.currencyHe}.`}
            </p>
            <p className="mt-1 text-xs text-slate-400">ההערכה תלויה בחלקים שיודפסו יחד איתו. המספר המדויק מתקבל במודול הקינון.</p>
            <details className="mt-2">
              <summary className="cursor-pointer text-slate-600">מחירים (נשמרים במכשיר, משותפים עם הקינון)</summary>
              <div className="mt-2 grid grid-cols-2 gap-3">
                {rate("powderPricePerKg", "מחיר אבקה", `${rates.currencyHe} לק״ג`)}
                {rate("agentsCostPerBuild", "אייג׳נטים", `${rates.currencyHe} לעוגה`)}
                {rate("machineHourRate", "שעת מכונה", `${rates.currencyHe} לשעה`)}
                {rate("laborCostPerBuild", "עבודה", `${rates.currencyHe} לעוגה`)}
                <NumberInput labelHe="תוספת על העלות" unitHe="%" value={rates.marginPct} min={0} max={500} onChange={(v) => setRates((r) => ({ ...r, marginPct: v }))} />
              </div>
            </details>
          </div>
        )}
        {origin ? (
          <PrimaryButton onClick={() => void saveToNest()} disabled={!mesh || busy} testId="prep-save-to-nest">
            שמור וחזור לרשימת הקינון
          </PrimaryButton>
        ) : (
          <div className="rounded-lg border border-slate-200 p-3">
            <h3 className="mb-2 text-sm font-bold text-slate-700">המשך לקינון</h3>
            <div className="flex items-center gap-3">
              <span className="text-sm text-slate-600">כמות</span>
              <QuantityStepper value={nestQuantity} onChange={setNestQuantity} min={1} max={100000} ariaLabel="כמות לרשימת הקינון" testId="prep-nest-qty" />
              <div className="flex-1">
                <PrimaryButton onClick={() => void addToNest()} disabled={!mesh || busy} testId="prep-add-to-nest">
                  הוסף לרשימת הקינון
                </PrimaryButton>
              </div>
            </div>
          </div>
        )}
        <SecondaryButton
          testId="prep-download"
          disabled={!mesh}
          onClick={() => {
            if (!mesh) return;
            const base = name.replace(/\.stl$/i, "") || "part";
            downloadBlob(meshDataToBinaryStl(mesh), `${base}-mjf.stl`);
          }}
        >
          הורד STL (במילימטרים)
        </SecondaryButton>
      </div>
    );
  }

  const statusTone = report && !report.printable ? "error" : report?.warnCount ? "warn" : report ? "ok" : undefined;
  return (
    <ModuleShell
      current="/mjf-prep"
      titleHe="HP Jet Fusion 5620"
      steps={steps}
      activeStep={step}
      onStep={(id) => setStep(id as StepId)}
      onDropFiles={busy ? undefined : (files) => void files[0].arrayBuffer().then((b) => receive(files[0].name, b))}
      headerExtra={
        <>
          {origin && (
            <button
              type="button"
              onClick={() => void saveToNest()}
              disabled={!mesh || busy}
              data-testid="prep-save-to-nest-header"
              title={`החלק נפתח מרשימת הקינון: ${origin.name}`}
              className="rounded-md bg-emerald-600 px-3 py-1.5 text-sm font-bold text-white hover:bg-emerald-700 disabled:bg-slate-300"
            >
              שמור וחזור לקינון
            </button>
          )}
          <label className="flex items-center gap-2 text-sm">
            <span className="text-slate-500">חומר</span>
            <select
              className="rounded-md border border-slate-300 px-2 py-1.5 text-sm"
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
              part={{ mesh, triangleColors }}
              frame="part"
              frameKey={frameKey}
              showAxes
              markers={step === "improve" ? markers : undefined}
              onPick={
                picking && step === "improve"
                  ? (point, normal) => {
                      setHoleSpecs((list) => [...list, { id: holeId++, kind: "manual", point, normal, diameterMm: drainDiameter }]);
                      setDrainDirty(true);
                    }
                  : undefined
              }
            />
            {overlay !== "none" && (
              <div className="pointer-events-none absolute bottom-3 start-3 rounded-md bg-white/90 px-3 py-2 text-xs shadow" data-testid="prep-legend">
                {overlay === "thin" && "אדום: דק מדי · כתום: דק · אפור: תקין"}
                {overlay === "thick" && "כתום עד אדום: אזור עבה מדי · אפור: תקין"}
                {overlay === "gap" && "כתום: פונה אל מרווח צר מדי · אפור: תקין"}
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
            <Kpi labelHe="חלק" value={name} />
            <Kpi labelHe="משקל" value={`${g1(weight)} ג׳`} testId="kpi-weight" />
            {report.trappedPowderGrams > 0 && <Kpi labelHe="אבקה כלואה" value={`+${g1(report.trappedPowderGrams)} ג׳`} tone="error" testId="kpi-trapped" />}
            <Kpi labelHe="נפח" value={`${(report.mass.volumeMm3 / 1000).toFixed(1)} סמ״ק`} testId="kpi-volume" />
            <Kpi
              labelHe="מצב"
              value={report.printable ? (report.warnCount ? HE.notes(report.warnCount) : "מוכן") : report.errorCount === 1 ? "בעיה חוסמת" : `${report.errorCount} חוסמות`}
              tone={statusTone}
              testId="kpi-status"
              titleHe="הצג את הממצאים"
              onClick={report.errorCount + report.warnCount > 0 ? () => setStep("check") : undefined}
            />
          </>
        ) : (
          <span className="text-slate-400">טענו חלק כדי לראות משקל, נפח ומצב</span>
        )
      }
    />
  );
}
