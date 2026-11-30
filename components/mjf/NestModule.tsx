"use client";

/**
 * Module 2 — build nesting (docs/MJF-PLAN.md §5 and §8א).
 *
 * One route, five steps: parts → settings → nesting → result → export. The
 * parts table is the centre of the module; every per-part decision is made
 * in its row. Nothing here needs to be touched to get a first build: the
 * defaults work, and the advanced settings stay folded away.
 *
 * What is stored on the device, and separately on purpose:
 *  - the part list (cleared for every new job),
 *  - the nesting settings (the shop's tuning, which clearing must not wipe),
 *  - material and prices, shared with the part-preparation module.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { downloadBlob } from "@/lib/export/download";
import { StlImportError } from "@/lib/import/stl";
import { runMjfJob, MjfJobCancelled, type MjfJobHandle } from "@/lib/mjf/client";
import { buildCost, buildQuantities } from "@/lib/mjf/cost";
import { HE, pluralHe } from "@/lib/mjf/hebrew";
import {
  DEFAULT_DESIGN_RULES,
  DEFAULT_NEST_SETTINGS,
  EMPTY_COST_RATES,
  MJF_MATERIALS,
  getMjfMachine,
  getMjfMaterial,
  type MjfCostRates,
  type MjfNestSettings,
} from "@/lib/mjf/profiles";
import { renderThumbnail } from "@/lib/mjf/thumbnail";
import { useWakeLock } from "@/lib/ui/useWakeLock";
import { buildNestDebugPackage, nestDebugSnapshot } from "@/lib/nesting/debug";
import { buildNestPackage } from "@/lib/nesting/exportBuild";
import { minimalInterlockRemoval } from "@/lib/nesting/interlock";
import { buildId, buildReportHtml, partColor } from "@/lib/nesting/report";
import type { NestPart, NestResult } from "@/lib/nesting/types";
import { loadStlFile, normalizePartName, parseQuantityCsv } from "@/lib/parts/intake";
import {
  MJF_PREFS_KEY,
  NEST_CONFIG_KEY,
  NEST_POOL_KEY,
  NEST_RESULT_KEY,
  PREP_HANDOFF_KEY,
  PREP_RETURN_KEY,
  storeDelete,
  storeGet,
  storeSet,
} from "@/lib/parts/poolStore";
import { MjfViewer, type ViewerInstances } from "./MjfViewer";
import { NestPartsTable, PartThumb } from "./NestPartsTable";
import { derive, dims, newId, proxyOf, type PoolPart } from "./nestPool";
import {
  DropZone,
  JobProgress,
  Kpi,
  MobileActionBar,
  ModuleShell,
  Notice,
  NumberInput,
  PrimaryButton,
  SecondaryButton,
  type StepDef,
} from "./ModuleShell";

type StepId = "parts" | "settings" | "run" | "result" | "export";
type Message = { tone: "error" | "warn" | "info"; text: string };
/** Which build software the export is for. */
type ExportTarget = "buildManager" | "magics" | "all" | "custom";
/** How much of the list one run plans. */
type PlanScope = "all" | "next";
type Carriers = { instanced3mf: boolean; flat3mf: boolean; stlZip: boolean };

const machine = getMjfMachine("hpJetFusion5620");
const chamberLitres = (machine.buildVolumeMm.x * machine.buildVolumeMm.y * machine.buildVolumeMm.z) / 1e6;

const TARGETS: { id: ExportTarget; labelHe: string; hintHe: string; carriers: Carriers }[] = [
  { id: "buildManager", labelHe: "HP SmartStream 3D Build Manager", hintHe: "קובץ 3MF אחד עם כל החלקים במקומם", carriers: { instanced3mf: true, flat3mf: false, stlZip: false } },
  { id: "magics", labelHe: "Materialise Magics", hintHe: "3MF עם מיקומים, ו-3MF נוסף עם כל חלק כתוב במקומו", carriers: { instanced3mf: true, flat3mf: true, stlZip: false } },
  { id: "all", labelHe: "לא בטוח, או בדיקה ראשונה", hintHe: "כל הפורמטים, כולל STL נפרד לכל עותק", carriers: { instanced3mf: true, flat3mf: true, stlZip: true } },
];

/** Column-major 4×4 from a row-major 3×3 rotation and a translation. */
function placementMatrix(r: number[], t: [number, number, number], out: Float32Array, offset: number): void {
  out.set([r[0], r[3], r[6], 0, r[1], r[4], r[7], 0, r[2], r[5], r[8], 0, t[0], t[1], t[2], 1], offset);
}

/** Default job name: date and material, e.g. "261130-PA12". */
function defaultJobName(materialId: string): string {
  const d = new Date();
  const two = (n: number): string => String(n).padStart(2, "0");
  return `${two(d.getFullYear() % 100)}${two(d.getMonth() + 1)}${two(d.getDate())}-${materialId.toUpperCase()}`;
}

function AreaChart({ area, stepMm, chamberArea, cursorMm }: { area: Float32Array; stepMm: number; chamberArea: number; cursorMm: number | null }) {
  let max = 0;
  for (const v of area) if (v > max) max = v;
  if (max <= 0) return null;
  const w = 340, h = 70;
  const top = area.length * stepMm;
  const pts = Array.from(area, (v, i) => `${((i / Math.max(1, area.length - 1)) * w).toFixed(1)},${(h - (v / max) * h).toFixed(1)}`);
  const cursor = cursorMm !== null ? Math.min(w, (cursorMm / top) * w) : null;
  return (
    <figure className="m-0">
      <svg viewBox={`0 0 ${w} ${h}`} width="100%" role="img" aria-label="שטח חתך מותך לפי גובה">
        <polygon points={`0,${h} ${pts.join(" ")} ${w},${h}`} fill="#bfdbfe" stroke="#2563eb" strokeWidth="1" />
        {cursor !== null && <line x1={cursor} x2={cursor} y1={0} y2={h} stroke="#dc2626" strokeWidth="1.5" />}
      </svg>
      <figcaption className="flex justify-between gap-2 text-xs text-slate-500" dir="ltr">
        <span>0</span>
        <span dir="rtl">שטח מותך לפי גובה · שיא {((max / chamberArea) * 100).toFixed(0)}% משטח התא</span>
        <span>{top.toFixed(0)} mm</span>
      </figcaption>
    </figure>
  );
}

/** What is remembered about the last run. */
interface RunMeta {
  settings: MjfNestSettings;
  maxBuilds?: number;
  materialId: string;
}
interface SavedRun {
  result: NestResult;
  /** True when this is a snapshot of a run that never finished. */
  interrupted: boolean;
  run: RunMeta | null;
  jobName?: string;
  exported?: number[];
}

