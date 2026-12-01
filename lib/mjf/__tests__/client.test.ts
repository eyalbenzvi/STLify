import { describe, expect, it } from "vitest";
import { boxMesh } from "@/lib/testing/meshFixtures";
import { MjfJobCancelled, runMjfJob } from "../client";
import { defaultDesignRulesFor } from "../profiles";

const input = { mesh: boxMesh(20, 20, 20), machineId: "hpJetFusion5620", materialId: "pa12", rules: defaultDesignRulesFor("pa12") };

describe("MJF job client", () => {
  it("delivers the result of a job that was left to finish", async () => {
    const report = await runMjfJob("check", input).promise;
    expect(report.printable).toBe(true);
  });

  it("never delivers the result of a cancelled job, even one that cannot hear the cancel", async () => {
    // The check is one synchronous calculation: it never looks at the flag.
    const seen: number[] = [];
    const handle = runMjfJob("check", input, { onProgress: (f) => seen.push(f) });
    handle.cancel();
    await expect(handle.promise).rejects.toBeInstanceOf(MjfJobCancelled);
    expect(seen).toEqual([]);
  });
});
