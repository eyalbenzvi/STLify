/**
 * What the screen needs to know about STEP imports: the tessellation
 * settings, the conversion in progress, and what the last conversions
 * produced. A small external store rather than component state, because the
 * import is started from the shared intake (lib/parts/intake.ts) while the
 * progress, the cancel button and the notices are drawn by StepImportPanel.
 *
 * Conversions run one at a time: each gets its own worker, and two kernels
 * side by side would double the memory for no gain.
 */

import {
  clampStepQuality,
  STEP_COMPONENT_MB,
  STEP_IMPORT_DEFAULTS,
  StepImportError,
  stepFailure,
  stepSummaryHe,
  type StepConversion,
  type StepImportSettings,
  type StepNotice,
} from "./step";
import { convertStepInWorker, type StepConvertHandle } from "./stepClient";
import type { StepStage } from "./stepWorker";

export interface StepJobState {
  fileName: string;
  labelHe: string;
  fraction: number;
}

export interface StepResultEntry {
  fileName: string;
  /** Kept so the same file can be converted again with other settings. */
  file: File;
  summaryHe: string;
  notices: StepNotice[];
  heavy: boolean;
  chordMm: number;
  angleDeg: number;
}

export interface StepUiState {
  chordMm: number;
  angleDeg: number;
  job: StepJobState | null;
  /** Files that could not be converted because the converter did not load; "try again" re-sends them. */
  retryFiles: File[];
  /** The conversions of the latest batch, oldest first. */
  results: StepResultEntry[];
}

type StepRunner = (
  fileName: string,
  bytes: ArrayBuffer,
  settings: StepImportSettings,
  onProgress: (stage: StepStage, fraction: number) => void
) => StepConvertHandle;

/** A new batch starts when a file arrives this long after the previous one finished, ms. */
const BATCH_GAP_MS = 1500;
/** How many result lines are kept on screen. */
const MAX_RESULTS = 8;

let state: StepUiState = {
  chordMm: STEP_IMPORT_DEFAULTS.chordMm,
  angleDeg: STEP_IMPORT_DEFAULTS.angleDeg,
  job: null,
  retryFiles: [],
  results: [],
};
const listeners = new Set<() => void>();
let runner: StepRunner = convertStepInWorker;
let queue: Promise<unknown> = Promise.resolve();
let cancelCurrent: (() => void) | null = null;
let lastFinishedAt = 0;

function update(patch: Partial<StepUiState>): void {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
}

export function subscribeStepState(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getStepState(): StepUiState {
  return state;
}

export function setStepQuality(quality: { chordMm?: number; angleDeg?: number }): void {
  update(clampStepQuality(quality.chordMm ?? state.chordMm, quality.angleDeg ?? state.angleDeg));
}

/** Stop the conversion that is running; its import rejects as cancelled. */
export function cancelStepImport(): void {
  cancelCurrent?.();
}

/** Hand the files that are waiting for the converter back to the caller, to be loaded again. */
export function takeStepRetryFiles(): File[] {
  const files = state.retryFiles;
  update({ retryFiles: [] });
  return files;
}

const STAGE: Record<StepStage, { labelHe: (name: string) => string; from: number; span: number }> = {
  component: { labelHe: () => `טוען את רכיב ה-STEP (כ-${STEP_COMPONENT_MB}MB, פעם אחת)`, from: 0, span: 0.4 },
  convert: { labelHe: (name) => `ממיר לרשת: ‎${name}`, from: 0.45, span: 0 },
  check: { labelHe: (name) => `בודק את הרשת: ‎${name}`, from: 0.9, span: 0 },
};

async function runOne(file: File): Promise<StepConversion> {
  const settings: StepImportSettings = { ...STEP_IMPORT_DEFAULTS, chordMm: state.chordMm, angleDeg: state.angleDeg };
  const startsBatch = Date.now() - lastFinishedAt > BATCH_GAP_MS;
  try {
    if (file.size > settings.maxFileBytes) throw stepFailure("tooLarge", file.name, undefined, settings);
    if (file.size === 0) throw stepFailure("unreadable", file.name, "empty file", settings);
    update({
      job: { fileName: file.name, labelHe: STAGE.component.labelHe(file.name), fraction: 0 },
      ...(startsBatch ? { results: [], retryFiles: [] } : {}),
    });
    const bytes = await file.arrayBuffer();
    const handle = runner(file.name, bytes, settings, (stage, fraction) => {
      const s = STAGE[stage];
      update({ job: { fileName: file.name, labelHe: s.labelHe(file.name), fraction: s.from + s.span * fraction } });
    });
    cancelCurrent = handle.cancel;
    const conversion = await handle.promise;
    const entry: StepResultEntry = {
      fileName: file.name,
      file,
      summaryHe: stepSummaryHe(file.name, conversion),
      notices: conversion.notices,
      heavy: conversion.heavy,
      chordMm: conversion.chordMm,
      angleDeg: conversion.angleDeg,
    };
    update({ results: [...state.results, entry].slice(-MAX_RESULTS) });
    return conversion;
  } catch (err) {
    if (err instanceof StepImportError && err.kind === "component") update({ retryFiles: [...state.retryFiles, file] });
    throw err;
  } finally {
    cancelCurrent = null;
    lastFinishedAt = Date.now();
    update({ job: null });
  }
}

/**
 * Convert one STEP file with the current settings. Rejects with a
 * StepImportError whose Hebrew message says what was wrong and what to do.
 */
export function importStepFile(file: File): Promise<StepConversion> {
  const run = queue.then(() => runOne(file));
  queue = run.catch(() => undefined);
  return run;
}

/** Tests only: replace the worker with a stand-in, and start from a clean state. */
export function resetStepStoreForTests(replacement?: StepRunner): void {
  runner = replacement ?? convertStepInWorker;
  queue = Promise.resolve();
  cancelCurrent = null;
  lastFinishedAt = 0;
  state = { chordMm: STEP_IMPORT_DEFAULTS.chordMm, angleDeg: STEP_IMPORT_DEFAULTS.angleDeg, job: null, retryFiles: [], results: [] };
}
