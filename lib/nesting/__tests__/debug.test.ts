import { describe, expect, it } from "vitest";
import { parseStl } from "@/lib/import/stl";
import { readZip } from "@/lib/import/zipRead";
import { DEFAULT_NEST_SETTINGS, getMjfMachine } from "@/lib/mjf/profiles";
import { boxMesh } from "@/lib/testing/meshFixtures";
import { NEST_DEBUG_FORMAT, buildNestDebugPackage, describeDebugBuilds, nestDebugSnapshot } from "../debug";
import { nestBuilds } from "../engine";
import type { NestPart } from "../types";

const machine = getMjfMachine("hpJetFusion5620");
const settings = { ...DEFAULT_NEST_SETTINGS, voxelMm: 4, timeBudgetSec: 0 };
const parts: NestPart[] = [
  { id: "a", name: "bracket.stl", mesh: boxMesh(60, 40, 20), quantity: 3, mandatory: true, priority: 4, orientation: "free" },
  { id: "b", name: "plate.stl", mesh: boxMesh(100, 80, 5), quantity: 2, mandatory: false, priority: 3, orientation: "locked" },
];

describe("nesting debug file", () => {
  it("records the input and the outcome without geometry", async () => {
    const result = await nestBuilds(parts, machine, settings, {}, { maxIterations: 1 });
    const snap = nestDebugSnapshot({ parts, machine, settings, units: { a: "inch" } }, result);
    expect(snap.format).toBe(NEST_DEBUG_FORMAT);
    expect(snap.parts[0]).toMatchObject({ name: "bracket.stl", unit: "inch", quantity: 3, mandatory: true, sizeMm: [60, 40, 20], volumeMm3: 48000 });
    expect(snap.result?.placed).toBe(5);
    expect(snap.result?.builds[0].counts).toEqual({ a: 3, b: 2 });
    expect(snap.result?.builds[0].placements).toHaveLength(5);
    const text = JSON.stringify(snap);
    expect(text.length).toBeLessThan(6000);
    expect(JSON.parse(text)).toEqual(JSON.parse(JSON.stringify(snap)));
    expect(describeDebugBuilds(snap)[0]).toContain("bracket.stl x3");
  });

  it("packages geometry that replays to the same result", async () => {
    const result = await nestBuilds(parts, machine, settings, {}, { maxIterations: 1 });
    const snap = nestDebugSnapshot({ parts, machine, settings }, result);
    const blob = await buildNestDebugPackage(snap, parts);
    const files = await readZip(await blob.arrayBuffer());
    const read = JSON.parse(new TextDecoder().decode(files.get("debug.json") as Uint8Array)) as typeof snap;
    const replayParts: NestPart[] = read.parts.map((p) => {
      const bytes = files.get(p.file) as Uint8Array;
      const mesh = parseStl(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer).mesh;
      return { id: p.id, name: p.name, mesh, quantity: p.quantity, mandatory: p.mandatory, priority: p.priority, orientation: p.orientation as NestPart["orientation"], volumeMm3: p.volumeMm3 };
    });
    const again = await nestBuilds(replayParts, read.machine, read.settings, {}, { maxIterations: 1 });
    const replay = nestDebugSnapshot({ parts: replayParts, machine, settings }, again);
    expect(replay.result?.builds.map((b) => b.placements)).toEqual(snap.result?.builds.map((b) => b.placements));
  });
});
