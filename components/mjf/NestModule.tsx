"use client";

/**
 * Module 2 — build nesting (docs/MJF-PLAN.md §5 and §8א).
 *
 * One route, five steps: parts → settings → nesting → result → export. The
 * parts table is the centre of the module; every per-part decision is made
 * in its row. Nothing here needs to be touched to get a first build: the
 * defaults work, and the advanced settings stay folded away.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { downloadBlob } from "@/lib/export/download";
import { StlImportError } from "@/lib/import/stl";
import { runMjfJob, MjfJobCancelled, type MjfJobHandle } from "@/lib/mjf/client";
import { buildQuantities } from "@/lib/mjf/cost";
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
import { buildNestPackage } from "@/lib/nesting/exportBuild";
import { buildReportHtml, partColor } from "@/lib/nesting/report";
import type { NestPart, NestResult } from "@/lib/nesting/types";
import { loadStlFile, normalizePartName, parseQuantityCsv } from "@/lib/parts/intake";
import { NEST_POOL_KEY, PREP_HANDOFF_KEY, PREP_RETURN_KEY, storeDelete, storeGet, storeSet } from "@/lib/parts/poolStore";
import { MjfViewer, type ViewerInstances } from "./MjfViewer";
import { NestPartsTable, PartThumb } from "./NestPartsTable";
import { derive, dims, newId, proxyOf, type PoolPart } from "./nestPool";
import {
  DropZone,
  JobProgress,
  Kpi,
  ModuleShell,
  Notice,
  NumberInput,
  PrimaryButton,
  SecondaryButton,
  type StepDef,
} from "./ModuleShell";

type StepId = "parts" | "settings" | "run" | "result" | "export";

const machine = getMjfMachine("hpJetFusion5620");

/** Column-major 4×4 from a row-major 3×3 rotation and a translation. */
function placementMatrix(r: number[], t: [number, number, number], out: Float32Array, offset: number): void {
  out.set([r[0], r[3], r[6], 0, r[1], r[4], r[7], 0, r[2], r[5], r[8], 0, t[0], t[1], t[2], 1], offset);
}

function AreaChart({ area, stepMm, chamberArea }: { area: Float32Array; stepMm: number; chamberArea: number }) {
  let max = 0;
  for (const v of area) if (v > max) max = v;
  if (max <= 0) return null;
  const w = 340, h = 70;
  const pts = Array.from(area, (v, i) => `${((i / Math.max(1, area.length - 1)) * w).toFixed(1)},${(h - (v / max) * h).toFixed(1)}`);
  return (
    <figure className="m-0">
      <svg viewBox={`0 0 ${w} ${h}`} width="100%" role="img" aria-label="שטח חתך מותך לפי גובה">
        <polygon points={`0,${h} ${pts.join(" ")} ${w},${h}`} fill="#bfdbfe" stroke="#2563eb" strokeWidth="1" />
      </svg>
      <figcaption className="text-xs text-slate-500">
        שטח חתך מותך לפי גובה (0 עד {(area.length * stepMm).toFixed(0)} מ״מ). שיא: {((max / chamberArea) * 100).toFixed(1)}% משטח התא.
      </figcaption>
    </figure>
  );
}

