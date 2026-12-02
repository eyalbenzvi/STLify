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
import { runMjfJob, MjfJobCancelled, type MjfJobHandle } from "@/lib/mjf/client";
import { buildCost, buildQuantities } from "@/lib/mjf/cost";
import { HE, pluralHe } from "@/lib/mjf/hebrew";
import {
  designRulesFor,
  DEFAULT_NEST_SETTINGS,
  EMPTY_COST_RATES,
  MJF_MATERIALS,
  getMjfMaterial,
  type MjfCostRates,
  type MjfDesignRules,
  type MjfNestSettings,
} from "@/lib/mjf/profiles";
import { renderThumbnail } from "@/lib/mjf/thumbnail";
import { useWakeLock } from "@/lib/ui/useWakeLock";
import { buildNestDebugPackage, nestDebugSnapshot } from "@/lib/nesting/debug";
import { WARNING_ONLY_SETTINGS, sanitizeNestSettings } from "@/lib/nesting/settings";
import { NEST_TEMPLATES_KEY } from "@/lib/parts/keys/nest";
import { PREP_RULES_KEY } from "@/lib/parts/keys/prep";
import { buildNestPackage, placeMesh } from "@/lib/nesting/exportBuild";
import { applyLabel } from "@/lib/mjf/labels";
import { minimalInterlockRemoval } from "@/lib/nesting/interlock";
import { expandKits } from "@/lib/nesting/kits";
import { assignCopyIds, labelHook, orderCompleteness, sampleIdsHe } from "@/lib/nesting/orders";
import { copyIdsSection, geometryChangesSection, kitsSection, ordersSection, scaleSection } from "@/lib/nesting/reportSections";
import { checkScaledBuild, isUnitScale, scaleBuild, type ScaleFactors } from "@/lib/nesting/scale";
import { buildId, buildReportHtml, partColor } from "@/lib/nesting/report";
import { editKey } from "@/lib/nesting/editSession";
import type { BuildResult, NestPart, NestResult, Placement } from "@/lib/nesting/types";
import { importErrorTextHe, isPartFileName, loadPartFile, normalizePartName, PART_FILE_ACCEPT, parseQuantityCsv } from "@/lib/parts/intake";
import { NEST_POOL_KEY, PREP_HANDOFF_KEY, PREP_RETURN_KEY, storeDelete, storeGet, storeSet } from "@/lib/parts/poolStore";
import { MjfViewer, type ViewerInstances } from "./MjfViewer";
import { NestPartsTable } from "./NestPartsTable";
import { derive, detailOf, newId, PREVIEW_TRIANGLES, SCENE_TRIANGLES, type PoolPart } from "./nestPool";
import { StepImportPanel } from "./StepImportPanel";
import {
  DropZone,
  JobProgress,
  Kpi,
  MobileActionBar,
  ModuleShell,
  Notice,
  PrimaryButton,
  SecondaryButton,
  type StepDef,
} from "./ModuleShell";
import { DebugPanel } from "./nest/DebugPanel";
import { EditPanel } from "./nest/EditPanel";
import { EditScene } from "./nest/EditScene";
import { useBuildEditor } from "./nest/useBuildEditor";
import { useIsDesktop } from "./nest/useIsDesktop";
import { LabelsCard, OrdersCard } from "./nest/ExportExtras";
import { ExportPanel, RatesCard, TargetPicker } from "./nest/ExportPanel";
import { SCALE_WARNING_HE, ScaleSection, scaleTextHe } from "./nest/ScaleSection";
import { PartPreviewCard, PartPreviewSheet } from "./nest/PartPreview";
import { BuildDetails, ResultPanel } from "./nest/ResultPanel";
import { SettingsPanel } from "./nest/SettingsPanel";
import { TemplatesBar, type NestTemplate } from "./nest/TemplatesBar";
import { KitsScene, ZonesOverlay, ZonesScene } from "./nest/ZonesScene";
import {
  TARGETS,
  defaultJobName,
  machine,
  type Carriers,
  type ExportTarget,
  type Message,
  type PlanScope,
  type RunMeta,
  type StepId,
} from "./nest/shared";
import { DEFAULT_CONFIG_EXTRAS, useNestPersistence, type NestConfigExtras } from "./nest/useNestPersistence";

