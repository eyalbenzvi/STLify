/**
 * Main-thread client for the MJF worker, with an in-process fallback for
 * environments without module workers (SSR, vitest).
 */

import { executeMjfJob, MjfJobCancelled, type MjfJobMap, type MjfJobName } from "./jobs";
import type { MjfWorkerInbound, MjfWorkerOutbound } from "./worker";

export interface MjfJobHandle<T> {
  promise: Promise<T>;
  /** Abandon the job; the promise rejects with MjfJobCancelled. */
  cancel: () => void;
  /** Ask the job to finish with its best result so far (nesting). */
  stop: () => void;
}

export interface MjfRunOptions {
  onProgress?: (fraction: number, labelHe: string) => void;
  onPartial?: (value: unknown) => void;
}

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: unknown) => void;
  options: MjfRunOptions;
}

let worker: Worker | null = null;
let workerBroken = false;
let nextId = 1;
const pending = new Map<number, Pending>();

function getWorker(): Worker | null {
  if (workerBroken) return null;
  if (worker) return worker;
  if (typeof Worker === "undefined" || typeof window === "undefined") {
    workerBroken = true;
    return null;
  }
  try {
    worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
    worker.onmessage = (event: MessageEvent<MjfWorkerOutbound>) => {
      const m = event.data;
      const job = pending.get(m.id);
      if (!job) return;
      if (m.type === "progress") job.options.onProgress?.(m.fraction, m.labelHe);
      else if (m.type === "partial") job.options.onPartial?.(m.value);
      else {
        pending.delete(m.id);
        if (m.type === "result") job.resolve(m.result);
        else if (m.type === "cancelled") job.reject(new MjfJobCancelled());
        else job.reject(new Error(m.messageHe));
      }
    };
    worker.onerror = () => {
      // A worker that fails to load takes every pending job with it.
      for (const [, job] of pending) job.reject(new Error("תהליך הרקע נכשל. נסו לרענן את הדף."));
      pending.clear();
      worker = null;
      workerBroken = true;
    };
    return worker;
  } catch {
    workerBroken = true;
    return null;
  }
}

export function runMjfJob<N extends MjfJobName>(
  name: N,
  input: MjfJobMap[N]["input"],
  options: MjfRunOptions = {}
): MjfJobHandle<MjfJobMap[N]["output"]> {
  const w = getWorker();
  if (w) {
    const id = nextId++;
    const promise = new Promise<MjfJobMap[N]["output"]>((resolve, reject) => {
      pending.set(id, { resolve: resolve as (v: unknown) => void, reject, options });
    });
    const send = (m: MjfWorkerInbound): void => w.postMessage(m);
    send({ type: "run", id, name, input });
    return {
      promise,
      // Abandoned HERE, at once: most jobs are one long synchronous
      // calculation that cannot hear the message, and their result would
      // otherwise arrive after "cancel" and be applied to the part anyway.
      // The worker is still told, so a job that does listen stops early.
      cancel: () => {
        send({ type: "cancel", id });
        const job = pending.get(id);
        if (!job) return;
        pending.delete(id);
        job.reject(new MjfJobCancelled());
      },
      stop: () => send({ type: "stop", id }),
    };
  }
  let cancelled = false;
  let stopRequested = false;
  const promise = executeMjfJob(name, input, {
    onProgress: (f, l) => {
      if (!cancelled) options.onProgress?.(f, l);
    },
    onPartial: (v) => {
      if (!cancelled) options.onPartial?.(v);
    },
    isCancelled: () => cancelled,
    isStopRequested: () => stopRequested,
    checkpoint: () => new Promise((resolve) => setTimeout(resolve, 0)),
  }).then((result) => {
    // A cancelled job never delivers a result, whether or not it noticed.
    if (cancelled) throw new MjfJobCancelled();
    return result;
  });
  return {
    promise,
    cancel: () => {
      cancelled = true;
    },
    stop: () => {
      stopRequested = true;
    },
  };
}

export { MjfJobCancelled };
