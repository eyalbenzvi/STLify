/**
 * Main-thread side of the STEP worker: start a worker for one file, relay
 * its progress, and terminate it whatever the outcome.
 *
 * There is no in-process fallback. Running OpenCascade on the main thread
 * would freeze the page for the whole conversion; where workers are missing
 * the import reports that the converter is unavailable.
 */

import { STEP_COMPONENT, StepImportError, stepFailure, type StepConversion, type StepImportSettings } from "./step";
import type { StepStage, StepWorkerReply, StepWorkerRequest } from "./stepWorker";

export interface StepConvertHandle {
  promise: Promise<StepConversion>;
  /** Stop now: the worker is terminated and the promise rejects with a "cancelled" StepImportError. */
  cancel: () => void;
}

export function convertStepInWorker(
  fileName: string,
  bytes: ArrayBuffer,
  settings: StepImportSettings,
  onProgress: (stage: StepStage, fraction: number) => void
): StepConvertHandle {
  if (typeof Worker === "undefined" || typeof window === "undefined") {
    return { promise: Promise.reject(stepFailure("component", fileName, undefined, settings)), cancel: () => {} };
  }
  let worker: Worker;
  try {
    worker = new Worker(new URL("./stepWorker.ts", import.meta.url), { type: "module" });
  } catch {
    return { promise: Promise.reject(stepFailure("component", fileName, undefined, settings)), cancel: () => {} };
  }
  let settle: { resolve: (c: StepConversion) => void; reject: (e: unknown) => void } | null = null;
  let stage: StepStage = "component";
  const finish = (act: (s: NonNullable<typeof settle>) => void): void => {
    if (!settle) return;
    const s = settle;
    settle = null;
    // Terminating is the point: it is what returns the kernel's memory.
    worker.terminate();
    act(s);
  };
  const promise = new Promise<StepConversion>((resolve, reject) => {
    settle = { resolve, reject };
  });
  worker.onmessage = (event: MessageEvent<StepWorkerReply>) => {
    const m = event.data;
    if (m.type === "progress") {
      stage = m.stage;
      onProgress(m.stage, m.fraction);
    } else if (m.type === "result") finish((s) => s.resolve(m.conversion));
    else finish((s) => s.reject(new StepImportError(m.kind, m.messageHe)));
  };
  // The worker script failing to load is "component"; dying later is the conversion running out of memory.
  worker.onerror = (event) => {
    event.preventDefault?.();
    finish((s) => s.reject(stepFailure(stage === "component" ? "component" : "crashed", fileName, undefined, settings)));
  };
  const request: StepWorkerRequest = {
    fileName,
    bytes,
    settings,
    assetBase: new URL(STEP_COMPONENT.directory, window.location.href).href,
  };
  worker.postMessage(request, [bytes]);
  return {
    promise,
    cancel: () => finish((s) => s.reject(stepFailure("cancelled", fileName, undefined, settings))),
  };
}