export function NestModule() {
  /** Settings of the run the current result came from, for the debug file. */
  const runMeta = useRef<RunMeta | null>(null);
  const [step, setStepRaw] = useState<StepId>("parts");
  const [pool, setPool] = useState<PoolPart[]>([]);
  const [settings, setSettings] = useState<MjfNestSettings>(DEFAULT_NEST_SETTINGS);
  const [rates, setRates] = useState<MjfCostRates>(EMPTY_COST_RATES);
  const [materialId, setMaterialId] = useState("pa12");
  const [messages, setMessages] = useState<Message[]>([]);
  const [loading, setLoading] = useState<{ done: number; total: number } | null>(null);
  const [job, setJob] = useState<{ fraction: number; labelHe: string; startedAt: number } | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [result, setResult] = useState<NestResult | null>(null);
  const [activeBuild, setActiveBuild] = useState(0);
  const [clip, setClip] = useState<number | null>(null);
  const [isolate, setIsolate] = useState<string | null>(null);
  const [restored, setRestored] = useState(false);
  const [previewId, setPreviewId] = useState<string | null>(null);
  /** The part whose picture was pressed: shown large in a sheet on a phone. */
  const [inspectId, setInspectId] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [exported, setExported] = useState<number[]>([]);
  const [target, setTarget] = useState<ExportTarget>("all");
  const [carriers, setCarriers] = useState<Carriers>(TARGETS[2].carriers);
  const [scope, setScope] = useState<PlanScope>("all");
  const [jobName, setJobName] = useState("");
  const [orderForNext, setOrderForNext] = useState("");
  const [confirmClear, setConfirmClear] = useState(false);
  const [undoPool, setUndoPool] = useState<PoolPart[] | null>(null);
  const [exportAnyway, setExportAnyway] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const handle = useRef<MjfJobHandle<NestResult> | null>(null);
  const material = getMjfMaterial(materialId);

  const setStep = (next: StepId): void => {
    setStepRaw(next);
    // One-shot notes belong to the step that produced them.
    setMessages((list) => list.filter((m) => m.tone === "error"));
    setConfirmClear(false);
  };

  // --- Persistence ---------------------------------------------------------
  useEffect(() => {
    let alive = true;
    void Promise.all([
      storeGet<{ pool: PoolPart[]; settings?: MjfNestSettings; settingsVersion?: number; rates?: MjfCostRates; materialId?: string }>(NEST_POOL_KEY),
      storeGet<{ settings: MjfNestSettings; target?: ExportTarget; scope?: PlanScope }>(NEST_CONFIG_KEY),
      storeGet<{ materialId?: string; rates?: MjfCostRates }>(MJF_PREFS_KEY),
      storeGet<SavedRun>(NEST_RESULT_KEY),
    ]).then(([savedPool, config, prefs, savedRun]) => {
      if (!alive) return;
      if (savedPool?.pool?.length) {
        setPool(savedPool.pool);
        setMessages([{ tone: "info", text: `שוחזרו ${HE.parts(savedPool.pool.length)} מהפעם הקודמת. הרשימה נשמרת במכשיר הזה בלבד.` }]);
      }
      // The last result comes back with the list it was made from. A result
      // that mentions a part the list no longer has is stale and is dropped.
      if (savedRun?.result && savedPool?.pool?.length) {
        const known = new Set([...savedPool.pool.map((p) => p.id), ...(savedRun.result.nestedParts ?? []).map((p) => p.id)]);
        const consistent = savedRun.result.builds.every((b) => b.placements.every((pl) => known.has(pl.partId)));
        if (consistent && savedRun.result.builds.length > 0) {
          setResult(savedRun.result);
          runMeta.current = savedRun.run;
          setJobName(savedRun.jobName ?? "");
          setExported(savedRun.exported ?? []);
          setStepRaw("result");
          setMessages([
            savedRun.interrupted
              ? { tone: "warn", text: "הקינון הקודם נקטע לפני שהסתיים (המסך כבה או שהדף נסגר). מוצגת התוצאה החלקית שנשמרה; הריצו שוב כדי לקבל תוצאה מלאה." }
              : { tone: "info", text: "שוחזרה תוצאת הקינון האחרונה. היא נשמרת במכשיר הזה עד שמשנים את הרשימה או מקננים מחדש." },
          ]);
        }
      }
      // Settings used to live inside the list record; read them from there
      // once, for lists saved before they moved.
      const legacy = savedPool?.settings;
      if (config?.settings) setSettings({ ...DEFAULT_NEST_SETTINGS, ...config.settings });
      else if (legacy) {
        const kept = { ...DEFAULT_NEST_SETTINGS, ...legacy };
        // The old 15% default cap is what split a full-looking pool in two.
        if (!savedPool?.settingsVersion) kept.maxDensityPct = DEFAULT_NEST_SETTINGS.maxDensityPct;
        setSettings(kept);
      }
      if (config?.target && config.target !== "custom") {
        setTarget(config.target);
        setCarriers(TARGETS.find((t) => t.id === config.target)?.carriers ?? TARGETS[2].carriers);
      }
      if (config?.scope) setScope(config.scope);
      const savedRates = prefs?.rates ?? savedPool?.rates;
      if (savedRates) setRates({ ...EMPTY_COST_RATES, ...savedRates });
      const savedMaterial = prefs?.materialId ?? savedPool?.materialId;
      if (savedMaterial) setMaterialId(savedMaterial);
      setRestored(true);
    });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (!restored) return;
    const timer = setTimeout(() => {
      if (pool.length === 0) void storeDelete(NEST_POOL_KEY);
      else void storeSet(NEST_POOL_KEY, { pool }).then((ok) => setSaveFailed(!ok));
    }, 600);
    return () => clearTimeout(timer);
  }, [pool, restored]);

  // The result is saved as it stands — every finished build while a run is
  // still going, and the final plan after it — and once more the moment the
  // page is hidden, which on a phone is the last chance before it is frozen.
  const running = job !== null;
  const lastResultSave = useRef(0);
  const pendingSave = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (!restored) return;
    if (!result) {
      pendingSave.current = null;
      if (!running) void storeDelete(NEST_RESULT_KEY);
      return;
    }
    const save = (): void => {
      pendingSave.current = null;
      lastResultSave.current = Date.now();
      void storeSet(NEST_RESULT_KEY, { result, interrupted: running, run: runMeta.current, jobName, exported } satisfies SavedRun);
    };
    pendingSave.current = save;
    // Mid-run snapshots arrive often and are large; one every few seconds.
    const wait = running ? Math.max(0, 5000 - (Date.now() - lastResultSave.current)) : 500;
    const timer = setTimeout(save, wait);
    return () => clearTimeout(timer);
  }, [result, running, jobName, exported, restored]);
  useEffect(() => {
    const flush = (): void => {
      if (document.visibilityState === "hidden") pendingSave.current?.();
    };
    document.addEventListener("visibilitychange", flush);
    window.addEventListener("pagehide", flush);
    return () => {
      document.removeEventListener("visibilitychange", flush);
      window.removeEventListener("pagehide", flush);
    };
  }, []);
  // A phone that locks its screen freezes the calculation.
  useWakeLock(running);

  useEffect(() => {
    if (!restored) return;
    const timer = setTimeout(() => {
      void storeSet(NEST_CONFIG_KEY, { settings, target, scope });
      void storeSet(MJF_PREFS_KEY, { materialId, rates });
    }, 600);
    return () => clearTimeout(timer);
  }, [settings, target, scope, materialId, rates, restored]);

  // --- Background checks ---------------------------------------------------
  const checkQueue = useRef<Promise<void>>(Promise.resolve());
  const queueCheck = useCallback(
    (part: PoolPart) => {
      const mesh = derive(part).mesh;
      checkQueue.current = checkQueue.current.then(async () => {
        try {
          const report = await runMjfJob("check", {
            mesh,
            machineId: machine.id,
            materialId,
            rules: DEFAULT_DESIGN_RULES,
          }).promise;
          const check = {
            errors: report.errorCount,
            warns: report.warnCount,
            maxSectionMm: report.maxSectionMm,
            findings: report.findings.map((f) => ({ severity: f.severity, titleHe: f.titleHe })),
          };
          setPool((list) => list.map((p) => (p.id === part.id ? { ...p, check } : p)));
        } catch {
          setPool((list) => list.map((p) => (p.id === part.id ? { ...p, check: "failed" } : p)));
        }
      });
    },
    [materialId]
  );

  // A row saved mid-check comes back "pending" with nobody working on it;
  // a change of material likewise leaves every row waiting for a new check.
  const needsRequeue = useRef(true);
  useEffect(() => {
    if (!restored || !needsRequeue.current) return;
    needsRequeue.current = false;
    for (const p of pool) if (p.check === "pending" || p.check === "failed") queueCheck(p);
  }, [restored, pool, queueCheck]);

  // A part edited in part preparation comes back into the row it left.
  const returnHandled = useRef(false);
  useEffect(() => {
    if (!restored || returnHandled.current) return;
    returnHandled.current = true;
    // Runs once; no cancellation, because the list it updates re-renders
    // this effect's dependencies while the read is still in flight.
    void storeGet<{ partId: string; name: string; mesh: PoolPart["rawMesh"] }>(PREP_RETURN_KEY).then((back) => {
      if (!back) return;
      void storeDelete(PREP_RETURN_KEY);
      const row = pool.find((p) => p.id === back.partId);
      if (!row) {
        setMessages([{ tone: "warn", text: `״${back.name}״ לא נמצא ברשימה (ייתכן שהרשימה נוקתה), ולכן לא עודכן.` }]);
        return;
      }
      // The returned mesh is already in millimetres.
      const updated: PoolPart = { ...row, rawMesh: back.mesh, unit: "mm", unitGuessed: false, check: "pending" };
      setPool((list) => list.map((p) => (p.id === back.partId ? updated : p)));
      queueCheck(updated);
      setPreviewId(back.partId);
      setResult(null);
      setMessages([{ tone: "info", text: `״${back.name}״ עודכן ברשימה עם השינויים מהכנת החלק. הכמות וההגדרות של השורה נשמרו.` }]);
    });
  }, [restored, pool, queueCheck]);

  // --- Intake --------------------------------------------------------------
  const addFiles = useCallback(
    async (files: File[]) => {
      const stl = files.filter((f) => /\.stl$/i.test(f.name));
      const csv = files.filter((f) => /\.csv$/i.test(f.name));
      const notes: Message[] = [];
      const skipped = files.length - stl.length - csv.length;
      if (skipped > 0) notes.push({ tone: "warn", text: `${pluralHe(skipped, "קובץ אחד דולג", "קבצים דולגו")}: נתמכים כאן קובצי STL ורשימת כמויות ב-CSV.` });
      const added: PoolPart[] = [];
      const duplicates: string[] = [];
      setLoading({ done: 0, total: stl.length });
      for (let i = 0; i < stl.length; i++) {
        try {
          const loaded = await loadStlFile(stl[i]);
          // The same file dropped twice is a slip, not a second part.
          const same = (p: PoolPart): boolean =>
            normalizePartName(p.name) === normalizePartName(loaded.name) && p.rawMesh.indices.length === loaded.rawMesh.indices.length;
          if (pool.some(same) || added.some(same)) duplicates.push(loaded.name);
          else {
            added.push({
              id: newId(),
              name: loaded.name,
              rawMesh: loaded.rawMesh,
              unit: loaded.guess.suggested,
              unitGuessed: !loaded.guess.confident,
              quantity: 1,
              mandatory: false,
              priority: 3,
              orientation: "free",
              sameOrientation: false,
              orderRef: orderForNext.trim(),
              check: "pending",
            });
          }
        } catch (err) {
          notes.push({
            tone: "error",
            text: `${stl[i].name}: ${err instanceof StlImportError ? err.message : "הקובץ לא נקרא. ודאו שזה קובץ STL תקין."}`,
          });
        }
        setLoading({ done: i + 1, total: stl.length });
        // Let the progress line paint between files.
        await new Promise((r) => setTimeout(r, 0));
      }
      setLoading(null);
      if (duplicates.length > 0) {
        notes.push({ tone: "warn", text: `כבר ברשימה, ולכן לא נוספו שוב: ${duplicates.join(", ")}. לעותקים נוספים הגדילו את הכמות בשורה.` });
      }
      const guessedCount = added.filter((p) => p.unitGuessed).length;
      if (guessedCount > 0) {
        notes.push({
          tone: "warn",
          text: `${HE.parts(guessedCount)} נראו קטנים מאוד. הנחנו שהם שורטטו באינצ׳ים או במטרים והגדלנו אותם בהתאם. אשרו או תקנו את היחידות בשורות הכתומות.`,
        });
      }
      let current = [...pool, ...added];
      for (const file of csv) {
        const rows = parseQuantityCsv(await file.text());
        const missing: string[] = [];
        const listed = new Set<string>();
        for (const row of rows) {
          const key = normalizePartName(row.name);
          if (current.some((p) => normalizePartName(p.name) === key)) listed.add(key);
          else missing.push(row.name);
        }
        current = current.map((p) => {
          const row = rows.find((r) => normalizePartName(r.name) === normalizePartName(p.name));
          if (!row) return p;
          return {
            ...p,
            quantity: row.quantity,
            priority: row.priority ?? p.priority,
            mandatory: row.mandatory ?? p.mandatory,
            orderRef: row.orderRef ?? p.orderRef,
          };
        });
        const absent = current.filter((p) => !listed.has(normalizePartName(p.name))).length;
        notes.push({ tone: "info", text: `${file.name}: עודכנו ${listed.size} מתוך ${rows.length} שורות.` });
        if (missing.length > 0) notes.push({ tone: "warn", text: `ברשימת הכמויות יש חלקים שאין להם קובץ STL: ${missing.join(", ")}.` });
        if (absent > 0) notes.push({ tone: "warn", text: `${HE.parts(absent)} ברשימה אינם מופיעים בקובץ הכמויות, והכמות שלהם לא שונתה.` });
      }
      setPool(current);
      for (const p of added) queueCheck(p);
      setMessages(notes);
      setResult(null);
      setStepRaw("parts");
    },
    [pool, queueCheck, orderForNext]
  );

  /** Edit a row. Fields that only label the part keep the nesting result. */
  const update = (id: string, patch: Partial<PoolPart>): void => {
    setPool((list) => list.map((p) => (p.id === id ? { ...p, ...patch } : p)));
    const cosmetic = Object.keys(patch).every((k) => k === "orderRef" || k === "check" || k === "unitGuessed");
    if (!cosmetic) setResult(null);
  };

  // --- Derived state -------------------------------------------------------
  const included = pool.filter((p) => p.quantity > 0);
  const totals = useMemo(() => {
    let copies = 0, volume = 0;
    for (const p of pool) {
      copies += p.quantity;
      volume += derive(p).volumeMm3 * p.quantity;
    }
    return { copies, volume };
  }, [pool]);
  const pending = included.filter((p) => p.check === "pending").length;
  const unchecked = included.filter((p) => typeof p.check !== "object").length;
  const blocking = included.filter((p) => typeof p.check === "object" && p.check.errors > 0);
  const unconfirmed = included.filter((p) => p.unitGuessed);
  const tiny = included.filter((p) => {
    const s = derive(p).sizeMm;
    return Math.max(s.x, s.y, s.z) < settings.cageMaxPartMm;
  });

  // --- Run -----------------------------------------------------------------
  const runStartedAt = job?.startedAt ?? null;
  useEffect(() => {
    if (runStartedAt === null) return;
    const tick = setInterval(() => setElapsed(Math.floor((Date.now() - runStartedAt) / 1000)), 500);
    // Closing the tab mid-run throws the run away without a word.
    const guard = (e: BeforeUnloadEvent): void => e.preventDefault();
    window.addEventListener("beforeunload", guard);
    return () => {
      clearInterval(tick);
      window.removeEventListener("beforeunload", guard);
    };
  }, [runStartedAt]);

  const [debugNote, setDebugNote] = useState<string | null>(null);
  /** The pool as the engine is given it. */
  const runParts = useCallback(
    (): NestPart[] =>
      pool
        .filter((p) => p.quantity > 0)
        .map((p) => {
          const d = derive(p);
          return {
            id: p.id,
            name: p.name,
            mesh: d.mesh,
            quantity: p.quantity,
            mandatory: p.mandatory,
            priority: p.priority,
            orientation: p.orientation,
            sameOrientation: p.sameOrientation,
            maxThicknessMm: typeof p.check === "object" ? p.check.maxSectionMm : undefined,
            volumeMm3: d.volumeMm3,
            orderRef: p.orderRef || undefined,
          };
        }),
    [pool]
  );
  const start = useCallback(() => {
    if (handle.current) return;
    const parts = runParts();
    if (parts.length === 0) return;
    runMeta.current = { settings, maxBuilds: scope === "next" ? 1 : undefined, materialId };
    setStepRaw("run");
    setResult(null);
    setActiveBuild(0);
    setClip(null);
    setIsolate(null);
    setExported([]);
    setExportAnyway(false);
    setElapsed(0);
    const startedAt = Date.now();
    setJob({ fraction: 0, labelHe: "מכין את החלקים", startedAt });
    const h = runMjfJob(
      "nest",
      { parts, machine, settings, maxBuilds: scope === "next" ? 1 : undefined },
      {
        onProgress: (fraction, labelHe) => setJob({ fraction, labelHe, startedAt }),
        onPartial: (value) => setResult(value as NestResult),
      }
    );
    handle.current = h;
    h.promise
      .then((r) => {
        setResult(r);
        setMessages(r.notesHe.map((text) => ({ tone: "info" as const, text })));
        setStepRaw("result");
      })
      .catch((err) => {
        if (!(err instanceof MjfJobCancelled)) {
          setMessages([{ tone: "error", text: `הקינון נכשל: ${err instanceof Error ? err.message : "שגיאה לא צפויה"}` }]);
        }
        setStepRaw("settings");
      })
      .finally(() => {
        handle.current = null;
        setJob(null);
      });
  }, [runParts, settings, scope, materialId]);

  // --- Result --------------------------------------------------------------
  const build = result?.builds[Math.min(activeBuild, (result?.builds.length ?? 1) - 1)] ?? null;
  const colorIndex = useMemo(() => new Map(pool.map((p, i) => [p.id, i])), [pool]);
  // Cages have no row of their own and are drawn in a neutral grey.
  const colorOf = useCallback(
    (partId: string): string => (colorIndex.has(partId) ? partColor(colorIndex.get(partId) as number) : "#64748b"),
    [colorIndex]
  );
  const nameOf = (partId: string): string =>
    pool.find((p) => p.id === partId)?.name ?? result?.nestedParts?.find((p) => p.id === partId)?.name ?? partId;

  /** What is in the active build, one line per unique part. */
  const contents = useMemo(() => {
    if (!build) return [];
    const counts = new Map<string, number>();
    for (const pl of build.placements) counts.set(pl.partId, (counts.get(pl.partId) ?? 0) + 1);
    return [...counts.entries()].map(([partId, count]) => ({ partId, count }));
  }, [build]);

  const instances = useMemo<ViewerInstances[]>(() => {
    if (!build) return [];
    const groups = new Map<string, number[]>();
    build.placements.forEach((pl, i) => {
      const g = groups.get(pl.partId) ?? [];
      g.push(i);
      groups.set(pl.partId, g);
    });
    const out: ViewerInstances[] = [];
    for (const [partId, list] of groups) {
      if (isolate && isolate !== partId) continue;
      const part = pool.find((p) => p.id === partId);
      const composite = part ? null : result?.nestedParts?.find((p) => p.id === partId);
      if (!part && !composite) continue;
      const matrices = new Float32Array(list.length * 16);
      list.forEach((pi, n) => placementMatrix(build.placements[pi].rotation, build.placements[pi].translationMm, matrices, n * 16));
      out.push({
        key: partId,
        mesh: part ? derive(part).display : proxyOf((composite as NestPart).mesh),
        color: colorOf(partId),
        matrices,
      });
    }
    return out;
  }, [build, pool, result, isolate, colorOf]);

  const quantities = build ? buildQuantities(build.fusedVolumeMm3, build.heightMm, machine, material) : null;

  /** Totals over every planned build. */
  const plan = useMemo(() => {
    if (!result || result.builds.length === 0) return null;
    const mat = getMjfMaterial(materialId);
    let print = 0, cool = 0, fresh = 0, fused = 0;
    let cost: number | null = 0;
    for (const b of result.builds) {
      const q = buildQuantities(b.fusedVolumeMm3, b.heightMm, machine, mat);
      const c = buildCost(q, rates);
      print += q.printHours;
      cool += q.coolingHours;
      fresh += q.freshPowderGrams;
      fused += q.fusedGrams;
      cost = cost === null || c.cost === null ? null : cost + c.cost;
    }
    return { print, cool, fresh, fused, cost };
  }, [result, materialId, rates]);

  /** Mandatory or urgent parts that did not all make the first build. */
  const lateUrgent = useMemo(() => {
    if (!result) return [];
    const out: string[] = [];
    for (const p of pool) {
      if (p.quantity === 0 || !(p.mandatory || p.priority >= 5)) continue;
      // Caged parts travel inside a composite; count them through it.
      const inBuild = (index: number): number => {
        const b = result.builds[index];
        if (!b) return 0;
        let n = b.placements.filter((pl) => pl.partId === p.id).length;
        for (const cage of result.cages ?? []) {
          if (b.placements.some((pl) => pl.partId === cage.cageId)) n += cage.contents.find((c) => c.partId === p.id)?.count ?? 0;
        }
        return n;
      };
      const first = inBuild(0);
      if (first < p.quantity) {
        const later = result.builds.slice(1).reduce((s, _b, i) => s + inBuild(i + 1), 0);
        const never = p.quantity - first - later;
        const where = [later > 0 ? `${HE.copies(later)} בעוגות מאוחרות` : "", never > 0 ? `${HE.copies(never)} לא שובצו` : ""].filter(Boolean).join(", ");
        out.push(`${p.name}: ${where}`);
      }
    }
    return out;
  }, [result, pool]);

  // --- Export --------------------------------------------------------------
  const nestParts = (): NestPart[] =>
    result?.nestedParts ??
    pool.map((p) => {
      const d = derive(p);
      return {
        id: p.id, name: p.name, mesh: d.mesh, quantity: p.quantity, mandatory: p.mandatory, priority: p.priority,
        orientation: p.orientation, volumeMm3: d.volumeMm3, orderRef: p.orderRef || undefined,
      };
    });

  // --- Locked parts --------------------------------------------------------
  const [editing, setEditing] = useState(false);
  const interlockRemoval = useMemo(
    () => (build && build.interlocked.length > 0 ? minimalInterlockRemoval(build, result?.nestedParts ?? runParts()) : []),
    [build, result, runParts]
  );
  const fixInterlocks = async (mode: "rearrange" | "remove"): Promise<void> => {
    if (!result || !build || editing) return;
    setEditing(true);
    try {
      const before = build.interlocked.length;
      const r = await runMjfJob("nestEdit", {
        parts: result.nestedParts ?? runParts(),
        machine,
        settings: runMeta.current?.settings ?? settings,
        build,
        edit: mode === "remove" ? { mode, remove: interlockRemoval } : { mode },
      }).promise;
      const unplaced = result.unplaced.map((u) => ({ ...u }));
      for (const gone of r.removed) {
        const entry = unplaced.find((u) => u.partId === gone.partId);
        if (entry) entry.count++;
        else unplaced.push({ partId: gone.partId, count: 1, reason: "nextBuild", reasonHe: "הוצא מהעוגה כדי שלא יישאר לכוד; ממתין לעוגה הבאה" });
      }
      setResult({
        ...result,
        builds: result.builds.map((b) => (b.index === build.index ? r.build : b)),
        placed: result.placed - r.removed.length,
        unplaced,
      });
      setExported((list) => list.filter((i) => i !== build.index));
      const left = r.build.interlocked.length;
      const moved = before - left - r.removed.length;
      setMessages([
        left === 0
          ? {
              tone: "info",
              text:
                mode === "remove"
                  ? `${HE.parts(r.removed.length)} הוצאו מהעוגה וחזרו לתור. לא נשארו חלקים לכודים.`
                  : `לא נשארו חלקים לכודים: ${moved > 0 ? `${HE.parts(moved)} קיבלו מקום חדש` : "אף חלק לא קיבל מקום חדש"}${r.removed.length > 0 ? `, ו-${HE.parts(r.removed.length)} שלא נמצא להם מקום חזרו לתור` : ""}.`,
            }
          : { tone: "warn", text: `נשארו ${HE.parts(left)} לכודים גם אחרי הניסיון. אפשר להוציא אותם מהעוגה, או לקנן מחדש בלי מיקום בתוך חללים.` },
      ]);
    } catch (err) {
      setMessages([{ tone: "error", text: `העדכון נכשל: ${err instanceof Error ? err.message : "שגיאה לא צפויה"}` }]);
    } finally {
      setEditing(false);
    }
  };

  // --- Debug file ---------------------------------------------------------
  const debugInput = () => {
    const nav = navigator as Navigator & { deviceMemory?: number };
    const meta = runMeta.current;
    return {
      parts: runParts(),
      machine,
      settings: meta?.settings ?? settings,
      maxBuilds: meta?.maxBuilds,
      materialId: meta?.materialId ?? materialId,
      units: Object.fromEntries(pool.map((p) => [p.id, p.unit])),
      app: { commit: process.env.NEXT_PUBLIC_COMMIT || null, page: window.location.pathname },
      device: { userAgent: nav.userAgent, cores: nav.hardwareConcurrency, memoryGb: nav.deviceMemory },
    };
  };
  const copyDebug = async (): Promise<void> => {
    const text = JSON.stringify(nestDebugSnapshot(debugInput(), result));
    try {
      await navigator.clipboard.writeText(text);
      setDebugNote("הנתונים הועתקו. הדביקו אותם בהודעה למפתח.");
    } catch {
      downloadBlob(new Blob([text], { type: "application/json" }), "nest-debug.json");
      setDebugNote("ההעתקה נחסמה בדפדפן, אז הנתונים ירדו כקובץ nest-debug.json.");
    }
  };
  const downloadDebug = async (): Promise<void> => {
    const input = debugInput();
    downloadBlob(await buildNestDebugPackage(nestDebugSnapshot(input, result), input.parts), "nest-debug.zip");
    setDebugNote("הקובץ nest-debug.zip ירד. הוא כולל את קובצי החלקים עצמם.");
  };
  const debugPanel = result ? (
    <details className="text-xs text-slate-500" data-testid="nest-debug">
      <summary className="cursor-pointer max-lg:py-3 max-lg:text-sm">התוצאה נראית שגויה? קובץ דיבאג</summary>
      <p className="mt-1">
        מתעד בדיוק מה נכנס לקינון ומה יצא, כדי שאפשר יהיה לשחזר את הריצה. שום דבר לא נשלח אוטומטית.
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        <SecondaryButton onClick={() => void copyDebug()} testId="nest-debug-copy">העתק נתונים (בלי גאומטריה)</SecondaryButton>
        <SecondaryButton onClick={() => void downloadDebug()} testId="nest-debug-download">הורד קובץ מלא (כולל החלקים)</SecondaryButton>
      </div>
      {debugNote && <p className="mt-1 text-emerald-700" role="status">{debugNote}</p>}
    </details>
  ) : null;

  const effectiveJob = jobName.trim() || defaultJobName(materialId);
  const reportFor = (index: number): string => {
    if (!result) return "";
    return buildReportHtml(result.builds[index], {
      title: "דף עוגה",
      jobName: effectiveJob,
      parts: nestParts(),
      machine,
      material,
      settings,
      rates,
      result,
      dateHe: new Date().toLocaleString("he-IL", { dateStyle: "short", timeStyle: "short" }),
      colorOf,
      thumbnailOf: (partId) => {
        const part = pool.find((p) => p.id === partId);
        return part ? renderThumbnail(derive(part).display, 48, colorOf(partId)) : null;
      },
      orderedOf: (partId) => pool.find((p) => p.id === partId)?.quantity ?? 1,
    });
  };

  const exportBuilds = async (indices: number[]): Promise<void> => {
    if (!result) return;
    setExporting(true);
    try {
      const parts = nestParts();
      for (const index of indices) {
        const id = buildId(effectiveJob, index);
        const blob = await buildNestPackage(result.builds[index], parts, {
          title: id,
          filePrefix: id,
          ...carriers,
          reportHtml: reportFor(index),
        });
        downloadBlob(blob, `mjf-${id}.zip`);
        await new Promise((r) => setTimeout(r, 150));
      }
      setExported((list) => [...new Set([...list, ...indices])]);
    } catch (err) {
      setMessages([{ tone: "error", text: `הייצוא נכשל: ${err instanceof Error ? err.message : "שגיאה לא צפויה"}. נסו לייצא עוגה אחת בכל פעם, או בלי קובצי ה-STL.` }]);
    } finally {
      setExporting(false);
    }
  };

  /** After sending builds to print: keep in the list only what is still owed. */
  const removeExported = (): void => {
    if (!result) return;
    const sent = new Map<string, number>();
    for (const index of exported) {
      for (const pl of result.builds[index].placements) {
        const cage = result.cages?.find((c) => c.cageId === pl.partId);
        if (cage) for (const c of cage.contents) sent.set(c.partId, (sent.get(c.partId) ?? 0) + c.count);
        else sent.set(pl.partId, (sent.get(pl.partId) ?? 0) + 1);
      }
    }
    setUndoPool(pool);
    setPool((list) => list.map((p) => ({ ...p, quantity: Math.max(0, p.quantity - (sent.get(p.id) ?? 0)) })).filter((p) => p.quantity > 0));
    setResult(null);
    setExported([]);
    setStepRaw("parts");
    setMessages([{ tone: "info", text: "החלקים שנשלחו להדפסה הורדו מהרשימה. מה שנשאר ממתין לעוגה הבאה." }]);
  };

  const openInPrep = async (p: PoolPart): Promise<void> => {
    // Save the list NOW (the periodic save may not have run yet), so the
    // part that comes back finds the row it belongs to.
    await storeSet(NEST_POOL_KEY, { pool });
    const ok = await storeSet(PREP_HANDOFF_KEY, { name: p.name, rawMesh: p.rawMesh, unit: p.unit, partId: p.id, materialId });
    if (ok) window.location.href = "/mjf-prep?handoff=1";
    else setMessages([{ tone: "error", text: "לא ניתן להעביר את החלק למודול הכנת החלק (האחסון המקומי חסום). טענו את הקובץ שם ישירות." }]);
  };

  const changeMaterial = (id: string): void => {
    setMaterialId(id);
    // A build is one material: the old result and the old checks no longer apply.
    setResult(null);
    needsRequeue.current = true;
    setPool((list) => list.map((p) => ({ ...p, check: "pending" as const })));
  };

  // --- Steps ---------------------------------------------------------------
  const hasParts = included.length > 0;
  const hasBuilds = !!result && !running && result.builds.length > 0;
  const steps: StepDef[] = [
    { id: "parts", labelHe: "חלקים", enabled: !running, done: hasParts },
    { id: "settings", labelHe: "הגדרות", enabled: hasParts && !running, done: !!result },
    { id: "run", labelHe: "קינון", enabled: running, done: !!result && !running },
    { id: "result", labelHe: "תוצאה", enabled: !!result && !running, done: !!result && !running },
    { id: "export", labelHe: "ייצוא", enabled: hasBuilds, done: exported.length > 0 },
  ];

  const set = <K extends keyof MjfNestSettings>(key: K, value: MjfNestSettings[K]): void => {
    setSettings((s) => ({ ...s, [key]: value }));
    setResult(null);
  };
  const rate = (key: "powderPricePerKg" | "agentsCostPerBuild" | "machineHourRate" | "laborCostPerBuild", labelHe: string, unitHe: string) => (
    <NumberInput
      labelHe={labelHe}
      unitHe={unitHe}
      value={rates[key] ?? Number.NaN}
      min={0}
      onChange={(v) => setRates((r) => ({ ...r, [key]: v }))}
      hintHe={rates[key] === null ? "לא הוזן" : undefined}
    />
  );
  const notes = messages.map((m, i) => (
    <Notice key={i} tone={m.tone} testId={`nest-message-${m.tone}`}>
      {m.text}
    </Notice>
  ));
  const money = (v: number): string => `${Math.round(v).toLocaleString("en-US")} ${rates.currencyHe}`;

  // The part under the pointer in the table, shown large: a 56 px thumbnail
  // identifies a part, it does not let you inspect one.
  const previewPart = pool.find((p) => p.id === previewId) ?? pool[0] ?? null;
  const previewCard = previewPart
    ? (() => {
        const d = derive(previewPart);
        return (
          <section className="rounded-lg border border-slate-200 p-3 max-lg:hidden" data-testid="nest-preview" aria-label="תצוגה מקדימה של החלק">
            <div className="flex justify-center rounded-md bg-slate-50">
              <PartThumb part={previewPart} colorIndex={pool.indexOf(previewPart)} size={200} />
            </div>
            <p className="mt-2 break-all text-start text-sm font-bold text-slate-800" dir="ltr">
              {previewPart.name}
            </p>
            <dl className="mt-1 grid grid-cols-2 gap-x-3 gap-y-0.5 text-sm">
              <dt className="text-slate-500">מידות</dt>
              <dd dir="ltr" className="text-end">{dims(d.sizeMm)} mm</dd>
              <dt className="text-slate-500">נפח</dt>
              <dd>{(d.volumeMm3 / 1000).toFixed(1)} סמ״ק</dd>
              <dt className="text-slate-500">משקל ליחידה</dt>
              <dd>{((d.volumeMm3 / 1000) * material.partDensityGCm3).toFixed(1)} ג׳</dd>
            </dl>
            <p className="mt-1 text-xs text-slate-400">העבירו את העכבר על שורה בטבלה כדי לראות חלק אחר.</p>
          </section>
        );
      })()
    : null;

  // The same preview on a narrow screen, where there is no pointer to hover
  // with and no room to keep it open: a sheet, opened from a part's picture.
  const inspectPart = step === "parts" ? (pool.find((p) => p.id === inspectId) ?? null) : null;
  const previewSheet = inspectPart
    ? (() => {
        const d = derive(inspectPart);
        return (
          <div
            className="fixed inset-0 z-40 flex items-end bg-slate-900/50 lg:hidden"
            role="dialog"
            aria-modal="true"
            aria-label="תצוגה מוגדלת של החלק"
            data-testid="nest-preview-sheet"
            onClick={() => setInspectId(null)}
          >
            <div className="max-h-[88dvh] w-full overflow-y-auto rounded-t-2xl bg-white p-4 shadow-xl" onClick={(e) => e.stopPropagation()}>
              <div className="flex items-start gap-3">
                <p className="min-w-0 flex-1 break-all text-start text-base font-bold text-slate-800" dir="ltr">
                  {inspectPart.name}
                </p>
                <button
                  type="button"
                  aria-label="סגור"
                  data-testid="nest-preview-sheet-close"
                  onClick={() => setInspectId(null)}
                  className="flex h-11 w-11 flex-none items-center justify-center rounded-full bg-slate-100 text-lg text-slate-600"
                >
                  ✕
                </button>
              </div>
              <div className="mt-2 flex justify-center rounded-lg bg-slate-50">
                <PartThumb part={inspectPart} colorIndex={pool.indexOf(inspectPart)} size={280} />
              </div>
              <dl className="mt-3 grid grid-cols-2 gap-x-3 gap-y-1.5 text-sm">
                <dt className="text-slate-500">מידות</dt>
                <dd dir="ltr" className="text-end">{dims(d.sizeMm)} mm</dd>
                <dt className="text-slate-500">נפח</dt>
                <dd>{(d.volumeMm3 / 1000).toFixed(1)} סמ״ק</dd>
                <dt className="text-slate-500">משקל ליחידה</dt>
                <dd>{((d.volumeMm3 / 1000) * material.partDensityGCm3).toFixed(1)} ג׳</dd>
                <dt className="text-slate-500">כמות</dt>
                <dd>{inspectPart.quantity}</dd>
              </dl>
              <div className="mt-4 flex gap-2">
                <SecondaryButton onClick={() => void openInPrep(inspectPart)} testId="nest-preview-sheet-prep">פתח בהכנת חלק</SecondaryButton>
                <span className="flex-1" />
                <SecondaryButton onClick={() => setInspectId(null)}>סגור</SecondaryButton>
              </div>
            </div>
          </div>
        );
      })()
    : null;

  let panel: React.ReactNode;
  if (step === "parts") {
    panel = (
      <div className="flex flex-col gap-3">
        <DropZone
          titleHe={pool.length === 0 ? "גררו לכאן קובצי STL" : "＋ הוסף קבצים"}
          hintHe="אפשר לגרור הרבה קבצים יחד, לכל מקום במסך, ואפשר לצרף רשימת כמויות ב-CSV."
          multiple
          accept=".stl,.csv,model/stl,text/csv"
          compact={pool.length > 0}
          onFiles={(f) => void addFiles(f)}
          testId="nest-file-input"
        />
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-slate-600">מספר הזמנה או לקוח לקבצים הבאים (לא חובה)</span>
          <input
            className="rounded-md border border-slate-300 px-2 py-1.5 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-200 max-lg:min-h-11"
            value={orderForNext}
            data-testid="nest-order-next"
            onChange={(e) => setOrderForNext(e.target.value)}
          />
        </label>
        {loading && <JobProgress fraction={loading.done / Math.max(1, loading.total)} labelHe={`קורא קבצים (${loading.done}/${loading.total})`} />}
        {notes}
        {saveFailed && <Notice tone="warn">הרשימה גדולה מדי לשמירה במכשיר, והיא תאבד בסגירת הדף.</Notice>}
        {undoPool && (
          <Notice tone="info" testId="nest-undo">
            הרשימה שונתה.{" "}
            <button
              type="button"
              className="font-bold underline"
              data-testid="nest-undo-button"
              onClick={() => {
                setPool(undoPool);
                setUndoPool(null);
                setResult(null);
              }}
            >
              בטל והחזר את הרשימה הקודמת
            </button>
          </Notice>
        )}
        {pool.length === 0 ? (
          <>
            <Notice tone="info">עדיין אין חלקים. אחרי הטעינה תוכלו לקבוע לכל חלק כמות, עדיפות וכיוון הדפסה.</Notice>
            <SecondaryButton
              onClick={() => downloadBlob(new Blob(["﻿name,quantity,priority,mandatory,order\r\nbracket.stl,10,3,,PO-1001\r\n"], { type: "text/csv" }), "quantities-template.csv")}
            >
              הורד תבנית לרשימת כמויות (CSV)
            </SecondaryButton>
          </>
        ) : (
          <>
            {/* One row on a phone (the button between them is pinned to the
                bottom of the screen there); three stacked items on a desk. */}
            <div className="max-lg:flex max-lg:items-center max-lg:justify-between max-lg:gap-3 lg:contents">
            <p className="text-xs text-slate-500 max-lg:text-sm">
              {HE.parts(pool.length)} שונים, {HE.copies(totals.copies)}.
            </p>
            <MobileActionBar>
              <PrimaryButton onClick={() => setStep("settings")} disabled={!hasParts} testId="nest-to-settings">
                המשך להגדרות
              </PrimaryButton>
            </MobileActionBar>
            {confirmClear ? (
              <div className="flex gap-2 max-lg:min-w-0 max-lg:flex-1">
                <button
                  type="button"
                  data-testid="nest-clear-confirm"
                  className="flex-1 rounded-md bg-red-600 px-3 py-1.5 text-sm font-bold text-white hover:bg-red-700 max-lg:min-h-11"
                  onClick={() => {
                    setUndoPool(pool);
                    setPool([]);
                    setResult(null);
                    setMessages([]);
                    setConfirmClear(false);
                  }}
                >
                  כן, מחק {HE.parts(pool.length)}
                </button>
                <SecondaryButton onClick={() => setConfirmClear(false)}>ביטול</SecondaryButton>
              </div>
            ) : (
              <SecondaryButton onClick={() => setConfirmClear(true)} testId="nest-clear">
                נקה את כל הרשימה
              </SecondaryButton>
            )}
            </div>
            {previewCard}
            {previewSheet}
          </>
        )}
      </div>
    );
  } else if (step === "settings") {
    panel = (
      <div className="flex flex-col gap-4">
        {notes}
        <div className="grid grid-cols-2 gap-3">
          <NumberInput labelHe="מרחק בין חלקים" unitHe="מ״מ" value={settings.spacingMm} min={1} max={30} step={0.5} onChange={(v) => set("spacingMm", v)} testId="nest-spacing" />
          <NumberInput labelHe="שוליים מהדפנות" unitHe="מ״מ" value={settings.marginSideMm} min={0} max={50} onChange={(v) => set("marginSideMm", v)} />
          <NumberInput labelHe="צפיפות מרבית" unitHe="%" value={settings.maxDensityPct} min={1} max={100} onChange={(v) => set("maxDensityPct", v)} hintHe="100 = בלי תקרה" testId="nest-density" />
          <NumberInput labelHe="זמן חישוב מרבי" unitHe="שניות" value={settings.timeBudgetSec} min={0} max={900} step={10} onChange={(v) => set("timeBudgetSec", v)} hintHe="לכל העוגות יחד. אפשר לעצור בכל רגע" testId="nest-budget" />
        </div>
        <fieldset className="flex flex-col gap-1.5 text-sm">
          <legend className="mb-1 text-slate-600">מה לתכנן</legend>
          {([["all", "את כל הרשימה", "כמה עוגות שיידרשו"], ["next", "רק את העוגה הבאה", "כל הזמן מושקע בעוגה אחת; השאר נשאר בתור"]] as const).map(([value, labelHe, hintHe]) => (
            <label key={value} className="flex items-start gap-2 max-lg:min-h-11 max-lg:items-center max-lg:gap-3">
              <input
                type="radio"
                name="scope"
                className="mt-1"
                checked={scope === value}
                data-testid={`nest-scope-${value}`}
                onChange={() => {
                  setScope(value);
                  setResult(null);
                }}
              />
              <span>{labelHe} <span className="text-xs text-slate-500">· {hintHe}</span></span>
            </label>
          ))}
        </fieldset>
        <p className="text-xs leading-relaxed text-slate-500">
          {settings.maxDensityPct >= 100
            ? `כל עוגה תמולא עד שלא ייכנס בה חלק נוסף. מעל ${settings.warnDensityPct}% צפיפות תוצג אזהרת איכות.`
            : `כל עוגה תיסגר ב-${settings.maxDensityPct}% צפיפות גם אם נשאר בה מקום.`}
        </p>

        {/* Pre-flight: what the run is about to assume. */}
        <div className="flex flex-col gap-2" data-testid="nest-preflight">
          {unchecked > 0 && (
            <Notice tone={pending > 0 ? "info" : "warn"} testId="nest-preflight-checks">
              {pending > 0
                ? `הבדיקה ברקע עדיין רצה: נבדקו ${included.length - unchecked} מתוך ${included.length} חלקים. `
                : `${HE.parts(unchecked)} לא נבדקו. `}
              בלי תוצאת בדיקה, המרחק המוגדל לחלקים מסיביים לא יופעל עליהם.
            </Notice>
          )}
          {blocking.length > 0 && (
            <Notice tone="error" testId="nest-preflight-blocking">
              ל-{HE.parts(blocking.length)} יש בעיות חוסמות והם ייכנסו לעוגה כמות שהם: {blocking.slice(0, 4).map((p) => p.name).join(", ")}{blocking.length > 4 ? "…" : ""}.{" "}
              <button
                type="button"
                className="font-bold underline"
                data-testid="nest-exclude-blocking"
                onClick={() => {
                  setUndoPool(pool);
                  const ids = new Set(blocking.map((p) => p.id));
                  setPool((list) => list.map((p) => (ids.has(p.id) ? { ...p, quantity: 0 } : p)));
                  setResult(null);
                }}
              >
                הוצא אותם מהקינון
              </button>
            </Notice>
          )}
          {unconfirmed.length > 0 && (
            <Notice tone="warn" testId="nest-preflight-units">
              ב-{HE.parts(unconfirmed.length)} היחידות זוהו אוטומטית ולא אושרו: {unconfirmed.slice(0, 4).map((p) => p.name).join(", ")}{unconfirmed.length > 4 ? "…" : ""}. יחידה שגויה פירושה חלק בגודל שגוי.{" "}
              <button type="button" className="font-bold underline" onClick={() => setStep("parts")}>
                חזרה לרשימה לאישור
              </button>
            </Notice>
          )}
          {tiny.length > 0 && !settings.useCages && (
            <Notice tone="warn" testId="nest-preflight-tiny">
              {HE.parts(tiny.length)} קטנים מ-{settings.cageMaxPartMm} מ״מ ועלולים ללכת לאיבוד בפריקה ובהתזה.{" "}
              <label className="inline-flex items-center gap-1.5 font-bold">
                <input type="checkbox" checked={settings.useCages} data-testid="nest-cages-quick" onChange={(e) => set("useCages", e.target.checked)} />
                ארוז אותם בכלוב
              </label>
            </Notice>
          )}
        </div>

        <MobileActionBar>
          <PrimaryButton onClick={start} disabled={!hasParts || running || pending > 0} testId="nest-start">
            {pending > 0 ? `ממתין לסיום הבדיקות (${included.length - unchecked}/${included.length})` : "התחל קינון"}
          </PrimaryButton>
        </MobileActionBar>
        {pending > 0 && (
          <SecondaryButton onClick={start} disabled={running} testId="nest-start-now">
            התחל עכשיו בלי לחכות לבדיקות
          </SecondaryButton>
        )}

        <details className="rounded-md border border-slate-200 p-3">
          <summary className="cursor-pointer text-sm font-bold text-slate-700 max-lg:py-2.5">הגדרות מתקדמות</summary>
          <div className="mt-3 grid grid-cols-2 gap-3">
            <NumberInput labelHe="שוליים מהתחתית" unitHe="מ״מ" value={settings.marginBottomMm} min={0} max={50} onChange={(v) => set("marginBottomMm", v)} />
            <NumberInput labelHe="שוליים מלמעלה" unitHe="מ״מ" value={settings.marginTopMm} min={0} max={50} onChange={(v) => set("marginTopMm", v)} />
            <NumberInput labelHe="גובה בנייה מרבי" unitHe="מ״מ" value={settings.maxBuildHeightMm} min={0} max={machine.buildVolumeMm.z} step={10} onChange={(v) => set("maxBuildHeightMm", v)} hintHe="0 = כל גובה התא" />
            <NumberInput labelHe="מרחק לחלקים מסיביים" unitHe="מ״מ" value={settings.massiveSpacingMm} min={1} max={40} onChange={(v) => set("massiveSpacingMm", v)} hintHe={`חלק שעוביו מעל ${settings.massiveThicknessMm} מ״מ`} />
            <NumberInput labelHe="רזולוציית הקינון" unitHe="מ״מ" value={settings.voxelMm} min={1} max={6} step={0.5} onChange={(v) => set("voxelMm", v)} hintHe="קטן יותר = צפוף יותר ואיטי יותר" />
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-slate-600">כיוונים לחלק חופשי</span>
              <select className="rounded-md border border-slate-300 px-2 py-1.5 text-sm max-lg:min-h-11" value={settings.orientationSamples} onChange={(e) => set("orientationSamples", Number(e.target.value))}>
                <option value={6}>6 (מהיר)</option>
                <option value={12}>12</option>
                <option value={24}>24 (יסודי)</option>
              </select>
            </label>
          </div>
          <label className="mt-3 flex items-center gap-2 text-sm max-lg:min-h-11 max-lg:gap-3">
            <input type="checkbox" checked={settings.useCages} data-testid="nest-cages" onChange={(e) => set("useCages", e.target.checked)} />
            ארוז חלקים זעירים בכלובים (Sinter box), כדי שלא יאבדו בניקוי
          </label>
          {settings.useCages && (
            <div className="mt-2 grid grid-cols-2 gap-3">
              <NumberInput labelHe="חלק נחשב זעיר מתחת ל-" unitHe="מ״מ" value={settings.cageMaxPartMm} min={5} max={60} onChange={(v) => set("cageMaxPartMm", v)} />
              <NumberInput labelHe="גודל כלוב מרבי" unitHe="מ״מ" value={settings.cageInnerMm} min={20} max={200} step={5} onChange={(v) => set("cageInnerMm", v)} />
            </div>
          )}
          <label className="mt-3 flex items-center gap-2 text-sm max-lg:min-h-11 max-lg:gap-3">
            <input type="checkbox" checked={settings.allowNestingInside} onChange={(e) => set("allowNestingInside", e.target.checked)} />
            מותר למקם חלק בתוך חלל או חור של חלק אחר
          </label>
          <div className="mt-3">
            <SecondaryButton
              onClick={() => {
                setSettings(DEFAULT_NEST_SETTINGS);
                setResult(null);
              }}
            >
              החזר ברירות מחדל
            </SecondaryButton>
          </div>
        </details>
      </div>
    );
  } else if (step === "run") {
    const placedSoFar = result?.builds.reduce((s, b) => s + b.placements.length, 0) ?? 0;
    const clock = (sec: number): string => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, "0")}`;
    panel = (
      <div className="flex flex-col gap-3">
        {job && <JobProgress fraction={job.fraction} labelHe={job.labelHe} />}
        <p className="text-sm text-slate-600" data-testid="nest-live">
          זמן: {clock(elapsed)}
          {settings.timeBudgetSec > 0 ? ` · שיפור עד ${clock(settings.timeBudgetSec)} אחרי הפתרון הראשון` : ""}
          {result ? ` · שובצו ${placedSoFar} מתוך ${result.requested}` : ""}
        </p>
        <MobileActionBar>
          <PrimaryButton onClick={() => handle.current?.stop()} disabled={!result || placedSoFar === 0} testId="nest-stop">
            עצור והשתמש בתוצאה הנוכחית
          </PrimaryButton>
        </MobileActionBar>
        <Notice tone="info">העוגה מתמלאת בתצוגה תוך כדי החישוב. התוצאה הטובה ביותר עד כה נשמרת, ואפשר לעצור בכל רגע.</Notice>
        <button type="button" className="self-start text-sm text-slate-500 underline max-lg:min-h-11" onClick={() => handle.current?.cancel()} data-testid="nest-cancel">
          בטל וחזור להגדרות
        </button>
      </div>
    );
  } else if (step === "result" && result) {
    const anyViolation = result.builds.some((b) => b.spacingViolations.length > 0);
    const waiting = result.unplaced.length > 0 && result.unplaced.every((u) => u.reason === "nextBuild" || u.reason === "filler");
    panel = (
      <div className="flex flex-col gap-3">
        {result.builds.length === 0 ? (
          <Notice tone="error" testId="nest-empty">אף חלק לא שובץ. הסיבות מפורטות מיד למטה; בדקו גם את השוליים והצפיפות בהגדרות.</Notice>
        ) : (
          <Notice tone={result.placed === result.requested ? "ok" : "warn"} testId="nest-summary">
            שובצו {result.placed} מתוך {result.requested} עותקים ב{result.builds.length === 1 ? "עוגה אחת" : `-${result.builds.length} עוגות`} ({(result.elapsedMs / 1000).toFixed(0)} שניות).
          </Notice>
        )}
        {result.unplaced.length > 0 && (
          <div>
            <h3 className="mb-1 text-sm font-bold text-slate-700">{waiting ? "נשארים בתור לעוגה הבאה" : "לא שובצו"}</h3>
            <ul className="flex flex-col gap-1 text-sm" data-testid="nest-unplaced">
              {result.unplaced.map((u) => (
                <li key={u.partId} className={`rounded border px-2 py-1 ${waiting ? "border-slate-200 bg-slate-50" : "border-amber-200 bg-amber-50"}`}>
                  {nameOf(u.partId)} ×{u.count}: {u.reasonHe}
                </li>
              ))}
            </ul>
          </div>
        )}
        {lateUrgent.length > 0 && (
          <Notice tone="error" testId="nest-late-urgent">
            חלקים שסומנו חובה או דחוף לא נכנסו במלואם לעוגה הראשונה: {lateUrgent.join("; ")}.
          </Notice>
        )}
        {notes}
        {build && build.interlocked.length > 0 && (
          <Notice tone="error" testId="nest-interlocked">
            {HE.parts(build.interlocked.length)} בעוגה הזו לכודים בתוך חלק אחר או שלובים בו, ולא ניתן יהיה להפריד אותם אחרי ההדפסה. אפשר לפתור את זה כאן:
            <span className="mt-2 flex flex-col gap-2">
              <SecondaryButton onClick={() => void fixInterlocks("rearrange")} disabled={editing} testId="nest-interlock-rearrange">
                נסה לסדר מחדש את החלקים הלכודים
              </SecondaryButton>
              <SecondaryButton onClick={() => void fixInterlocks("remove")} disabled={editing} testId="nest-interlock-remove">
                הוצא מהעוגה את המינימום הנדרש ({HE.parts(interlockRemoval.length)})
              </SecondaryButton>
              <span className="text-xs">
                הסידור מחדש מזיז רק את החלקים הלכודים ומשאיר את כל השאר במקום. ההוצאה בוחרת את החלקים שהכי פחות יחסרו (לא חובה, עדיפות נמוכה, קטנים) ומחזירה אותם לתור. דרך שלישית: לבטל את ״מותר למקם חלק בתוך חלל״ בהגדרות המתקדמות ולקנן מחדש.
              </span>
            </span>
          </Notice>
        )}
        {anyViolation && <Notice tone="error">נמצאו חלקים קרובים מהמרחק המינימלי. אל תייצאו את העוגה לפני בדיקה.</Notice>}
        {plan && result.builds.length > 1 && (
          <div className="rounded-lg border border-slate-200 p-3 text-sm" data-testid="nest-plan">
            <h3 className="mb-1 font-bold text-slate-700">סיכום התוכנית · {HE.builds(result.builds.length)}</h3>
            <dl className="grid grid-cols-2 gap-x-4 gap-y-0.5">
              <dt className="text-slate-500">הדפסה (הערכה)</dt><dd>{plan.print.toFixed(1)} שעות</dd>
              <dt className="text-slate-500">קירור (הערכה)</dt><dd>{plan.cool.toFixed(1)} שעות</dd>
              <dt className="text-slate-500">משקל החלקים</dt><dd>{(plan.fused / 1000).toFixed(2)} ק״ג</dd>
              <dt className="text-slate-500">אבקה טרייה נצרכת</dt><dd>{(plan.fresh / 1000).toFixed(2)} ק״ג</dd>
              <dt className="text-slate-500">עלות</dt><dd>{plan.cost === null ? "הזינו מחירים בשלב הייצוא" : money(plan.cost)}</dd>
            </dl>
          </div>
        )}
        {result.builds.length > 1 && (
          <div role="tablist" aria-label="עוגות" className="flex flex-wrap gap-1 max-lg:-order-2 max-lg:flex-nowrap max-lg:overflow-x-auto">
            {result.builds.map((b, i) => (
              <button
                key={i}
                role="tab"
                type="button"
                aria-selected={i === activeBuild}
                data-testid={`nest-build-tab-${i}`}
                onClick={() => {
                  setActiveBuild(i);
                  setClip(null);
                  setIsolate(null);
                }}
                className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm max-lg:min-h-11 max-lg:flex-none ${i === activeBuild ? "bg-slate-800 text-white" : "bg-slate-100 text-slate-700 hover:bg-slate-200"}`}
              >
                {(b.spacingViolations.length > 0 || b.interlocked.length > 0) && <span className="h-2 w-2 rounded-full bg-red-500" title="יש בעיה בעוגה הזו" />}
                עוגה {i + 1} · {b.placements.length}
              </button>
            ))}
          </div>
        )}
        {build && quantities && (
          <>
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-3" data-testid="nest-density-card">
              <p className="flex items-baseline justify-between">
                <span className="text-sm text-slate-600">צפיפות העוגה</span>
                <span className={`text-2xl font-bold ${build.densityPct > settings.warnDensityPct ? "text-amber-700" : "text-slate-800"}`}>
                  {build.densityPct.toFixed(1)}%
                </span>
              </p>
              <p className="mt-1 text-xs leading-relaxed text-slate-500">
                נפח החלקים ({(build.fusedVolumeMm3 / 1e6).toFixed(2)} ליטר) חלקי נפח התא המלא ({chamberLitres.toFixed(1)} ליטר).
              </p>
              {build.densityPct > settings.warnDensityPct && (
                <p className="mt-1 text-xs text-amber-800">מעל {settings.warnDensityPct}% איכות החלקים עלולה להיפגע. ודאו שזה מתאים לחומר ולמכונה.</p>
              )}
            </div>
            {build.closedBy && (
              <Notice tone="info" testId="nest-closed-by">
                {build.closedBy === "density"
                  ? `העוגה הזו נסגרה בגלל תקרת הצפיפות שהוגדרה (${settings.maxDensityPct}%), ולא בגלל מקום. כדי למלא יותר, העלו את ״צפיפות מרבית״ בהגדרות.`
                  : "העוגה הזו נסגרה כי לא נמצא בה מקום לחלקים שנותרו."}
              </Notice>
            )}
            <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
              <dt className="text-slate-500">גובה מנוצל</dt><dd>{build.heightMm.toFixed(0)} מ״מ · פנוי {Math.max(0, machine.buildVolumeMm.z - build.heightMm).toFixed(0)} מ״מ</dd>
              <dt className="text-slate-500">זמן הדפסה (הערכה)</dt><dd>{quantities.printHours.toFixed(1)} שעות</dd>
              <dt className="text-slate-500">קירור טבעי מינימלי (הערכה)</dt><dd>{quantities.coolingHours.toFixed(1)} שעות</dd>
              <dt className="text-slate-500">משקל החלקים</dt><dd>{(quantities.fusedGrams / 1000).toFixed(2)} ק״ג</dd>
              <dt className="text-slate-500">אבקה להעמסה (סה״כ)</dt><dd data-testid="nest-loaded-powder">{(quantities.loadedPowderGrams / 1000).toFixed(1)} ק״ג</dd>
              <dt className="text-slate-500">אבקה טרייה נצרכת</dt><dd>{(quantities.freshPowderGrams / 1000).toFixed(2)} ק״ג</dd>
            </dl>
            <AreaChart area={build.layerAreaMm2} stepMm={build.layerStepMm} chamberArea={machine.buildVolumeMm.x * machine.buildVolumeMm.y} cursorMm={clip} />
            {/* On a phone, directly under the 3D view it cuts. */}
            <label className="flex flex-col gap-1 text-sm max-lg:-order-1">
              <span className="flex items-center justify-between text-slate-600 max-lg:min-h-6">
                <span>הצג עד גובה: {clip === null ? "הכול" : `${clip.toFixed(0)} מ״מ`}</span>
                {clip !== null && (
                  <button type="button" className="text-xs text-blue-700 underline" onClick={() => setClip(null)}>
                    הצג הכול
                  </button>
                )}
              </span>
              {/* Left-to-right like the chart above it, and no longer than the build. */}
              <input
                type="range"
                dir="ltr"
                min={0}
                max={Math.ceil(build.heightMm)}
                step={2}
                value={clip ?? Math.ceil(build.heightMm)}
                className="max-lg:h-11"
                data-testid="nest-clip"
                onChange={(e) => {
                  const v = Number(e.target.value);
                  setClip(v >= Math.ceil(build.heightMm) ? null : v);
                }}
              />
            </label>
            <details className="rounded-md border border-slate-200 p-3" open>
              <summary className="cursor-pointer text-sm font-bold text-slate-700 max-lg:py-2.5">מה בעוגה הזו ({HE.parts(contents.length)} שונים)</summary>
              <ul className="mt-2 flex flex-col gap-1 text-sm" data-testid="nest-contents">
                {contents.map((c) => (
                  <li key={c.partId}>
                    <button
                      type="button"
                      aria-pressed={isolate === c.partId}
                      title="הצג רק את החלק הזה בעוגה"
                      onClick={() => setIsolate(isolate === c.partId ? null : c.partId)}
                      className={`flex w-full items-center gap-2 rounded px-2 py-1 text-start hover:bg-slate-100 max-lg:min-h-11 ${isolate === c.partId ? "bg-blue-50 ring-1 ring-blue-300" : ""}`}
                    >
                      <span className="h-3 w-3 flex-none rounded-sm" style={{ background: colorOf(c.partId) }} />
                      <span className="min-w-0 flex-1 truncate" dir="ltr">{nameOf(c.partId)}</span>
                      <span className="flex-none text-slate-500">×{c.count}</span>
                    </button>
                  </li>
                ))}
              </ul>
              {isolate && (
                <button type="button" className="mt-1 text-xs text-blue-700 underline" onClick={() => setIsolate(null)}>
                  הצג את כל החלקים
                </button>
              )}
            </details>
          </>
        )}
        <MobileActionBar>
          <PrimaryButton onClick={() => setStep("export")} disabled={result.builds.length === 0} testId="nest-to-export">
            המשך לייצוא
          </PrimaryButton>
        </MobileActionBar>
        <SecondaryButton onClick={() => setStep("settings")}>שנה הגדרות וקנן מחדש</SecondaryButton>
        {debugPanel}
      </div>
    );
  } else if (step === "export" && result) {
    const risky = result.builds.some((b) => b.spacingViolations.length > 0 || b.interlocked.length > 0);
    const nothing = !carriers.instanced3mf && !carriers.flat3mf && !carriers.stlZip;
    const copies = result.builds.reduce((s, b) => s + b.placements.length, 0);
    panel = (
      <div className="flex flex-col gap-3">
        {notes}
        <label className="flex flex-col gap-1 text-sm">
          <span className="text-slate-600">שם העבודה (מופיע בשמות הקבצים ובדף העוגה)</span>
          <input
            className="rounded-md border border-slate-300 px-2 py-1.5 text-sm focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-200 max-lg:min-h-11"
            dir="ltr"
            value={jobName}
            placeholder={defaultJobName(materialId)}
            data-testid="nest-job-name"
            onChange={(e) => setJobName(e.target.value.replace(/[\\/:*?"<>|]+/g, "-"))}
          />
        </label>
        <fieldset className="flex flex-col gap-2 rounded-md border border-slate-200 p-3 text-sm">
          <legend className="px-1 text-slate-600">לאיזו תוכנה טוענים</legend>
          {TARGETS.map((t) => (
            <label key={t.id} className="flex items-start gap-2 max-lg:min-h-11 max-lg:items-center max-lg:gap-3">
              <input
                type="radio"
                name="target"
                className="mt-1"
                checked={target === t.id}
                data-testid={`nest-target-${t.id}`}
                onChange={() => {
                  setTarget(t.id);
                  setCarriers(t.carriers);
                }}
              />
              <span>{t.labelHe} <span className="block text-xs text-slate-500">{t.hintHe}</span></span>
            </label>
          ))}
          <details>
            <summary className="cursor-pointer text-xs text-slate-500 max-lg:py-3 max-lg:text-sm">התאמה ידנית של הקבצים</summary>
            <div className="mt-2 flex flex-col gap-1.5">
              {([["instanced3mf", "3MF עם מיקומים"], ["flat3mf", "3MF שטוח (כל חלק כתוב במקומו)"], ["stlZip", `STL לכל עותק, כבר במקומו (${copies} קבצים)`]] as const).map(([key, labelHe]) => (
                <label key={key} className="flex items-center gap-2 max-lg:min-h-11 max-lg:gap-3">
                  <input
                    type="checkbox"
                    checked={carriers[key]}
                    onChange={(e) => {
                      setCarriers((c) => ({ ...c, [key]: e.target.checked }));
                      setTarget("custom");
                    }}
                  />
                  {labelHe}
                </label>
              ))}
            </div>
          </details>
        </fieldset>
        <details className="rounded-md border border-slate-200 p-3">
          <summary className="cursor-pointer text-sm font-bold text-slate-700 max-lg:py-2.5">מחירים לדוח (נשמרים במכשיר)</summary>
          <p className="my-2 text-xs text-slate-500">בלי מחירים הדוח מציג כמויות בלבד: ק״ג אבקה ושעות.</p>
          <div className="grid grid-cols-2 gap-3">
            {rate("powderPricePerKg", "מחיר אבקה", `${rates.currencyHe} לק״ג`)}
            {rate("agentsCostPerBuild", "אייג׳נטים (Fusing / Detailing)", `${rates.currencyHe} לעוגה`)}
            {rate("machineHourRate", "שעת מכונה", `${rates.currencyHe} לשעת הדפסה`)}
            {rate("laborCostPerBuild", "עבודה", `${rates.currencyHe} לעוגה`)}
            <NumberInput
              labelHe="תוספת על העלות"
              unitHe="%"
              value={rates.marginPct}
              min={0}
              max={500}
              onChange={(v) => setRates((r) => ({ ...r, marginPct: v }))}
              hintHe={rates.marginPct > 0 ? `רווח מהמחיר: ${((rates.marginPct / (100 + rates.marginPct)) * 100).toFixed(0)}%` : undefined}
            />
          </div>
        </details>
        <Notice tone="warn">
          לא נבדק אם תוכנת ההעמסה שלכם שומרת על המיקומים בקובץ מיובא. בעוגה הראשונה השוו את מה שנטען מול הדוח לפני ההדפסה.
        </Notice>
        {risky && (
          <Notice tone="error" testId="nest-export-guard">
            באחת העוגות יש חלקים קרובים מדי או חלקים לכודים זה בזה.{" "}
            <label className="inline-flex items-center gap-1.5 font-bold">
              <input type="checkbox" checked={exportAnyway} onChange={(e) => setExportAnyway(e.target.checked)} />
              בדקתי, ייצא בכל זאת
            </label>
          </Notice>
        )}
        <MobileActionBar>
          <PrimaryButton onClick={() => void exportBuilds(result.builds.map((_, i) => i))} disabled={exporting || nothing || (risky && !exportAnyway)} testId="nest-export-all">
            {exporting ? "מכין קבצים…" : nothing ? "בחרו לפחות קובץ אחד" : result.builds.length > 1 ? `הורד את כל ${result.builds.length} העוגות` : "הורד את העוגה"}
          </PrimaryButton>
        </MobileActionBar>
        {result.builds.length > 1 && (
          <SecondaryButton onClick={() => void exportBuilds([activeBuild])} disabled={exporting || nothing || (risky && !exportAnyway)}>
            הורד רק את עוגה {activeBuild + 1}
          </SecondaryButton>
        )}
        <SecondaryButton
          testId="nest-open-report"
          onClick={() => {
            const url = URL.createObjectURL(new Blob([reportFor(activeBuild)], { type: "text/html" }));
            window.open(url, "_blank", "noopener");
            setTimeout(() => URL.revokeObjectURL(url), 60_000);
          }}
        >
          פתח את דף עוגה {activeBuild + 1} (להדפסה או PDF)
        </SecondaryButton>
        {exported.length > 0 && (
          <Notice tone="ok" testId="nest-exported">
            {exported.length === 1 ? "העוגה ירדה." : `${exported.length} עוגות ירדו.`} אם הן נשלחות להדפסה:{" "}
            <button type="button" className="font-bold underline" data-testid="nest-remove-exported" onClick={removeExported}>
              השאר ברשימה רק את מה שעוד לא הודפס
            </button>
          </Notice>
        )}
      </div>
    );
  } else {
    panel = <Notice tone="info">בחרו שלב מהסרגל העליון.</Notice>;
  }

  // --- Main area -----------------------------------------------------------
  const showTable = step === "parts" || step === "settings";
  const view = showTable ? (
    <NestPartsTable
      pool={pool}
      locked={running}
      tinyBelowMm={settings.cageMaxPartMm}
      onUpdate={update}
      onUnitChange={(part, unit) => {
        update(part.id, { unit, unitGuessed: false, check: "pending" });
        setResult(null);
        queueCheck({ ...part, unit });
      }}
      onConfirmUnits={(ids) => setPool((list) => list.map((p) => (ids.includes(p.id) ? { ...p, unitGuessed: false } : p)))}
      onRemove={(id) => {
        setUndoPool(pool);
        setPool((list) => list.filter((q) => q.id !== id));
        setResult(null);
      }}
      onOpenInPrep={(part) => void openInPrep(part)}
      onRetryCheck={(part) => {
        update(part.id, { check: "pending" });
        queueCheck(part);
      }}
      onPreview={setPreviewId}
      onInspect={setInspectId}
      previewId={previewPart?.id ?? null}
      onSetQuantities={(ids, quantity) => {
        setUndoPool(pool);
        setPool((list) => list.map((q) => (ids.includes(q.id) ? { ...q, quantity } : q)));
        setResult(null);
      }}
    />
  ) : (
    <MjfViewer
      chamberMm={machine.buildVolumeMm}
      instances={instances}
      clipHeightMm={clip}
      frame="chamber"
      frameKey="chamber"
    />
  );

  const summary = build ? (
    <>
      <Kpi labelHe="עוגה" value={`${activeBuild + 1} מתוך ${result?.builds.length ?? 1}`} />
      <Kpi labelHe="חלקים" value={String(build.placements.length)} testId="kpi-parts" />
      <Kpi labelHe="צפיפות" value={`${build.densityPct.toFixed(1)}%`} testId="kpi-density" tone={build.densityPct > settings.warnDensityPct ? "warn" : undefined} />
      <Kpi labelHe="גובה" value={`${build.heightMm.toFixed(0)} מ״מ`} testId="kpi-height" />
      <Kpi labelHe="הפרות מרחק" value={String(build.spacingViolations.length)} testId="kpi-violations" tone={build.spacingViolations.length ? "error" : "ok"} />
    </>
  ) : (
    <>
      <Kpi labelHe="חלקים שונים" value={String(pool.length)} testId="kpi-unique" />
      <Kpi labelHe="עותקים" value={String(totals.copies)} testId="kpi-copies" />
      <Kpi labelHe="נפח כולל" value={`${(totals.volume / 1000).toFixed(0)} סמ״ק`} />
      <Kpi labelHe="תא" value={`${machine.buildVolumeMm.x}×${machine.buildVolumeMm.y}×${machine.buildVolumeMm.z} מ״מ`} />
    </>
  );

  return (
    <ModuleShell
      current="/mjf-nest"
      titleHe="HP Jet Fusion 5620"
      steps={steps}
      activeStep={step}
      onStep={(id) => setStep(id as StepId)}
      onDropFiles={running ? undefined : (files) => void addFiles(files)}
      headerExtra={
        <label className="flex items-center gap-2 text-sm">
          <span className="text-slate-500">חומר</span>
          <select className="rounded-md border border-slate-300 px-2 py-1.5 text-sm max-lg:min-h-11" value={materialId} data-testid="material-select" disabled={running} onChange={(e) => changeMaterial(e.target.value)}>
            {MJF_MATERIALS.map((m) => (
              <option key={m.id} value={m.id}>{m.nameHe}</option>
            ))}
          </select>
        </label>
      }
      // On a phone the settings form and the export form are the whole page:
      // the list is one step back and the build one step back, respectively.
      mobileView={step === "settings" || step === "export" ? "hide" : "show"}
      panel={panel}
      view={view}
      summary={summary}
    />
  );
}