/** Column-major 4×4 from a row-major 3×3 rotation and a translation. */
function placementMatrix(r: number[], t: [number, number, number], out: Float32Array, offset: number): void {
  out.set([r[0], r[3], r[6], 0, r[1], r[4], r[7], 0, r[2], r[5], r[8], 0, t[0], t[1], t[2], 1], offset);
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
  const handle = useRef<MjfJobHandle<NestResult> | null>(null);
  const material = getMjfMaterial(materialId);
  const [extras, setExtras] = useState<NestConfigExtras>(DEFAULT_CONFIG_EXTRAS);
  const [templates, setTemplates] = useState<NestTemplate[]>([]);
  const [activeTemplate, setActiveTemplate] = useState<string | null>(null);
  const [zonesOpen, setZonesOpen] = useState(false);
  /** Residual scale of the current material (F-11a); applied at export only. */
  const scale: ScaleFactors = extras.scales[materialId] ?? [1, 1, 1];
  const scaleOn = !isUnitScale(scale);
  /** Why the scaled builds may not be exported, once a check has found it. */
  const [scaleBlock, setScaleBlock] = useState<string | null>(null);
  const setScale = (factors: ScaleFactors): void => {
    setExtras((e) => ({ ...e, scales: { ...e.scales, [materialId]: factors } }));
    setScaleBlock(null);
  };
  const [showZones, setShowZones] = useState(true);

  const setStep = (next: StepId): void => {
    setStepRaw(next);
    // One-shot notes belong to the step that produced them.
    setMessages((list) => list.filter((m) => m.tone === "error"));
    setConfirmClear(false);
  };

  // --- Persistence ---------------------------------------------------------
  const running = job !== null;
  const { restored, saveFailed } = useNestPersistence({
    pool, settings, target, scope, materialId, rates, result, running, jobName, exported,
    runMetaRef: runMeta, extras, activeTemplate,
    setExtras, setTemplates, setActiveTemplate,
    setPool, setMessages, setResult, setJobName, setExported, setStep: setStepRaw,
    setSettings, setTarget, setCarriers, setScope, setRates, setMaterialId,
  });
  // A phone that locks its screen freezes the calculation.
  useWakeLock(running);


  // --- Background checks ---------------------------------------------------
  const checkQueue = useRef<Promise<void>>(Promise.resolve());
  // The thresholds the shop edited in part preparation apply here too:
  // one part must not pass in one screen and fail in the other.
  const ruleEdits = useRef<Promise<Record<string, Partial<MjfDesignRules>>> | null>(null);
  const queueCheck = useCallback(
    (part: PoolPart) => {
      const mesh = derive(part).mesh;
      checkQueue.current = checkQueue.current.then(async () => {
        try {
          ruleEdits.current ??= storeGet<Record<string, Partial<MjfDesignRules>>>(PREP_RULES_KEY).then((e) => e ?? {}, () => ({}));
          const edits = await ruleEdits.current;
          const report = await runMjfJob("check", {
            mesh,
            machineId: machine.id,
            materialId,
            rules: designRulesFor(materialId, edits[materialId]),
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
    void storeGet<{ partId: string; name: string; mesh: PoolPart["rawMesh"]; labelField?: PoolPart["labelField"]; geometryApproval?: string }>(PREP_RETURN_KEY).then((back) => {
      if (!back) return;
      void storeDelete(PREP_RETURN_KEY);
      const row = pool.find((p) => p.id === back.partId);
      if (!row) {
        setMessages([{ tone: "warn", text: `״${back.name}״ לא נמצא ברשימה (ייתכן שהרשימה נוקתה), ולכן לא עודכן.` }]);
        return;
      }
      // The returned mesh is already in millimetres.
      // The label field belongs to the returned geometry; an old one would
      // point at a face that may no longer exist.
      const updated: PoolPart = {
        ...row,
        rawMesh: back.mesh,
        unit: "mm",
        unitGuessed: false,
        check: "pending",
        labelField: back.labelField ?? null,
        geometryApproval: back.geometryApproval || row.geometryApproval,
      };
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
      const stl = files.filter((f) => isPartFileName(f.name));
      const csv = files.filter((f) => /\.csv$/i.test(f.name));
      const notes: Message[] = [];
      const skipped = files.length - stl.length - csv.length;
      if (skipped > 0) notes.push({ tone: "warn", text: `${pluralHe(skipped, "קובץ אחד דולג", "קבצים דולגו")}: נתמכים כאן קובצי STL ו-STEP ורשימת כמויות ב-CSV.` });
      const added: PoolPart[] = [];
      const duplicates: string[] = [];
      setLoading({ done: 0, total: stl.length });
      for (let i = 0; i < stl.length; i++) {
        try {
          const loaded = await loadPartFile(stl[i]);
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
            text: importErrorTextHe(err, stl[i].name, true),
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
          text:
            guessedCount === 1
              ? "חלק אחד נראה קטן מאוד. הנחנו שהוא שורטט באינצ׳ים או במטרים והגדלנו אותו בהתאם. אשרו או תקנו את היחידות בשורה הכתומה."
              : `${guessedCount} חלקים נראו קטנים מאוד. הנחנו שהם שורטטו באינצ׳ים או במטרים והגדלנו אותם בהתאם. אשרו או תקנו את היחידות בשורות הכתומות.`,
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

  /**
   * Drop a result that no longer matches the list or the settings, and say
   * so: without a word, the "result" and "export" steps just go grey.
   */
  const staleResult = (cause: "list" | "settings"): void => {
    if (result) {
      setMessages([
        {
          tone: "warn",
          text: `${cause === "list" ? "רשימת החלקים השתנתה" : "ההגדרות השתנו"}, ולכן תוצאת הקינון הקודמת בוטלה. קננו מחדש כדי לקבל תוצאה.`,
        },
      ]);
    }
    setResult(null);
  };

  /** Edit a row. Fields that only label the part keep the nesting result. */
  const update = (id: string, patch: Partial<PoolPart>): void => {
    setPool((list) => list.map((p) => (p.id === id ? { ...p, ...patch } : p)));
    const cosmetic = Object.keys(patch).every((k) => k === "orderRef" || k === "check" || k === "unitGuessed");
    // (Kit membership and the cosmetic lock change what the engine may do.)
    if (!cosmetic) staleResult("list");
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
            kitId: p.kit?.trim() || undefined,
            keepOrientation: p.keepOrientation || undefined,
          };
        }),
    [pool]
  );
  /** Kits as the run will see them: name, rows, copies. */
  const kitGroups = useMemo(() => {
    const out = new Map<string, { rows: number; copies: number }>();
    for (const p of pool) {
      const name = p.kit?.trim();
      if (!name || p.quantity <= 0) continue;
      const g = out.get(name) ?? { rows: 0, copies: 0 };
      g.rows++;
      g.copies += p.quantity;
      out.set(name, g);
    }
    return [...out.entries()].map(([name, g]) => ({ name, ...g }));
  }, [pool]);
  const start = useCallback(() => {
    if (handle.current) return;
    const parts = runParts();
    if (parts.length === 0) return;
    // The search leaves room for the growth the export scale will add.
    const runSettings: MjfNestSettings = scaleOn ? { ...settings, exportScale: scale } : settings;
    runMeta.current = { settings: runSettings, maxBuilds: scope === "next" ? 1 : undefined, materialId };
    setScaleBlock(null);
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
      { parts, machine, settings: runSettings, maxBuilds: scope === "next" ? 1 : undefined },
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
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `scale` is derived from extras and materialId
  }, [runParts, settings, scope, materialId, extras]);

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

  // --- Manual editing (F-09) -----------------------------------------------
  const isDesktop = useIsDesktop();
  const enginePartsRef = useRef<() => NestPart[]>(() => []);
  const editor = useBuildEditor({
    parts: useCallback(() => enginePartsRef.current(), []),
    machine,
    settings,
    nameOf: useCallback(
      (partId: string) => pool.find((p) => p.id === partId)?.name ?? result?.nestedParts?.find((p) => p.id === partId)?.name ?? partId,
      [pool, result]
    ),
  });
  /** What the view draws: the draft while editing, the build otherwise. */
  const shownBuild = useMemo(() => (build ? expandKits(build, result?.kits) : null), [build, result]);
  const viewPlacements: Placement[] | null = editor.active ? editor.placements : (shownBuild?.placements ?? null);
  const editorSelected = editor.active ? editor.selected : null;

  const instances = useMemo<ViewerInstances[]>(() => {
    if (!viewPlacements) return [];
    // While editing, the selected part is blue and locked parts are dark.
    const groups = new Map<string, { partId: string; state: "plain" | "locked" | "selected"; list: number[] }>();
    viewPlacements.forEach((pl, i) => {
      const state = editorSelected !== null && editKey(pl) === editorSelected ? "selected" : pl.locked ? "locked" : "plain";
      const key = `${pl.partId}|${state}`;
      const g = groups.get(key) ?? { partId: pl.partId, state, list: [] };
      g.list.push(i);
      groups.set(key, g);
    });
    const out: ViewerInstances[] = [];
    // The whole view shares one triangle budget: a handful of copies are
    // drawn as they really look, thousands of copies are drawn coarser.
    const perCopy = Math.max(1500, Math.min(PREVIEW_TRIANGLES, Math.floor(SCENE_TRIANGLES / Math.max(1, viewPlacements.length))));
    // Isolating a kit shows its members.
    const isolated = isolate ? new Set([isolate, ...(result?.kits?.find((k) => k.kitId === isolate)?.contents.map((c) => c.partId) ?? [])]) : null;
    for (const [key, { partId, state, list }] of groups) {
      if (isolated && !isolated.has(partId)) continue;
      const part = pool.find((p) => p.id === partId);
      const composite = part ? null : result?.nestedParts?.find((p) => p.id === partId);
      if (!part && !composite) continue;
      const matrices = new Float32Array(list.length * 16);
      list.forEach((pi, n) => placementMatrix(viewPlacements[pi].rotation, viewPlacements[pi].translationMm, matrices, n * 16));
      out.push({
        key,
        mesh: detailOf(part ? derive(part).mesh : (composite as NestPart).mesh, perCopy),
        color: state === "selected" ? "#2563eb" : state === "locked" ? "#334155" : colorOf(partId),
        matrices,
      });
    }
    return out;
  }, [viewPlacements, editorSelected, pool, result, isolate, colorOf]);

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
        for (const box of [...(result.cages ?? []).map((c) => ({ id: c.cageId, contents: c.contents })), ...(result.kits ?? []).map((k) => ({ id: k.kitId, contents: k.contents }))]) {
          if (b.placements.some((pl) => pl.partId === box.id)) n += box.contents.find((c) => c.partId === p.id)?.count ?? 0;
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
  /** Every part an exported build can refer to: the rows, and the cage composites. */
  const nestParts = (): NestPart[] => {
    const rows: NestPart[] = pool.map((p) => {
      const d = derive(p);
      return {
        id: p.id, name: p.name, mesh: d.mesh, quantity: p.quantity, mandatory: p.mandatory, priority: p.priority,
        orientation: p.orientation, volumeMm3: d.volumeMm3, orderRef: p.orderRef || undefined, kitId: p.kit?.trim() || undefined,
      };
    });
    const known = new Set(rows.map((p) => p.id));
    return [...rows, ...(result?.nestedParts ?? []).filter((p) => !known.has(p.id))];
  };

  // The parts exactly as the engine had them for the result on screen.
  const engineParts = useCallback((): NestPart[] => result?.nestedParts ?? runParts(), [result, runParts]);
  useEffect(() => {
    enginePartsRef.current = engineParts;
  }, [engineParts]);

  /** Put an edited build into the result; removed parts go back to the queue. */
  const applyEdit = (edited: BuildResult, removed: { partId: string; instance: number }[], reasonHe: string): void => {
    if (!result) return;
    const unplaced = result.unplaced.map((u) => ({ ...u }));
    let gone = 0;
    for (const r of removed) {
      const cage = result.cages?.find((c) => c.cageId === r.partId);
      const kit = result.kits?.find((k) => k.kitId === r.partId);
      const inside = cage?.contents ?? kit?.contents ?? [{ partId: r.partId, count: 1 }];
      for (const c of inside) {
        gone += c.count;
        const entry = unplaced.find((u) => u.partId === c.partId);
        if (entry) entry.count += c.count;
        else unplaced.push({ partId: c.partId, count: c.count, reason: "nextBuild", reasonHe });
      }
    }
    setResult({ ...result, builds: result.builds.map((b) => (b.index === edited.index ? edited : b)), placed: result.placed - gone, unplaced });
    // An edited build is a different build: it has not been exported.
    setExported((list) => list.filter((i) => i !== edited.index));
    setExportAnyway(false);
  };

  const [listBusy, setListBusy] = useState(false);
  const lockParts = (partId: string, locked: boolean): void => {
    if (!result || !build) return;
    const next = { ...build, placements: build.placements.map((pl) => (pl.partId === partId ? { ...pl, locked: locked || undefined } : pl)) };
    setResult({ ...result, builds: result.builds.map((b) => (b.index === build.index ? next : b)) });
  };
  const editFromList = async (edit: { mode: "remove"; remove: { partId: string; instance: number }[] } | { mode: "renest" }): Promise<void> => {
    if (!result || !build || listBusy) return;
    setListBusy(true);
    try {
      const r = await runMjfJob("nestEdit", { parts: engineParts(), machine, settings: runMeta.current?.settings ?? settings, build, edit }).promise;
      applyEdit(r.build, r.removed, edit.mode === "remove" ? "הוסר מהעוגה ביד; ממתין לעוגה הבאה" : "לא נמצא לו מקום סביב החלקים הנעולים; ממתין לעוגה הבאה");
      const locked = build.placements.filter((pl) => pl.locked).length;
      setMessages([
        edit.mode === "remove"
          ? { tone: "info", text: `${pluralHe(r.removed.length, "חלק אחד הוסר מהעוגה וחזר", "חלקים הוסרו מהעוגה וחזרו")} לתור.` }
          : r.removed.length === 0
            ? { tone: "info", text: `${build.placements.length - locked} חלקים שובצו מחדש סביב ${locked === 1 ? "חלק נעול אחד" : `${locked} נעולים`}.` }
            : { tone: "warn", text: `${build.placements.length - locked - r.removed.length} מתוך ${build.placements.length - locked} שובצו מחדש. ${r.removed.length} חזרו לתור: אין להם מקום סביב החלקים הנעולים.` },
      ]);
    } catch (err) {
      setMessages([{ tone: "error", text: `העדכון נכשל: ${err instanceof Error ? err.message : "שגיאה לא צפויה"}` }]);
    } finally {
      setListBusy(false);
    }
  };
  const editStartRef = useRef<HTMLButtonElement>(null);
  const saveEdit = async (): Promise<void> => {
    const saved = await editor.save();
    if (!saved) return;
    applyEdit(saved.build, saved.removed, "הוסר מהעוגה בעריכה ידנית; ממתין לעוגה הבאה");
    editor.close();
    setMessages([{ tone: "info", text: `השינויים נשמרו. העוגה ${saved.build.index + 1} סומנה ״נערכה ידנית״${saved.removed.length > 0 ? `, ${saved.removed.length === 1 ? "וחלק אחד חזר" : `ו-${saved.removed.length} חלקים חזרו`} לתור` : ""}.` }]);
    setTimeout(() => editStartRef.current?.focus(), 0);
  };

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
                  ? `${pluralHe(r.removed.length, "חלק אחד הוצא מהעוגה וחזר", "חלקים הוצאו מהעוגה וחזרו")} לתור. לא נשארו חלקים לכודים.`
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
    <DebugPanel note={debugNote} onCopy={() => void copyDebug()} onDownload={() => void downloadDebug()} />
  ) : null;


  const effectiveJob = jobName.trim() || defaultJobName(materialId);
  /** The builds as they are written: kit blocks taken apart, then scaled. */
  const exportedBuild = (index: number): BuildResult => {
    if (!result) throw new Error("no result");
    return scaleBuild(expandKits(result.builds[index], result.kits), scale);
  };
  const orderLines = useMemo(() => (result ? orderCompleteness(pool.map((p) => ({ id: p.id, name: p.name, quantity: p.quantity, orderRef: p.orderRef })), result) : []), [pool, result]);
  const labels = extras.labels;
  const copyIds = useMemo(() => {
    if (!result || !labels.enabled) return null;
    const rows: NestPart[] = pool.map((p) => ({ id: p.id, name: p.name, mesh: p.rawMesh, quantity: p.quantity, mandatory: false, priority: 3, orientation: "free" as const, orderRef: p.orderRef || undefined }));
    const known = new Set(rows.map((p) => p.id));
    return assignCopyIds(result.builds.map((b) => expandKits(b, result.kits)), [...rows, ...(result.nestedParts ?? []).filter((p) => !known.has(p.id))], { pattern: labels.pattern, start: labels.start });
  }, [result, pool, labels]);

  const reportFor = (index: number): string => {
    if (!result) return "";
    const parts = nestParts();
    return buildReportHtml(exportedBuild(index), {
      title: "דף עוגה",
      jobName: effectiveJob,
      parts,
      machine,
      material,
      settings,
      rates,
      result,
      dateHe: new Date().toLocaleString("he-IL", { dateStyle: "short", timeStyle: "short" }),
      colorOf,
      thumbnailOf: (partId) => {
        const part = pool.find((p) => p.id === partId);
        return part ? renderThumbnail(derive(part).preview, 48, colorOf(partId)) : null;
      },
      orderedOf: (partId) => pool.find((p) => p.id === partId)?.quantity ?? 1,
      extraReportSections: [
        scaleSection(scale, material.nameHe),
        kitsSection(result.builds[index], result.kits, nameOf),
        ordersSection(orderLines.filter((l) => l.builds.includes(index + 1) || l.missing > 0)),
        copyIds ? copyIdsSection(copyIds, index, parts, pool.some((p) => p.labelField)) : "",
        geometryChangesSection(
          pool
            .filter((p) => p.geometryApproval && result.builds[index].placements.some((pl) => pl.partId === p.id))
            .map((p) => ({ name: p.name, note: p.geometryApproval as string }))
        ),
      ].filter(Boolean),
    });
  };

  const exportBuilds = async (indices: number[]): Promise<void> => {
    if (!result) return;
    setExporting(true);
    try {
      const parts = nestParts();
      // After scaling, parts stand closer: nothing is written unless the
      // scaled builds still keep their spacing, the chamber and the zones.
      if (scaleOn) {
        const byId = new Map(pool.map((p) => [p.id, p]));
        for (const index of indices) {
          const check = checkScaledBuild(exportedBuild(index), parts, machine, settings, (part) => {
            const row = byId.get(part.id);
            const thick = typeof row?.check === "object" ? row.check.maxSectionMm : (part.maxThicknessMm ?? 0);
            return thick > settings.massiveThicknessMm ? settings.massiveSpacingMm : settings.spacingMm;
          });
          if (!check.ok) {
            const v = check.violations[0];
            setScaleBlock(
              v
                ? `אחרי הכיול שני חלקים בעוגה ${index + 1} קרובים מ-${settings.spacingMm} מ״מ (${v.distanceMm.toFixed(1)} מ״מ). קננו מחדש, או אפסו את הכיול.`
                : check.outOfChamber.length > 0
                  ? `אחרי הכיול חלק בעוגה ${index + 1} יוצא מהתא. קננו מחדש, או אפסו את הכיול.`
                  : `אחרי הכיול חלק בעוגה ${index + 1} חודר לאזור אסור. קננו מחדש, או אפסו את הכיול.`
            );
            return;
          }
        }
      }
      const engraved: { index: number; marked: number }[] = [];
      for (const index of indices) {
        const id = buildId(effectiveJob, index);
        // Each copy's identifier is engraved where part preparation reserved
        // a field for it. The field is in the part's own coordinates, so the
        // label goes on before the copy is moved to its place.
        const fields = new Map(pool.flatMap((p) => (p.labelField ? [[p.id, p.labelField] as const] : [])));
        // The hook runs once per carrier (flat 3MF, STL); a copy counts once.
        const markedIds = new Set<string>();
        const perInstanceMesh =
          copyIds && fields.size > 0
            ? labelHook(
                copyIds,
                index,
                (_placed, text, part, placement) => {
                  const field = fields.get(part.id);
                  if (!field) return null;
                  try {
                    return placeMesh(applyLabel(part.mesh, field, text), placement);
                  } catch {
                    return null;
                  }
                },
                (row, ok) => {
                  if (ok) markedIds.add(row.id);
                }
              )
            : undefined;
        const blob = await buildNestPackage(exportedBuild(index), parts, {
          title: id,
          filePrefix: id,
          ...carriers,
          reportHtml: reportFor(index),
          perInstanceMesh,
        });
        if (perInstanceMesh) engraved.push({ index, marked: markedIds.size });
        downloadBlob(blob, `mjf-${id}.zip`);
        await new Promise((r) => setTimeout(r, 150));
      }
      setExported((list) => [...new Set([...list, ...indices])]);
      if (engraved.length > 0) {
        const total = engraved.reduce((s, e) => s + e.marked, 0);
        setMessages([
          {
            tone: "info",
            text: `מזהה הוטבע על ${HE.copies(total)} (בקובץ השטוח ובקובצי ה-STL; בקובץ ה-3MF המשותף כל העותקים חולקים רשת אחת ולכן אינם מסומנים). חלק בלי שדה תווית, או שהמזהה ארוך מהשדה שלו, מופיע בטבלת המזהים בדף העוגה בלבד.`,
          },
        ]);
      }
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
        const cage = result.cages?.find((c) => c.cageId === pl.partId) ?? result.kits?.find((k) => k.kitId === pl.partId);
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
    staleResult("settings");
    needsRequeue.current = true;
    setPool((list) => list.map((p) => ({ ...p, check: "pending" as const })));
  };

  // --- Steps ---------------------------------------------------------------
  const hasParts = included.length > 0;
  const hasBuilds = !!result && !running && result.builds.length > 0;
  const steps: StepDef[] = [
    // While a build is being edited by hand the stepper is locked: the draft
    // is saved or dropped first.
    { id: "parts", labelHe: "חלקים", enabled: !running && !editor.active, done: hasParts },
    { id: "settings", labelHe: "הגדרות", enabled: hasParts && !running && !editor.active, done: !!result },
    { id: "run", labelHe: "קינון", enabled: running, done: !!result && !running },
    { id: "result", labelHe: "תוצאה", enabled: !!result && !running, done: !!result && !running },
    { id: "export", labelHe: "ייצוא", enabled: hasBuilds && !editor.active, done: exported.length > 0 },
  ];

  const set = <K extends keyof MjfNestSettings>(key: K, value: MjfNestSettings[K]): void => {
    setSettings((s) => ({ ...s, [key]: value }));
    // A threshold that only moves a warning leaves the builds as they are.
    // The fused-area threshold is such a threshold unless it is enforced.
    const warningOnly = WARNING_ONLY_SETTINGS.has(key) || (key === "heatAreaWarnPct" && !settings.heatEnforce);
    if (!warningOnly) staleResult("settings");
  };

  // --- Settings templates (F-17a) -------------------------------------------
  const templateBase = activeTemplate === null ? DEFAULT_NEST_SETTINGS : templates.find((t) => t.name === activeTemplate)?.settings;
  const templateModified = useMemo(
    () => JSON.stringify(sanitizeNestSettings(templateBase)) !== JSON.stringify(sanitizeNestSettings(settings)),
    [templateBase, settings]
  );
  const saveTemplate = async (name: string, overwrite: boolean): Promise<string | null> => {
    if (!overwrite && templates.some((t) => t.name === name)) return "כבר יש תבנית בשם הזה. בחרו שם אחר או עדכנו אותה.";
    // The calibration belongs to the material, not to a kind of job.
    const next = [...templates.filter((t) => t.name !== name), { name, settings: sanitizeNestSettings(settings) }].sort((a, b) => a.name.localeCompare(b.name, "he"));
    if (!(await storeSet(NEST_TEMPLATES_KEY, { templates: next }))) return "התבנית לא נשמרה: האחסון במכשיר מלא.";
    setTemplates(next);
    setActiveTemplate(name);
    return null;
  };
  const templatesBar = (
    <TemplatesBar
      templates={templates}
      active={activeTemplate}
      modified={templateModified}
      onPick={(name) => {
        const picked = name === null ? DEFAULT_NEST_SETTINGS : templates.find((t) => t.name === name)?.settings;
        setActiveTemplate(name);
        setSettings(sanitizeNestSettings(picked));
        staleResult("settings");
      }}
      onSave={saveTemplate}
      onDelete={(name) => {
        const next = templates.filter((t) => t.name !== name);
        setTemplates(next);
        setActiveTemplate(null);
        void storeSet(NEST_TEMPLATES_KEY, { templates: next });
      }}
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
  const previewCard = previewPart ? (
    <PartPreviewCard part={previewPart} colorIndex={pool.indexOf(previewPart)} partDensityGCm3={material.partDensityGCm3} />
  ) : null;

  // The same preview on a narrow screen, where there is no pointer to hover
  // with and no room to keep it open: a sheet, opened from a part's picture.
  const inspectPart = step === "parts" ? (pool.find((p) => p.id === inspectId) ?? null) : null;
  const previewSheet = inspectPart ? (
    <PartPreviewSheet
      part={inspectPart}
      colorIndex={pool.indexOf(inspectPart)}
      partDensityGCm3={material.partDensityGCm3}
      onClose={() => setInspectId(null)}
      onOpenInPrep={() => void openInPrep(inspectPart)}
    />
  ) : null;


  let panel: React.ReactNode;
  if (step === "parts") {
    panel = (
      <div className="flex flex-col gap-3">
        <DropZone
          titleHe={pool.length === 0 ? "גררו לכאן קובצי STL או STEP" : "＋ הוסף קבצים"}
          hintHe="אפשר לגרור הרבה קבצים יחד, לכל מקום במסך, ואפשר לצרף רשימת כמויות ב-CSV."
          multiple
          accept={`${PART_FILE_ACCEPT},.csv,text/csv`}
          compact={pool.length > 0}
          onFiles={(f) => void addFiles(f)}
          testId="nest-file-input"
        />
        <StepImportPanel screen="nest" onFiles={(f) => void addFiles(f)} />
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
      <SettingsPanel
        notes={notes}
        settings={settings}
        onSet={set}
        scope={scope}
        onScopeChange={(value) => {
          setScope(value);
          staleResult("settings");
        }}
        preflight={{ includedCount: included.length, unchecked, pending, blocking, unconfirmed, tinyCount: tiny.length, kits: kitGroups }}
        onExcludeBlocking={() => {
          setUndoPool(pool);
          const ids = new Set(blocking.map((p) => p.id));
          setPool((list) => list.map((p) => (ids.has(p.id) ? { ...p, quantity: 0 } : p)));
          staleResult("list");
        }}
        onBackToParts={() => setStep("parts")}
        hasParts={hasParts}
        running={running}
        onStart={start}
        onResetDefaults={() => {
          setSettings(DEFAULT_NEST_SETTINGS);
          setActiveTemplate(null);
          staleResult("settings");
        }}
        templatesBar={templatesBar}
        onZonesToggle={setZonesOpen}
        advancedExtra={<ScaleSection factors={scale} materialId={materialId} materialNameHe={material.nameHe} onChange={setScale} />}
      />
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
  } else if (step === "result" && result && editor.active && isDesktop) {
    panel = (
      <EditPanel
        editor={editor}
        buildNumber={activeBuild + 1}
        nameOf={nameOf}
        colorOf={colorOf}
        onSave={() => void saveEdit()}
        onExit={() => {
          editor.close();
          setTimeout(() => editStartRef.current?.focus(), 0);
        }}
      />
    );
  } else if (step === "result" && result) {
    panel = (
      <ResultPanel
        result={result}
        build={build}
        activeBuild={activeBuild}
        onSelectBuild={(i) => {
          setActiveBuild(i);
          setClip(null);
          setIsolate(null);
        }}
        nameOf={nameOf}
        lateUrgent={lateUrgent}
        notes={notes}
        interlock={{ editing, removalCount: interlockRemoval.length, onFix: (mode) => void fixInterlocks(mode) }}
        plan={plan}
        formatMoney={money}
        onToExport={() => setStep("export")}
        onToSettings={() => setStep("settings")}
        debugPanel={debugPanel}
        unplacedAction={(u) => {
          const row = pool.find((p) => p.id === u.partId);
          if (u.reason === "orientation" && row?.keepOrientation) {
            return (
              <button type="button" className="ms-2 font-bold underline max-lg:min-h-11" data-testid={`nest-unlock-${u.partId}`} onClick={() => update(u.partId, { keepOrientation: false })}>
                שחרר נעילה לחלק הזה
              </button>
            );
          }
          if (u.reason === "heat") {
            return (
              <button type="button" className="ms-2 font-bold underline max-lg:min-h-11" data-testid={`nest-heat-reorient-${u.partId}`} onClick={() => update(u.partId, { orientation: "upright" })}>
                שנה כיוון לעומד
              </button>
            );
          }
          return null;
        }}
        editControls={
          build && isDesktop ? (
            <div className="flex flex-col gap-1">
              <button
                ref={editStartRef}
                type="button"
                data-testid="nest-edit-start"
                disabled={editor.busy !== null || listBusy}
                onClick={() => void editor.start(build)}
                className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:text-slate-300"
              >
                עריכה ידנית
              </button>
              {editor.busy && <JobProgress fraction={0.3} labelHe={editor.busy} />}
              {editor.note && !editor.active && <Notice tone={editor.note.tone}>{editor.note.text}</Notice>}
              {build.manuallyEdited && <p className="text-xs text-slate-500" data-testid="nest-edited-flag">העוגה נערכה ידנית.</p>}
            </div>
          ) : build?.manuallyEdited ? (
            <p className="text-xs text-slate-500" data-testid="nest-edited-flag">העוגה נערכה ידנית.</p>
          ) : null
        }
      >
        {build && quantities && (
          <BuildDetails
            build={build}
            quantities={quantities}
            settings={settings}
            clip={clip}
            onClipChange={setClip}
            isolate={isolate}
            onIsolateChange={setIsolate}
            contents={contents}
            colorOf={colorOf}
            nameOf={nameOf}
            tagsOf={(partId) => {
              const kit = result.kits?.find((k) => k.kitId === partId);
              const cage = result.cages?.find((c) => c.cageId === partId);
              const diagonal = build.placements.filter((pl) => pl.partId === partId && pl.diagonal).length;
              return (
                <>
                  {kit && (
                    <span className="flex-none rounded-full border border-violet-300 bg-violet-50 px-1.5 text-xs text-violet-800" data-testid="nest-contents-kit" title={kit.contents.map((c) => `${c.count}× ${nameOf(c.partId)}`).join(", ")}>
                      ערכה · {kit.contents.reduce((n, c) => n + c.count, 0)} חלקים
                    </span>
                  )}
                  {cage?.cageVolumeMm3 !== undefined && (
                    <span className="flex-none text-xs text-slate-500" dir="ltr" data-testid="nest-contents-cage">
                      {(cage.cageVolumeMm3 / 1000).toFixed(1)} סמ״ק
                    </span>
                  )}
                  {diagonal > 0 && (
                    <span className="flex-none rounded-full border border-amber-300 bg-amber-50 px-1.5 text-xs text-amber-800" data-testid="nest-contents-diagonal">
                      באלכסון
                    </span>
                  )}
                </>
              );
            }}
            partActions={{
              busy: listBusy,
              lockedOf: (partId) => build.placements.filter((pl) => pl.partId === partId && pl.locked).length,
              onLock: lockParts,
              onRemove: (partId) => void editFromList({ mode: "remove", remove: build.placements.filter((pl) => pl.partId === partId).map((pl) => ({ partId: pl.partId, instance: pl.instance })) }),
              onRenest: () => void editFromList({ mode: "renest" }),
              lockedTotal: build.placements.filter((pl) => pl.locked).length,
              desktop: isDesktop,
            }}
          />
        )}
      </ResultPanel>
    );
  } else if (step === "export" && result) {
    const nothing = !carriers.instanced3mf && !carriers.flat3mf && !carriers.stlZip;
    const copies = result.builds.reduce((s, b) => s + b.placements.length, 0);
    panel = (
      <ExportPanel
        notes={notes}
        result={result}
        activeBuild={activeBuild}
        jobName={jobName}
        jobNamePlaceholder={defaultJobName(materialId)}
        onJobNameChange={setJobName}
        targetPicker={
          <TargetPicker
            target={target}
            carriers={carriers}
            copies={copies}
            onPickTarget={(id, next) => {
              setTarget(id);
              setCarriers(next);
            }}
            onToggleCarrier={(key, included) => {
              setCarriers((c) => ({ ...c, [key]: included }));
              setTarget("custom");
            }}
          />
        }
        ratesCard={<RatesCard rates={rates} onChange={setRates} />}
        nothing={nothing}
        exportAnyway={exportAnyway}
        onExportAnywayChange={setExportAnyway}
        exporting={exporting}
        onExport={(indices) => void exportBuilds(indices)}
        onOpenReport={() => {
          const url = URL.createObjectURL(new Blob([reportFor(activeBuild)], { type: "text/html" }));
          window.open(url, "_blank", "noopener");
          setTimeout(() => URL.revokeObjectURL(url), 60_000);
        }}
        exportedCount={exported.length}
        onRemoveExported={removeExported}
        beforeTargets={<OrdersCard lines={orderLines} onToResult={() => setStep("result")} />}
        afterRates={
          <LabelsCard
            labels={labels}
            onChange={(next) => setExtras((e) => ({ ...e, labels: next }))}
            sampleHe={copyIds ? sampleIdsHe(copyIds) : ""}
            copies={copies}
            notesHe={copyIds?.notesHe ?? []}
          />
        }
        blocked={scaleBlock !== null}
        aboveExport={
          <>
            {scaleOn && (
              <Notice tone="warn" testId="nest-export-scale">
                כיול פעיל ל-{material.nameHe}: <span dir="ltr">{scaleTextHe(scale)}</span>. כל חלק מוגדל סביב מרכזו; המרווחים נבדקים מחדש לפני הכתיבה. {SCALE_WARNING_HE}
              </Notice>
            )}
            {scaleBlock && (
              <Notice tone="error" testId="nest-export-guard-scale">
                הקבצים לא נכתבו. {scaleBlock}{" "}
                <button type="button" className="font-bold underline max-lg:min-h-11" data-testid="nest-scale-renest" onClick={start}>
                  קנן מחדש
                </button>{" "}
                ·{" "}
                <button type="button" className="font-bold underline max-lg:min-h-11" data-testid="nest-scale-clear" onClick={() => setScale([1, 1, 1])}>
                  אפס את הכיול
                </button>
              </Notice>
            )}
          </>
        }
      />
    );
  } else {
    panel = <Notice tone="info">בחרו שלב מהסרגל העליון.</Notice>;
  }

  // --- Main area -----------------------------------------------------------
  // While the zones are being edited the chamber takes the table's place,
  // so every number typed is seen at once.
  const zonesPreview = step === "settings" && zonesOpen;
  const hasZones = settings.zones.length > 0 || settings.marginsPerWall;
  const showTable = (step === "parts" || step === "settings") && !zonesPreview;
  const view = showTable ? (
    <NestPartsTable
      pool={pool}
      locked={running}
      tinyBelowMm={settings.cageMaxPartMm}
      onUpdate={update}
      onUnitChange={(part, unit) => {
        update(part.id, { unit, unitGuessed: false, check: "pending" });
        staleResult("list");
        queueCheck({ ...part, unit });
      }}
      onConfirmUnits={(ids) => setPool((list) => list.map((p) => (ids.includes(p.id) ? { ...p, unitGuessed: false } : p)))}
      onRemove={(id) => {
        setUndoPool(pool);
        setPool((list) => list.filter((q) => q.id !== id));
        staleResult("list");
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
        staleResult("list");
      }}
    />
  ) : (
    <MjfViewer
      chamberMm={machine.buildVolumeMm}
      instances={zonesPreview ? [] : instances}
      clipHeightMm={zonesPreview ? null : clip}
      frame="chamber"
      frameKey="chamber"
      overlay={hasZones || zonesPreview ? <ZonesOverlay shown={showZones} onToggle={setShowZones} /> : undefined}
    >
      {(hasZones || zonesPreview) && showZones && <ZonesScene settings={settings} />}
      {!editor.active && build && (result?.kits?.length ?? 0) > 0 && (
        <KitsScene placements={build.placements.filter((pl) => result?.kits?.some((k) => k.kitId === pl.partId))} />
      )}
      {editor.active && editor.frame && isDesktop && step === "result" && (
        <EditScene
          frame={editor.frame}
          records={editor.records}
          selected={editor.selected}
          pending={editor.pending}
          busy={editor.busy !== null}
          onSelect={editor.select}
          onTryMove={editor.tryMove}
          onDrop={() => void editor.confirm()}
        />
      )}
    </MjfViewer>
  );

  const summary = build ? (
    <>
      <Kpi labelHe="עוגה" value={`${activeBuild + 1} מתוך ${result?.builds.length ?? 1}`} />
      <Kpi labelHe="חלקים" value={String(build.placements.length)} testId="kpi-parts" />
      <Kpi labelHe="צפיפות" value={`${build.densityPct.toFixed(1)}%`} testId="kpi-density" tone={build.densityPct > settings.warnDensityPct ? "warn" : undefined} />
      <Kpi labelHe="גובה" value={`${build.heightMm.toFixed(0)} מ״מ`} testId="kpi-height" />
      <Kpi labelHe="הפרות מרחק" value={String(build.spacingViolations.length)} testId="kpi-violations" tone={build.spacingViolations.length ? "error" : "ok"} />
      {build.heat && <Kpi labelHe="שכבה עמוסה" value={`${build.heat.peakPct.toFixed(0)}%`} testId="kpi-peak-layer" tone={build.heat.peakPct > settings.heatAreaWarnPct ? "warn" : undefined} />}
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