export function NestModule() {
  const [step, setStep] = useState<StepId>("parts");
  const [pool, setPool] = useState<PoolPart[]>([]);
  const [settings, setSettings] = useState<MjfNestSettings>(DEFAULT_NEST_SETTINGS);
  const [rates, setRates] = useState<MjfCostRates>(EMPTY_COST_RATES);
  const [materialId, setMaterialId] = useState("pa12");
  const [messages, setMessages] = useState<{ tone: "error" | "warn" | "info"; text: string }[]>([]);
  const [loading, setLoading] = useState<{ done: number; total: number } | null>(null);
  const [job, setJob] = useState<{ fraction: number; labelHe: string } | null>(null);
  const [result, setResult] = useState<NestResult | null>(null);
  const [activeBuild, setActiveBuild] = useState(0);
  const [clip, setClip] = useState<number | null>(null);
  const [restored, setRestored] = useState(false);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [carriers, setCarriers] = useState({ instanced3mf: true, flat3mf: true, stlZip: true });
  const handle = useRef<MjfJobHandle<NestResult> | null>(null);
  const material = getMjfMaterial(materialId);

  // --- Persistence ---------------------------------------------------------
  useEffect(() => {
    let alive = true;
    void storeGet<{ pool: PoolPart[]; settings: MjfNestSettings; settingsVersion?: number; rates: MjfCostRates; materialId: string }>(NEST_POOL_KEY).then((saved) => {
      if (!alive) return;
      if (saved?.pool?.length) {
        setPool(saved.pool);
        // Lists saved before the density cap was lifted carry the old 15%
        // default, which is exactly what made a full-looking pool split in
        // two. Only that one value is reset; everything else is kept.
        const kept = { ...DEFAULT_NEST_SETTINGS, ...saved.settings };
        if (!saved.settingsVersion) kept.maxDensityPct = DEFAULT_NEST_SETTINGS.maxDensityPct;
        setSettings(kept);
        setRates({ ...EMPTY_COST_RATES, ...saved.rates });
        if (saved.materialId) setMaterialId(saved.materialId);
        setMessages([{ tone: "info", text: `שוחזרו ${saved.pool.length} חלקים מהפעם הקודמת. הרשימה נשמרת במכשיר הזה בלבד.` }]);
      }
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
      else void storeSet(NEST_POOL_KEY, { pool, settings, settingsVersion: 2, rates, materialId });
    }, 600);
    return () => clearTimeout(timer);
  }, [pool, settings, rates, materialId, restored]);

  // --- Intake --------------------------------------------------------------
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
          setPool((list) =>
            list.map((p) =>
              p.id === part.id
                ? { ...p, check: { errors: report.errorCount, warns: report.warnCount, maxSectionMm: report.maxSectionMm } }
                : p
            )
          );
        } catch {
          setPool((list) => list.map((p) => (p.id === part.id ? { ...p, check: "failed" } : p)));
        }
      });
    },
    [materialId]
  );

  const addFiles = useCallback(
    async (files: File[]) => {
      const stl = files.filter((f) => /\.stl$/i.test(f.name));
      const csv = files.filter((f) => /\.csv$/i.test(f.name));
      const notes: { tone: "error" | "warn" | "info"; text: string }[] = [];
      const skipped = files.length - stl.length - csv.length;
      if (skipped > 0) notes.push({ tone: "warn", text: `${skipped} קבצים דולגו: נתמכים כאן קובצי STL ורשימת כמויות ב-CSV.` });
      const added: PoolPart[] = [];
      setLoading({ done: 0, total: stl.length });
      for (let i = 0; i < stl.length; i++) {
        try {
          const loaded = await loadStlFile(stl[i]);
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
            orderRef: "",
            check: "pending",
          });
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
      const guessed = added.filter((p) => p.unitGuessed);
      if (guessed.length > 0) {
        notes.push({
          tone: "warn",
          text: `${guessed.length} חלקים נראו קטנים מאוד והומרו אוטומטית למילימטרים. בדקו את היחידות בשורות המסומנות בכתום.`,
        });
      }
      setPool((list) => [...list, ...added]);
      for (const p of added) queueCheck(p);
      for (const file of csv) {
        const rows = parseQuantityCsv(await file.text());
        let matched = 0;
        setPool((list) =>
          list.map((p) => {
            const row = rows.find((r) => normalizePartName(r.name) === normalizePartName(p.name));
            if (!row) return p;
            matched++;
            return {
              ...p,
              quantity: row.quantity,
              priority: row.priority ?? p.priority,
              mandatory: row.mandatory ?? p.mandatory,
              orderRef: row.orderRef ?? p.orderRef,
            };
          })
        );
        notes.push({
          tone: matched === rows.length ? "info" : "warn",
          text: `${file.name}: עודכנו ${matched} מתוך ${rows.length} שורות. שורה מתאימה לחלק לפי שם הקובץ.`,
        });
      }
      setMessages(notes);
      setResult(null);
    },
    [queueCheck]
  );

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

  const update = (id: string, patch: Partial<PoolPart>): void => {
    setPool((list) => list.map((p) => (p.id === id ? { ...p, ...patch } : p)));
    setResult(null);
  };

  // --- Run -----------------------------------------------------------------
  const totals = useMemo(() => {
    let copies = 0, volume = 0;
    for (const p of pool) {
      copies += p.quantity;
      volume += derive(p).volumeMm3 * p.quantity;
    }
    const chamber = machine.buildVolumeMm.x * machine.buildVolumeMm.y * machine.buildVolumeMm.z;
    return { copies, volume, minBuilds: Math.max(1, Math.ceil(volume / (chamber * (settings.maxDensityPct / 100)))) };
  }, [pool, settings.maxDensityPct]);

  const start = useCallback(() => {
    const parts: NestPart[] = pool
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
      });
    if (parts.length === 0) return;
    setStep("run");
    setResult(null);
    setActiveBuild(0);
    setClip(null);
    setJob({ fraction: 0, labelHe: "מכין את החלקים" });
    const h = runMjfJob(
      "nest",
      { parts, machine, settings },
      {
        onProgress: (fraction, labelHe) => setJob({ fraction, labelHe }),
        onPartial: (value) => setResult(value as NestResult),
      }
    );
    handle.current = h;
    h.promise
      .then((r) => {
        setResult(r);
        setMessages(r.notesHe.map((text) => ({ tone: "info" as const, text })));
        setStep("result");
      })
      .catch((err) => {
        if (!(err instanceof MjfJobCancelled)) {
          setMessages([{ tone: "error", text: `הקינון נכשל: ${err instanceof Error ? err.message : "שגיאה לא צפויה"}` }]);
        }
        setStep("settings");
      })
      .finally(() => {
        handle.current = null;
        setJob(null);
      });
  }, [pool, settings]);

  // --- Viewer --------------------------------------------------------------
  const build = result?.builds[Math.min(activeBuild, (result?.builds.length ?? 1) - 1)] ?? null;
  const colorIndex = useMemo(() => new Map(pool.map((p, i) => [p.id, i])), [pool]);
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
      const part = pool.find((p) => p.id === partId);
      const composite = part ? null : result?.nestedParts?.find((p) => p.id === partId);
      if (!part && !composite) continue;
      const matrices = new Float32Array(list.length * 16);
      list.forEach((pi, n) => placementMatrix(build.placements[pi].rotation, build.placements[pi].translationMm, matrices, n * 16));
      out.push({
        key: partId,
        mesh: part ? derive(part).display : proxyOf((composite as NestPart).mesh),
        // Cages are drawn in a neutral grey so the parts keep their colours.
        color: part ? partColor(colorIndex.get(partId) ?? 0) : "#64748b",
        matrices,
      });
    }
    return out;
  }, [build, pool, colorIndex, result]);

  const quantities = build ? buildQuantities(build.fusedVolumeMm3, build.heightMm, machine, material) : null;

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

  const reportFor = (index: number): string => {
      if (!result) return "";
      return buildReportHtml(result.builds[index], {
        title: "תכנון עוגות",
        parts: nestParts(),
        machine,
        material,
        settings,
        rates,
        result,
        dateHe: new Date().toLocaleDateString("he-IL"),
      });
    };

  const exportBuilds = async (indices: number[]): Promise<void> => {
      if (!result) return;
      setExporting(true);
      try {
        const parts = nestParts();
        for (const index of indices) {
          const blob = await buildNestPackage(result.builds[index], parts, {
            title: `build ${index + 1}`,
            ...carriers,
            reportHtml: reportFor(index),
          });
          downloadBlob(blob, `mjf-build-${String(index + 1).padStart(2, "0")}.zip`);
          await new Promise((r) => setTimeout(r, 150));
        }
      } catch (err) {
        setMessages([{ tone: "error", text: `הייצוא נכשל: ${err instanceof Error ? err.message : "שגיאה לא צפויה"}. נסו לייצא עוגה אחת בכל פעם, או בלי קובצי ה-STL.` }]);
      } finally {
        setExporting(false);
      }
    };

  const openInPrep = async (p: PoolPart): Promise<void> => {
    // Save the list NOW (the periodic save may not have run yet), so the
    // part that comes back finds the row it belongs to.
    await storeSet(NEST_POOL_KEY, { pool, settings, settingsVersion: 2, rates, materialId });
    const ok = await storeSet(PREP_HANDOFF_KEY, { name: p.name, rawMesh: p.rawMesh, unit: p.unit, partId: p.id });
    if (ok) window.location.href = "/mjf-prep?handoff=1";
    else setMessages([{ tone: "error", text: "לא ניתן להעביר את החלק למודול הכנת החלק (האחסון המקומי חסום). טענו את הקובץ שם ישירות." }]);
  };

  // --- Steps ---------------------------------------------------------------
  const hasParts = pool.some((p) => p.quantity > 0);
  const steps: StepDef[] = [
    { id: "parts", labelHe: "חלקים", enabled: true, done: hasParts },
    { id: "settings", labelHe: "הגדרות", enabled: hasParts, done: !!result },
    { id: "run", labelHe: "קינון", enabled: !!job, done: !!result && !job },
    { id: "result", labelHe: "תוצאה", enabled: !!result && !job, done: !!result && !job },
    { id: "export", labelHe: "ייצוא", enabled: !!result && !job && (result?.builds.length ?? 0) > 0, done: false },
  ];

  const set = <K extends keyof MjfNestSettings>(key: K, value: MjfNestSettings[K]): void => {
    setSettings((s) => ({ ...s, [key]: value }));
    setResult(null);
  };
  const rate = (key: keyof MjfCostRates, labelHe: string) => (
    <label className="flex flex-col gap-1 text-sm">
      <span className="text-slate-600">{labelHe}</span>
      <input
        type="number"
        dir="ltr"
        min={0}
        placeholder="לא הוזן"
        className="w-28 rounded-md border border-slate-300 px-2 py-1.5 text-sm"
        value={(rates[key] as number | null) ?? ""}
        onChange={(e) => setRates((r) => ({ ...r, [key]: e.target.value === "" ? null : Math.max(0, Number(e.target.value)) }))}
      />
    </label>
  );

  // The part under the pointer in the table, shown large: a 56 px thumbnail
  // identifies a part, it does not let you inspect one.
  const previewPart = pool.find((p) => p.id === previewId) ?? pool[0] ?? null;
  const previewCard = previewPart
    ? (() => {
        const d = derive(previewPart);
        return (
          <section className="rounded-lg border border-slate-200 p-3" data-testid="nest-preview" aria-label="תצוגה מקדימה של החלק">
            <div className="flex justify-center rounded-md bg-slate-50">
              <PartThumb part={previewPart} colorIndex={pool.indexOf(previewPart)} size={220} />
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

  let panel: React.ReactNode;
  if (step === "parts") {
    panel = (
      <div className="flex flex-col gap-3">
        <DropZone
          titleHe="גררו לכאן קובצי STL"
          hintHe="אפשר לגרור הרבה קבצים יחד, ואפשר לצרף רשימת כמויות ב-CSV (שם קובץ, כמות)."
          multiple
          onFiles={(f) => void addFiles(f)}
          testId="nest-file-input"
        />
        {loading && <JobProgress fraction={loading.done / Math.max(1, loading.total)} labelHe={`קורא קבצים (${loading.done}/${loading.total})`} />}
        {messages.map((m, i) => (
          <Notice key={i} tone={m.tone} testId={`nest-message-${m.tone}`}>
            {m.text}
          </Notice>
        ))}
        {pool.length === 0 ? (
          <Notice tone="info">עדיין אין חלקים. אחרי הטעינה תוכלו לקבוע לכל חלק כמות, עדיפות וכיוון הדפסה.</Notice>
        ) : (
          <>
            <p className="text-xs text-slate-500">
              {pool.length} חלקים שונים, {totals.copies} עותקים. הטבלה המלאה מוצגת משמאל.
            </p>
            <PrimaryButton onClick={() => setStep("settings")} disabled={!hasParts} testId="nest-to-settings">
              המשך להגדרות
            </PrimaryButton>
            <SecondaryButton
              onClick={() => {
                setPool([]);
                setResult(null);
                setMessages([]);
              }}
              testId="nest-clear"
            >
              נקה את כל הרשימה
            </SecondaryButton>
            {previewCard}
          </>
        )}
      </div>
    );
  } else if (step === "settings") {
    panel = (
      <div className="flex flex-col gap-4">
        <div className="grid grid-cols-2 gap-3">
          <NumberInput labelHe="מרחק בין חלקים" unitHe="מ״מ" value={settings.spacingMm} min={1} max={30} step={0.5} onChange={(v) => set("spacingMm", v)} testId="nest-spacing" />
          <NumberInput labelHe="שוליים מהדפנות" unitHe="מ״מ" value={settings.marginSideMm} min={0} max={50} onChange={(v) => set("marginSideMm", v)} />
          <NumberInput labelHe="צפיפות מרבית" unitHe="%" value={settings.maxDensityPct} min={1} max={100} onChange={(v) => set("maxDensityPct", v)} hintHe="100 = בלי תקרה: ממלאים עד שנגמר המקום" testId="nest-density" />
          <NumberInput labelHe="זמן לשיפור" unitHe="שניות" value={settings.timeBudgetSec} min={0} max={900} step={10} onChange={(v) => set("timeBudgetSec", v)} hintHe="אפשר לעצור בכל רגע" testId="nest-budget" />
        </div>
        <p className="text-xs leading-relaxed text-slate-500">
          {settings.maxDensityPct >= 100
            ? "כל עוגה תמולא עד שלא ייכנס בה חלק נוסף. אם הצפיפות תעלה על " + settings.warnDensityPct + "% תוצג אזהרת איכות."
            : `כל עוגה תיסגר ב-${settings.maxDensityPct}% צפיפות גם אם נשאר בה מקום. לפי הנפח הכולל יידרשו לפחות ${totals.minBuilds} עוגות.`}
        </p>
        <PrimaryButton onClick={start} disabled={!hasParts} testId="nest-start">
          התחל קינון
        </PrimaryButton>
        <details className="rounded-md border border-slate-200 p-3">
          <summary className="cursor-pointer text-sm font-bold text-slate-700">הגדרות מתקדמות</summary>
          <div className="mt-3 grid grid-cols-2 gap-3">
            <NumberInput labelHe="שוליים מהתחתית" unitHe="מ״מ" value={settings.marginBottomMm} min={0} max={50} onChange={(v) => set("marginBottomMm", v)} />
            <NumberInput labelHe="שוליים מלמעלה" unitHe="מ״מ" value={settings.marginTopMm} min={0} max={50} onChange={(v) => set("marginTopMm", v)} />
            <NumberInput labelHe="גובה בנייה מרבי" unitHe="מ״מ" value={settings.maxBuildHeightMm} min={0} max={machine.buildVolumeMm.z} step={10} onChange={(v) => set("maxBuildHeightMm", v)} hintHe="0 = כל גובה התא" />
            <NumberInput labelHe="מרחק לחלקים מסיביים" unitHe="מ״מ" value={settings.massiveSpacingMm} min={1} max={40} onChange={(v) => set("massiveSpacingMm", v)} hintHe={`חלק שעוביו מעל ${settings.massiveThicknessMm} מ״מ`} />
            <NumberInput labelHe="דיוק החיפוש" unitHe="מ״מ" value={settings.voxelMm} min={1} max={6} step={0.5} onChange={(v) => set("voxelMm", v)} hintHe="קטן יותר = צפוף יותר ואיטי יותר" />
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-slate-600">כיוונים לחלק חופשי</span>
              <select className="rounded-md border border-slate-300 px-2 py-1.5 text-sm" value={settings.orientationSamples} onChange={(e) => set("orientationSamples", Number(e.target.value))}>
                <option value={6}>6 (מהיר)</option>
                <option value={12}>12</option>
                <option value={24}>24 (יסודי)</option>
              </select>
            </label>
          </div>
          <label className="mt-3 flex items-center gap-2 text-sm">
            <input type="checkbox" checked={settings.useCages} data-testid="nest-cages" onChange={(e) => set("useCages", e.target.checked)} />
            ארוז חלקים זעירים בכלובים, כדי שלא יאבדו בניקוי
          </label>
          {settings.useCages && (
            <div className="mt-2 grid grid-cols-2 gap-3">
              <NumberInput labelHe="חלק נחשב זעיר מתחת ל-" unitHe="מ״מ" value={settings.cageMaxPartMm} min={5} max={60} onChange={(v) => set("cageMaxPartMm", v)} />
              <NumberInput labelHe="גודל כלוב מרבי" unitHe="מ״מ" value={settings.cageInnerMm} min={20} max={200} step={5} onChange={(v) => set("cageInnerMm", v)} />
            </div>
          )}
          <label className="mt-3 flex items-center gap-2 text-sm">
            <input type="checkbox" checked={settings.allowNestingInside} onChange={(e) => set("allowNestingInside", e.target.checked)} />
            מותר למקם חלק בתוך חלל או חור של חלק אחר
          </label>
          <h3 className="mt-4 text-sm font-bold text-slate-700">מחירים (לא חובה)</h3>
          <p className="mb-2 text-xs text-slate-500">בלי מחירים הדוח מציג כמויות בלבד: גרם אבקה ושעות.</p>
          <div className="grid grid-cols-2 gap-3">
            {rate("powderPricePerKg", "מחיר אבקה לק״ג")}
            {rate("agentsCostPerBuild", "חומרי הזרקה לעוגה")}
            {rate("machineHourRate", "תעריף שעת מכונה")}
            {rate("laborCostPerBuild", "עבודה לעוגה")}
            <NumberInput labelHe="מרווח" unitHe="%" value={rates.marginPct} min={0} max={500} onChange={(v) => setRates((r) => ({ ...r, marginPct: v }))} />
          </div>
          <div className="mt-3">
            <SecondaryButton onClick={() => setSettings(DEFAULT_NEST_SETTINGS)}>החזר ברירות מחדל</SecondaryButton>
          </div>
        </details>
      </div>
    );
  } else if (step === "run") {
    panel = (
      <div className="flex flex-col gap-3">
        {job && (
          <JobProgress fraction={job.fraction} labelHe={job.labelHe} onCancel={() => handle.current?.stop()} cancelLabelHe="עצור והשתמש בתוצאה הנוכחית" />
        )}
        <Notice tone="info">
          העוגה מתמלאת בתצוגה תוך כדי החישוב. התוצאה הטובה ביותר עד כה נשמרת, ואפשר לעצור בכל רגע.
        </Notice>
        {result && (
          <p className="text-sm text-slate-600" data-testid="nest-live">
            עד כה שובצו {result.builds.reduce((s, b) => s + b.placements.length, 0)} מתוך {result.requested} עותקים.
          </p>
        )}
        <SecondaryButton onClick={() => handle.current?.cancel()} testId="nest-cancel">
          בטל וחזור להגדרות
        </SecondaryButton>
      </div>
    );
  } else if (step === "result" && result) {
    const anyViolation = result.builds.some((b) => b.spacingViolations.length > 0);
    panel = (
      <div className="flex flex-col gap-3">
        {result.builds.length === 0 ? (
          <Notice tone="error" testId="nest-empty">אף חלק לא שובץ. בדקו את הסיבות בטבלה למטה ואת הגדרות השוליים והצפיפות.</Notice>
        ) : (
          <Notice tone={result.placed === result.requested ? "ok" : "warn"} testId="nest-summary">
            שובצו {result.placed} מתוך {result.requested} עותקים ב-{result.builds.length} עוגות
            ({(result.elapsedMs / 1000).toFixed(0)} שניות).
          </Notice>
        )}
        {messages.map((m, i) => (
          <Notice key={i} tone={m.tone} testId={`nest-note-${m.tone}`}>
            {m.text}
          </Notice>
        ))}
        {build && build.interlocked.length > 0 && (
          <Notice tone="error" testId="nest-interlocked">
            {build.interlocked.length} חלקים בעוגה הזו לכודים בתוך חלק אחר או שלובים בו, ולא ניתן יהיה להפריד אותם אחרי ההדפסה. בטלו את ״מותר למקם חלק בתוך חלל״ בהגדרות המתקדמות וקננו מחדש.
          </Notice>
        )}
        {anyViolation && <Notice tone="error">נמצאו חלקים קרובים מהמרחק המינימלי. אל תייצאו את העוגה לפני בדיקה.</Notice>}
        {result.builds.length > 1 && (
          <div role="tablist" aria-label="עוגות" className="flex flex-wrap gap-1">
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
                }}
                className={`rounded-md px-3 py-1.5 text-sm ${i === activeBuild ? "bg-slate-800 text-white" : "bg-slate-100 text-slate-700 hover:bg-slate-200"}`}
              >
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
                נפח החלקים ({(build.fusedVolumeMm3 / 1e6).toFixed(2)} ליטר) חלקי נפח התא המלא (
                {((machine.buildVolumeMm.x * machine.buildVolumeMm.y * machine.buildVolumeMm.z) / 1e6).toFixed(1)} ליטר).
              </p>
              {build.densityPct > settings.warnDensityPct && (
                <p className="mt-1 text-xs text-amber-800">מעל {settings.warnDensityPct}% איכות החלקים עלולה להיפגע. ודאו שזה מתאים לחומר ולמכונה.</p>
              )}
            </div>
            {build.closedBy && (
              <Notice tone="info" testId="nest-closed-by">
                {build.closedBy === "density"
                  ? `העוגה הזו נסגרה בגלל תקרת הצפיפות שהוגדרה (${settings.maxDensityPct}%), ולא בגלל מקום. כדי למלא יותר, העלו את ״צפיפות מרבית״ בהגדרות.`
                  : "העוגה הזו נסגרה כי לא נמצא בה מקום לחלקים שנותרו, והם עברו לעוגה הבאה."}
              </Notice>
            )}
            <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
              <dt className="text-slate-500">זמן הדפסה (הערכה)</dt><dd>{quantities.printHours.toFixed(1)} שעות</dd>
              <dt className="text-slate-500">קירור (הערכה)</dt><dd>{quantities.coolingHours.toFixed(1)} שעות</dd>
              <dt className="text-slate-500">חומר מותך</dt><dd>{(quantities.fusedGrams / 1000).toFixed(2)} ק״ג</dd>
              <dt className="text-slate-500">אבקה טרייה נדרשת</dt><dd>{(quantities.freshPowderGrams / 1000).toFixed(2)} ק״ג</dd>
            </dl>
            <AreaChart area={build.layerAreaMm2} stepMm={build.layerStepMm} chamberArea={machine.buildVolumeMm.x * machine.buildVolumeMm.y} />
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-slate-600">חיתוך לפי גובה: {clip === null ? "כבוי" : `${clip.toFixed(0)} מ״מ`}</span>
              <input
                type="range"
                min={0}
                max={machine.buildVolumeMm.z}
                step={2}
                value={clip ?? machine.buildVolumeMm.z}
                data-testid="nest-clip"
                onChange={(e) => {
                  const v = Number(e.target.value);
                  setClip(v >= machine.buildVolumeMm.z ? null : v);
                }}
              />
            </label>
          </>
        )}
        {result.unplaced.length > 0 && (
          <div>
            <h3 className="mb-1 text-sm font-bold text-slate-700">לא שובצו</h3>
            <ul className="flex flex-col gap-1 text-sm" data-testid="nest-unplaced">
              {result.unplaced.map((u) => (
                <li key={u.partId} className="rounded border border-amber-200 bg-amber-50 px-2 py-1">
                  {pool.find((p) => p.id === u.partId)?.name ?? result.nestedParts?.find((p) => p.id === u.partId)?.name ?? u.partId} ×{u.count}: {u.reasonHe}
                </li>
              ))}
            </ul>
          </div>
        )}
        <PrimaryButton onClick={() => setStep("export")} disabled={result.builds.length === 0} testId="nest-to-export">
          המשך לייצוא
        </PrimaryButton>
        <SecondaryButton onClick={() => setStep("settings")}>שנה הגדרות וקנן מחדש</SecondaryButton>
      </div>
    );
  } else if (step === "export" && result) {
    panel = (
      <div className="flex flex-col gap-3">
        <p className="text-sm text-slate-600">כל עוגה יורדת כקובץ ZIP אחד עם הקבצים שנבחרו, קובץ מיקומים ודוח.</p>
        <fieldset className="flex flex-col gap-2 rounded-md border border-slate-200 p-3 text-sm">
          <legend className="px-1 text-slate-600">מה לכלול</legend>
          <label className="flex items-start gap-2">
            <input type="checkbox" className="mt-1" checked={carriers.instanced3mf} onChange={(e) => setCarriers((c) => ({ ...c, instanced3mf: e.target.checked }))} />
            <span>3MF עם מיקומים <span className="text-slate-500">(HP SmartStream 3D Build Manager, Magics)</span></span>
          </label>
          <label className="flex items-start gap-2">
            <input type="checkbox" className="mt-1" checked={carriers.flat3mf} onChange={(e) => setCarriers((c) => ({ ...c, flat3mf: e.target.checked }))} />
            <span>3MF שטוח <span className="text-slate-500">(אם הראשון נטען עם כל החלקים בנקודה אחת)</span></span>
          </label>
          <label className="flex items-start gap-2">
            <input type="checkbox" className="mt-1" checked={carriers.stlZip} onChange={(e) => setCarriers((c) => ({ ...c, stlZip: e.target.checked }))} />
            <span>STL לכל עותק, כבר במקומו <span className="text-slate-500">(עובד בכל תוכנה)</span></span>
          </label>
        </fieldset>
        <Notice tone="warn">
          לא נבדק אם תוכנת ההעמסה שלכם שומרת על המיקומים בקובץ מיובא. בעוגה הראשונה השוו את מה שנטען מול הדוח לפני ההדפסה.
        </Notice>
        <PrimaryButton onClick={() => void exportBuilds(result.builds.map((_, i) => i))} disabled={exporting} testId="nest-export-all">
          {exporting ? "מכין קבצים…" : result.builds.length > 1 ? `הורד את כל ${result.builds.length} העוגות` : "הורד את העוגה"}
        </PrimaryButton>
        {result.builds.length > 1 && (
          <SecondaryButton onClick={() => void exportBuilds([activeBuild])} disabled={exporting}>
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
          פתח את דוח עוגה {activeBuild + 1} (להדפסה או PDF)
        </SecondaryButton>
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
      onUpdate={update}
      onUnitChange={(part, unit) => {
        update(part.id, { unit, unitGuessed: false, check: "pending" });
        queueCheck({ ...part, unit });
      }}
      onRemove={(id) => {
        setPool((list) => list.filter((q) => q.id !== id));
        setResult(null);
      }}
      onOpenInPrep={(part) => void openInPrep(part)}
      onPreview={setPreviewId}
      previewId={previewPart?.id ?? null}
      onSetAllQuantities={(quantity) => {
        setPool((list) => list.map((q) => ({ ...q, quantity })));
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
      headerExtra={
        <label className="flex items-center gap-2 text-sm">
          <span className="text-slate-500">חומר</span>
          <select className="rounded-md border border-slate-300 px-2 py-1.5 text-sm" value={materialId} data-testid="material-select" onChange={(e) => setMaterialId(e.target.value)}>
            {MJF_MATERIALS.map((m) => (
              <option key={m.id} value={m.id}>{m.nameHe}</option>
            ))}
          </select>
        </label>
      }
      panel={panel}
      view={view}
      summary={summary}
    />
  );
}
