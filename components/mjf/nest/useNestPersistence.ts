/**
 * Device-local persistence of the nesting module: what is restored on
 * arrival, and what is saved as the operator works.
 *
 * Stored separately, on purpose:
 *  - the part list (cleared for every new job),
 *  - the nesting settings (the shop's tuning, which clearing must not wipe),
 *  - material and prices, shared with the part-preparation module,
 *  - the last result, so a reload or a locked phone does not lose it.
 */

import { useEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from "react";
import { HE } from "@/lib/mjf/hebrew";
import { DEFAULT_NEST_SETTINGS, EMPTY_COST_RATES, type MjfCostRates, type MjfNestSettings } from "@/lib/mjf/profiles";
import type { NestResult } from "@/lib/nesting/types";
import {
  MJF_PREFS_KEY,
  NEST_CONFIG_KEY,
  NEST_POOL_KEY,
  NEST_RESULT_KEY,
  storeDelete,
  storeGet,
  storeSet,
} from "@/lib/parts/poolStore";
import type { PoolPart } from "../nestPool";
import { TARGETS, type Carriers, type ExportTarget, type Message, type PlanScope, type RunMeta, type SavedRun, type StepId } from "./shared";

type Setter<T> = Dispatch<SetStateAction<T>>;

export interface NestPersistenceOptions {
  // What is saved.
  pool: PoolPart[];
  settings: MjfNestSettings;
  target: ExportTarget;
  scope: PlanScope;
  materialId: string;
  rates: MjfCostRates;
  result: NestResult | null;
  /** A run is in progress: the result on screen is a snapshot of it. */
  running: boolean;
  jobName: string;
  exported: number[];
  /** Settings of the run the current result came from. */
  runMetaRef: RefObject<RunMeta | null>;
  // Where restored values go. All of them must be state setters (stable).
  setPool: Setter<PoolPart[]>;
  setMessages: Setter<Message[]>;
  setResult: Setter<NestResult | null>;
  setJobName: Setter<string>;
  setExported: Setter<number[]>;
  /** The raw step setter: restoring must not clear the restore notes. */
  setStep: Setter<StepId>;
  setSettings: Setter<MjfNestSettings>;
  setTarget: Setter<ExportTarget>;
  setCarriers: Setter<Carriers>;
  setScope: Setter<PlanScope>;
  setRates: Setter<MjfCostRates>;
  setMaterialId: Setter<string>;
}

export function useNestPersistence(options: NestPersistenceOptions): {
  /** The stored state has been read; nothing is saved before that. */
  restored: boolean;
  /** The part list could not be saved (quota, private mode). */
  saveFailed: boolean;
} {
  const { pool, settings, target, scope, materialId, rates, result, running, jobName, exported, runMetaRef } = options;
  const { setPool, setMessages, setResult, setJobName, setExported, setStep, setSettings, setTarget, setCarriers, setScope, setRates, setMaterialId } = options;
  const [restored, setRestored] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);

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
          runMetaRef.current = savedRun.run;
          setJobName(savedRun.jobName ?? "");
          setExported(savedRun.exported ?? []);
          setStep("result");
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
    // Every setter is a state setter: stable, so this still runs once.
  }, [runMetaRef, setPool, setMessages, setResult, setJobName, setExported, setStep, setSettings, setTarget, setCarriers, setScope, setRates, setMaterialId]);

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
      void storeSet(NEST_RESULT_KEY, { result, interrupted: running, run: runMetaRef.current, jobName, exported } satisfies SavedRun);
    };
    pendingSave.current = save;
    // Mid-run snapshots arrive often and are large; one every few seconds.
    const wait = running ? Math.max(0, 5000 - (Date.now() - lastResultSave.current)) : 500;
    const timer = setTimeout(save, wait);
    return () => clearTimeout(timer);
  }, [result, running, jobName, exported, restored, runMetaRef]);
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

  useEffect(() => {
    if (!restored) return;
    const timer = setTimeout(() => {
      void storeSet(NEST_CONFIG_KEY, { settings, target, scope });
      void storeSet(MJF_PREFS_KEY, { materialId, rates });
    }, 600);
    return () => clearTimeout(timer);
  }, [settings, target, scope, materialId, rates, restored]);

  return { restored, saveFailed };
}
