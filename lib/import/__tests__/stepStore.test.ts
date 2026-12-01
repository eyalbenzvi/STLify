import { beforeEach, describe, expect, it } from "vitest";
import { STEP_IMPORT_DEFAULTS, StepImportError, stepFailure, type StepConversion, type StepImportSettings } from "../step";
import type { StepConvertHandle } from "../stepClient";
import { cancelStepImport, getStepState, importStepFile, resetStepStoreForTests, setStepQuality, subscribeStepState, takeStepRetryFiles } from "../stepStore";

function conversion(settings: StepImportSettings, heavy = false): StepConversion {
  return {
    mesh: { positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), indices: new Uint32Array([0, 1, 2]) },
    triangleCount: 1,
    bodyCount: 1,
    openEdgeCount: 0,
    fileUnit: "mm",
    unitDeclared: true,
    chordMm: settings.chordMm,
    angleDeg: settings.angleDeg,
    heavy,
    notices: [],
  };
}

const stepFile = (name: string, body = "ISO-10303-21;"): File => new File([body], name);

interface Call {
  fileName: string;
  settings: StepImportSettings;
  resolve: (c: StepConversion) => void;
  reject: (e: unknown) => void;
  progress: (stage: "component" | "convert" | "check", fraction: number) => void;
}

describe("STEP store", () => {
  let calls: Call[];
  beforeEach(() => {
    calls = [];
    resetStepStoreForTests((fileName, _bytes, settings, onProgress): StepConvertHandle => {
      let reject!: (e: unknown) => void;
      let resolve!: (c: StepConversion) => void;
      const promise = new Promise<StepConversion>((res, rej) => {
        resolve = res;
        reject = rej;
      });
      calls.push({ fileName, settings, resolve, reject, progress: onProgress });
      return { promise, cancel: () => reject(stepFailure("cancelled", fileName)) };
    });
  });
  const started = async (count: number): Promise<void> => {
    for (let i = 0; i < 50 && calls.length < count; i++) await new Promise((r) => setTimeout(r, 0));
    expect(calls.length).toBe(count);
  };

  it("converts with the current settings, one file at a time, and reports progress", async () => {
    setStepQuality({ chordMm: 0.05, angleDeg: 20 });
    const seen: string[] = [];
    const stop = subscribeStepState(() => {
      const job = getStepState().job;
      if (job && seen[seen.length - 1] !== job.labelHe) seen.push(job.labelHe);
    });
    const first = importStepFile(stepFile("a.step"));
    const second = importStepFile(stepFile("b.stp"));
    await started(1);
    expect(calls[0].settings).toMatchObject({ chordMm: 0.05, angleDeg: 20, warnTriangles: STEP_IMPORT_DEFAULTS.warnTriangles });
    calls[0].progress("component", 0.5);
    expect(getStepState().job?.fraction).toBeCloseTo(0.2, 6);
    calls[0].progress("convert", 0);
    calls[0].resolve(conversion(calls[0].settings));
    expect((await first).chordMm).toBe(0.05);
    await started(2);
    expect(calls[1].fileName).toBe("b.stp");
    calls[1].resolve(conversion(calls[1].settings));
    await second;
    stop();
    expect(getStepState().job).toBeNull();
    expect(getStepState().results.map((r) => r.fileName)).toEqual(["a.step", "b.stp"]);
    expect(seen[0]).toContain("טוען את רכיב ה-STEP (כ-7.7MB, פעם אחת)");
    expect(seen.some((l) => l.includes("ממיר לרשת") && l.includes("a.step"))).toBe(true);
  });

  it("cancel rejects the running import and leaves nothing behind", async () => {
    const run = importStepFile(stepFile("slow.step"));
    await started(1);
    cancelStepImport();
    const err = await run.catch((e: unknown) => e);
    expect(err).toBeInstanceOf(StepImportError);
    expect((err as StepImportError).kind).toBe("cancelled");
    expect(getStepState()).toMatchObject({ job: null, results: [], retryFiles: [] });
  });

  it("keeps the files for 'try again' when the converter did not load", async () => {
    const file = stepFile("offline.step");
    const run = importStepFile(file);
    await started(1);
    calls[0].reject(stepFailure("component", "offline.step"));
    expect(((await run.catch((e: unknown) => e)) as StepImportError).messageHe).toContain("רכיב ה-STEP לא נטען");
    expect(getStepState().retryFiles).toEqual([file]);
    expect(takeStepRetryFiles()).toEqual([file]);
    expect(getStepState().retryFiles).toEqual([]);
  });

  it("refuses an empty or oversized file before starting a worker", async () => {
    const empty = (await importStepFile(stepFile("empty.step", "")).catch((e: unknown) => e)) as StepImportError;
    expect(empty.kind).toBe("unreadable");
    const big = stepFile("big.step");
    Object.defineProperty(big, "size", { value: STEP_IMPORT_DEFAULTS.maxFileBytes + 1 });
    expect(((await importStepFile(big).catch((e: unknown) => e)) as StepImportError).kind).toBe("tooLarge");
    expect(calls).toHaveLength(0);
  });

  it("clamps the quality settings", () => {
    setStepQuality({ chordMm: 9, angleDeg: -4 });
    expect(getStepState()).toMatchObject({ chordMm: 0.2, angleDeg: 2 });
  });
});
