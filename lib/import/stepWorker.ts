/**
 * The STEP worker: one worker per conversion, terminated by the client as
 * soon as it has answered.
 *
 * It is not a job of the MJF worker on purpose. OpenCascade's WASM heap only
 * grows; a 200 MB assembly converted once would stay allocated for the rest
 * of the session inside a worker that also nests and checks parts. A worker
 * of its own gives the memory back, and makes "cancel" a real stop
 * (terminate) rather than a flag the kernel never looks at.
 *
 * The kernel is not bundled. Its loader script and its WASM binary are
 * fetched from /occt/ (copied there unchanged from the `occt-import-js`
 * package by scripts/copyOcctAssets.mjs), so the LGPL library stays a pair
 * of separate files that can be replaced without rebuilding the app, and a
 * page that never sees a STEP file never downloads them.
 */

import { buildStepConversion, occtParams, readStepFacts, STEP_COMPONENT, StepImportError, stepFailure, type OcctResult, type StepConversion, type StepFailureKind, type StepImportSettings } from "./step";

export type StepStage = "component" | "convert" | "check";

export interface StepWorkerRequest {
  fileName: string;
  bytes: ArrayBuffer;
  settings: StepImportSettings;
  /** Absolute URL of the directory holding the converter files. */
  assetBase: string;
}

export type StepWorkerReply =
  | { type: "progress"; stage: StepStage; fraction: number }
  | { type: "result"; conversion: StepConversion }
  | { type: "error"; kind: StepFailureKind; messageHe: string };

interface OcctModule {
  ReadStepFile: (content: Uint8Array, params: Record<string, string | number> | null) => OcctResult;
}
type OcctFactory = (overrides: Record<string, unknown>) => Promise<OcctModule>;

const scope = self as unknown as { postMessage: (message: StepWorkerReply, transfer?: Transferable[]) => void };
const post = (message: StepWorkerReply, transfer: Transferable[] = []): void => scope.postMessage(message, transfer);

/** Download with byte progress; the size is known in advance, compressed or not. */
async function download(url: string, expectedBytes: number, onFraction: (f: number) => void): Promise<Uint8Array> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  if (!response.body) return new Uint8Array(await response.arrayBuffer());
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    received += value.length;
    onFraction(Math.min(1, received / expectedBytes));
  }
  const all = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    all.set(chunk, offset);
    offset += chunk.length;
  }
  return all;
}

/** What the kernel printed while it failed: its own reason, for the message. */
function kernelReason(lines: string[]): string | undefined {
  const line = lines.find((l) => /ERR|Incorrect|Error/i.test(l)) ?? lines[0];
  if (!line) return undefined;
  return line.replace(/\*+/g, "").replace(/\s+/g, " ").trim().slice(0, 160) || undefined;
}

async function loadKernel(assetBase: string, log: string[]): Promise<OcctModule> {
  const [script, wasmBinary] = await Promise.all([
    fetch(assetBase + STEP_COMPONENT.script).then((r) => (r.ok ? r.text() : Promise.reject(new Error(`HTTP ${r.status}`)))),
    download(assetBase + STEP_COMPONENT.wasm, STEP_COMPONENT.wasmBytes, (f) => post({ type: "progress", stage: "component", fraction: f })),
  ]);
  // The loader is a classic script that defines `occtimportjs`; a module
  // worker has no importScripts, so it is evaluated as a function body. It is
  // our own file, from our own origin.
  const factory = new Function(`${script}\nreturn occtimportjs;`)() as OcctFactory;
  return factory({
    wasmBinary,
    locateFile: (path: string) => assetBase + path,
    print: (text: string) => log.push(String(text)),
    printErr: (text: string) => log.push(String(text)),
  });
}

self.onmessage = async (event: MessageEvent<StepWorkerRequest>) => {
  const { fileName, bytes, settings, assetBase } = event.data;
  const log: string[] = [];
  let kernel: OcctModule;
  try {
    post({ type: "progress", stage: "component", fraction: 0 });
    kernel = await loadKernel(assetBase, log);
  } catch {
    const failure = stepFailure("component", fileName, undefined, settings);
    post({ type: "error", kind: failure.kind, messageHe: failure.messageHe });
    return;
  }
  try {
    post({ type: "progress", stage: "convert", fraction: 0 });
    const content = new Uint8Array(bytes);
    // Latin-1 keeps every byte one character: the scan only looks at ASCII keywords.
    const facts = readStepFacts(new TextDecoder("latin1").decode(content));
    log.length = 0;
    const result = kernel.ReadStepFile(content, occtParams(settings));
    post({ type: "progress", stage: "check", fraction: 0 });
    const conversion = buildStepConversion(result, facts, fileName, settings, kernelReason(log));
    post({ type: "result", conversion }, [conversion.mesh.positions.buffer as ArrayBuffer, conversion.mesh.indices.buffer as ArrayBuffer]);
  } catch (err) {
    // A kernel abort (out of memory) lands here as a plain exception.
    const failure = err instanceof StepImportError ? err : stepFailure("crashed", fileName, undefined, settings);
    post({ type: "error", kind: failure.kind, messageHe: failure.messageHe });
  }
};
