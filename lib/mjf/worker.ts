/**
 * Web Worker for the MJF modules. One request per job id; answered by
 * progress and partial messages, then exactly one of result / error /
 * cancelled. See jobs.ts for why this is not the editor's geometry worker.
 */

import { executeMjfJob, MjfJobCancelled, type MjfJobName } from "./jobs";

export type MjfWorkerInbound =
  | { type: "run"; id: number; name: MjfJobName; input: unknown }
  | { type: "cancel"; id: number }
  | { type: "stop"; id: number };

export type MjfWorkerOutbound =
  | { type: "progress"; id: number; fraction: number; labelHe: string }
  | { type: "partial"; id: number; value: unknown }
  | { type: "result"; id: number; result: unknown }
  | { type: "error"; id: number; messageHe: string }
  | { type: "cancelled"; id: number };

const cancelled = new Set<number>();
const stopped = new Set<number>();
const post = (m: MjfWorkerOutbound): void => (self as unknown as Worker).postMessage(m);

self.onmessage = async (event: MessageEvent<MjfWorkerInbound>) => {
  const message = event.data;
  if (message.type === "cancel") {
    cancelled.add(message.id);
    return;
  }
  if (message.type === "stop") {
    stopped.add(message.id);
    return;
  }
  const { id, name, input } = message;
  let lastProgress = 0;
  try {
    const result = await executeMjfJob(name, input as never, {
      onProgress: (fraction, labelHe) => {
        // Throttle: a tight loop must not flood the main thread.
        const now = Date.now();
        if (now - lastProgress < 60 && fraction < 1) return;
        lastProgress = now;
        post({ type: "progress", id, fraction, labelHe });
      },
      onPartial: (value) => post({ type: "partial", id, value }),
      isCancelled: () => cancelled.has(id),
      isStopRequested: () => stopped.has(id),
      checkpoint: () => new Promise((resolve) => setTimeout(resolve, 0)),
    });
    post({ type: "result", id, result });
  } catch (err) {
    if (err instanceof MjfJobCancelled || cancelled.has(id) || (err instanceof Error && err.name === "FeaCancelledError")) {
      post({ type: "cancelled", id });
    } else {
      post({ type: "error", id, messageHe: err instanceof Error ? err.message : "שגיאה לא צפויה" });
    }
  } finally {
    cancelled.delete(id);
    stopped.delete(id);
  }
};
