import { describe, expect, it } from "vitest";
import { DEFAULT_NEST_SETTINGS, getMjfMachine } from "@/lib/mjf/profiles";
import { boxMesh, mergeMeshes } from "@/lib/testing/meshFixtures";
import { editBuild } from "../engine";
import { minimalInterlockRemoval } from "../interlock";
import { ORIENTATIONS } from "../orientations";
import type { BuildResult, NestPart, Placement } from "../types";

const machine = getMjfMachine("hpJetFusion5620");
const settings = { ...DEFAULT_NEST_SETTINGS, voxelMm: 2, timeBudgetSec: 0 };

/** A box with closed walls: whatever is inside can never come out. */
const shellMesh = mergeMeshes([
  boxMesh(60, 60, 4),
  boxMesh(60, 60, 4, [0, 0, 56]),
  boxMesh(4, 60, 52, [0, 0, 4]),
  boxMesh(4, 60, 52, [56, 0, 4]),
  boxMesh(52, 4, 52, [4, 0, 4]),
  boxMesh(52, 4, 52, [4, 56, 4]),
]);

function parts(ballPatch: Partial<NestPart> = {}): NestPart[] {
  return [
    { id: "shell", name: "shell", mesh: shellMesh, quantity: 1, mandatory: false, priority: 3, orientation: "locked", volumeMm3: 60 ** 3 - 52 ** 3 },
    { id: "ball", name: "ball", mesh: boxMesh(16, 16, 16), quantity: 1, mandatory: false, priority: 3, orientation: "locked", volumeMm3: 16 ** 3, ...ballPatch },
  ];
}

function place(partId: string, min: [number, number, number], size: number): Placement {
  return {
    partId,
    instance: 0,
    orientationIndex: 0,
    rotation: ORIENTATIONS[0].slice(),
    translationMm: min,
    boundsMm: { min, max: [min[0] + size, min[1] + size, min[2] + size] },
  };
}

/** The ball sealed in the middle of the shell, as a finished build. */
async function lockedBuild(list: NestPart[], chamber = machine): Promise<BuildResult> {
  const raw = {
    index: 0,
    placements: [place("shell", [5, 5, 5], 60), place("ball", [27, 27, 27], 16)],
  } as BuildResult;
  // Removing nothing recomputes the build's own checks.
  return (await editBuild(list, chamber, settings, raw, { mode: "remove", remove: [] })).build;
}

describe("parts locked inside a neighbour", () => {
  it("are found in a finished build", async () => {
    const build = await lockedBuild(parts());
    expect(build.interlocked).toEqual([{ part: { partId: "ball", instance: 0 }, heldBy: { partId: "shell", instance: 0 } }]);
  });

  it("are moved out when there is room, leaving everything else in place", async () => {
    const list = parts();
    const build = await lockedBuild(list);
    const r = await editBuild(list, machine, settings, build, { mode: "rearrange" });
    expect(r.removed).toHaveLength(0);
    expect(r.build.interlocked).toHaveLength(0);
    expect(r.build.spacingViolations).toHaveLength(0);
    expect(r.build.placements).toHaveLength(2);
    const shell = r.build.placements.find((p) => p.partId === "shell") as Placement;
    expect(shell.boundsMm.min).toEqual([5, 5, 5]);
    const ball = r.build.placements.find((p) => p.partId === "ball") as Placement;
    // Outside the shell's box on at least one axis.
    expect([0, 1, 2].some((a) => ball.boundsMm.min[a] >= 65 || ball.boundsMm.max[a] <= 5)).toBe(true);
  });

  it("go back to the queue when no other place exists", async () => {
    const tight = { ...machine, buildVolumeMm: { x: 70, y: 70, z: 70 } };
    const list = parts();
    const build = await lockedBuild(list, tight);
    const r = await editBuild(list, tight, settings, build, { mode: "rearrange" });
    expect(r.removed).toEqual([{ partId: "ball", instance: 0 }]);
    expect(r.build.interlocked).toHaveLength(0);
    expect(r.build.placements.map((p) => p.partId)).toEqual(["shell"]);
  });

  it("the fewest, least valuable parts are chosen for removal", async () => {
    const plain = parts();
    expect(minimalInterlockRemoval(await lockedBuild(plain), plain)).toEqual([{ partId: "ball", instance: 0 }]);
    // A mandatory ball stays; the shell that holds it goes instead.
    const must = parts({ mandatory: true });
    expect(minimalInterlockRemoval(await lockedBuild(must), must)).toEqual([{ partId: "shell", instance: 0 }]);
    // One holder with two captives: removing the holder alone frees both.
    const pairs = {
      interlocked: [
        { part: { partId: "ball", instance: 0 }, heldBy: { partId: "shell", instance: 0 } },
        { part: { partId: "ball", instance: 1 }, heldBy: { partId: "shell", instance: 0 } },
      ],
    } as BuildResult;
    expect(minimalInterlockRemoval(pairs, plain)).toEqual([{ partId: "shell", instance: 0 }]);
  });

  it("removal takes out exactly what was asked", async () => {
    const list = parts();
    const build = await lockedBuild(list);
    const r = await editBuild(list, machine, settings, build, { mode: "remove", remove: minimalInterlockRemoval(build, list) });
    expect(r.removed).toEqual([{ partId: "ball", instance: 0 }]);
    expect(r.build.interlocked).toHaveLength(0);
    expect(r.build.fusedVolumeMm3).toBe(60 ** 3 - 52 ** 3);
  });
});
