import { describe, expect, it } from "vitest";
import { DEFAULT_NEST_SETTINGS, getMjfMachine, type MjfNestSettings } from "@/lib/mjf/profiles";
import { boxMesh } from "@/lib/testing/meshFixtures";
import { checkPlacement, editBuild, editMask, editRecordPlacement, editSessionData, nestBuilds } from "../engine";
import { editKey, liveCheck, turned, turnedPosition } from "../editSession";
import { placeMesh } from "../exportBuild";
import type { NestPart } from "../types";

const machine = getMjfMachine("hpJetFusion5620");
const settings = (patch: Partial<MjfNestSettings> = {}): MjfNestSettings => ({ ...DEFAULT_NEST_SETTINGS, voxelMm: 2, timeBudgetSec: 0, ...patch });
const part = (id: string, size: [number, number, number], patch: Partial<NestPart> = {}): NestPart => ({
  id, name: id, mesh: boxMesh(...size), quantity: 1, mandatory: false, priority: 3, orientation: "locked", ...patch,
});

async function twoBoxes() {
  const s = settings();
  const parts = [part("a", [40, 40, 20]), part("b", [40, 40, 20])];
  const result = await nestBuilds(parts, machine, s, {}, { maxIterations: 1 });
  const build = result.builds[0];
  const data = editSessionData(parts, machine, s, build);
  return { s, parts, build, data };
}

describe("manual editing (F-09)", () => {
  it("rebuilds lattice records that reproduce the stored placements exactly", async () => {
    const { build, data } = await twoBoxes();
    expect(data.records).toHaveLength(2);
    for (const r of data.records) {
      const original = build.placements.find((p) => editKey(p) === editKey(r));
      expect(editRecordPlacement(r, data.frame)).toEqual(original);
    }
  });

  it("live check: free space is fine, the spacing is enforced, the walls and zones too", async () => {
    const { data } = await twoBoxes();
    const [a, b] = data.records;
    const key = editKey(b);
    // Where it stands.
    expect(liveCheck(data.frame, data.records, key, b.ox, b.oy, b.oz).ok).toBe(true);
    // Far corner of the floor.
    expect(liveCheck(data.frame, data.records, key, 100, 100, 0).ok).toBe(true);
    // 2 mm from A along X: closer than the 5 mm spacing.
    const near = liveCheck(data.frame, data.records, key, a.ox + 20 + 1, a.oy, a.oz);
    expect(near.ok).toBe(false);
    expect(near.reason).toBe("spacing");
    expect(near.nearest).toEqual({ key: editKey(a), gapMm: 2 });
    // Exactly at the spacing (plus the grid's one-voxel guard) it is free again.
    expect(liveCheck(data.frame, data.records, key, a.ox + 20 + 4, a.oy, a.oz).ok).toBe(true);
    // Outside the usable chamber.
    expect(liveCheck(data.frame, data.records, key, -1, 0, 0).reason).toBe("bounds");
    expect(liveCheck(data.frame, data.records, key, data.frame.nx - 19, 0, 0).reason).toBe("bounds");
  });

  it("live check sees a forbidden zone", async () => {
    const s = settings({ zones: [{ id: "z", name: "אזור 1", kind: "forbidden", minMm: [200, 0, 0], sizeMm: [180, 284, 380] }] });
    const parts = [part("a", [40, 40, 20])];
    const result = await nestBuilds(parts, machine, s, {}, { maxIterations: 1 });
    const data = editSessionData(parts, machine, s, result.builds[0]);
    const r = data.records[0];
    expect(liveCheck(data.frame, data.records, editKey(r), 90, 0, 0).reason).toBe("zone");
    expect(liveCheck(data.frame, data.records, editKey(r), 70, 0, 0).ok).toBe(true);
  });

  it("the exact check on drop measures the real distance to the neighbour", async () => {
    const { s, parts, data } = await twoBoxes();
    const [a, b] = data.records;
    const moved = { ...b, ox: a.ox + 20 + 1, oy: a.oy, oz: a.oz };
    const placements = [editRecordPlacement(a, data.frame), editRecordPlacement(moved, data.frame)];
    const bad = checkPlacement(parts, machine, s, placements, { partId: "b", instance: 0 });
    expect(bad.ok).toBe(false);
    expect(bad.violations[0].distanceMm).toBeCloseTo(2, 3);
    const fine = checkPlacement(parts, machine, s, [placements[0], editRecordPlacement({ ...b, ox: a.ox + 23, oy: a.oy, oz: a.oz }, data.frame)], { partId: "b", instance: 0 });
    expect(fine.ok).toBe(true);
  });

  it("a quarter turn gives the right mask, keeps the centre and exports correctly", async () => {
    const s = settings();
    const parts = [part("a", [60, 20, 10])];
    const result = await nestBuilds(parts, machine, s, {}, { maxIterations: 1 });
    const data = editSessionData(parts, machine, s, result.builds[0]);
    const r = data.records[0];
    const rotation = turned(r.rotation, "z");
    expect(rotation).toEqual([0, -1, 0, 1, 0, 0, 0, 0, 1]);
    const mask = editMask(parts[0], machine, s, rotation);
    expect(mask.bodyDims).toEqual({ nx: 10, ny: 30, nz: 5 });
    const at = turnedPosition(data.frame, { ...r, ox: 50, oy: 50, oz: 0 }, mask);
    // Centre (50 + 15, 50 + 5) is kept: new corner (65 − 5, 55 − 15).
    expect(at).toEqual({ ox: 60, oy: 40, oz: 0 });
    const placement = editRecordPlacement({ ...r, rotation, mask, ...at }, data.frame);
    const mesh = placeMesh(parts[0].mesh, placement);
    let minX = Infinity, maxY = -Infinity;
    for (let i = 0; i < mesh.positions.length; i += 3) {
      minX = Math.min(minX, mesh.positions[i]);
      maxY = Math.max(maxY, mesh.positions[i + 1]);
    }
    expect(minX).toBeCloseTo(placement.boundsMm.min[0], 4);
    expect(maxY).toBeCloseTo(placement.boundsMm.max[1], 4);
    // And the engine reads it back as the same record.
    const applied = await editBuild(parts, machine, s, result.builds[0], { mode: "apply", placements: [placement] });
    expect(applied.build.placements[0].boundsMm).toEqual(placement.boundsMm);
    expect(applied.build.spacingViolations).toHaveLength(0);
    expect(applied.build.manuallyEdited).toBe(true);
  });

  it("re-nesting the rest keeps locked parts exactly where they are", async () => {
    const s = settings({ voxelMm: 4 });
    const parts = [part("a", [60, 40, 20], { quantity: 6 }), part("b", [30, 30, 30], { quantity: 4 })];
    const result = await nestBuilds(parts, machine, s, {}, { maxIterations: 1 });
    const build = result.builds[0];
    // Lock two parts, one of them moved by hand to the middle of the floor.
    const placements = build.placements.map((p, i) => {
      if (i === 0) return { ...p, locked: true };
      if (i === 1) {
        // A lattice position: the 5 mm margin plus a whole number of 4 mm steps.
        const dx = 161 - p.boundsMm.min[0], dy = 121 - p.boundsMm.min[1];
        return {
          ...p,
          locked: true,
          translationMm: [p.translationMm[0] + dx, p.translationMm[1] + dy, p.translationMm[2]] as [number, number, number],
          boundsMm: {
            min: [p.boundsMm.min[0] + dx, p.boundsMm.min[1] + dy, p.boundsMm.min[2]] as [number, number, number],
            max: [p.boundsMm.max[0] + dx, p.boundsMm.max[1] + dy, p.boundsMm.max[2]] as [number, number, number],
          },
        };
      }
      return p;
    });
    const edit = await editBuild(parts, machine, s, { ...build, placements }, { mode: "renest" });
    expect(edit.build.placements).toHaveLength(10);
    expect(edit.removed).toHaveLength(0);
    for (const locked of placements.slice(0, 2)) {
      const after = edit.build.placements.find((p) => editKey(p) === editKey(locked));
      expect(after?.locked).toBe(true);
      expect(after?.boundsMm).toEqual(locked.boundsMm);
      expect(after?.translationMm).toEqual(locked.translationMm);
    }
    expect(edit.build.spacingViolations).toHaveLength(0);
    expect(edit.build.manuallyEdited).toBe(true);
  });

  it("a spacing repair never evicts a locked part: the unlocked partner goes", async () => {
    const s = settings();
    const parts = [part("a", [40, 40, 20]), part("b", [40, 40, 20])];
    const result = await nestBuilds(parts, machine, s, {}, { maxIterations: 1 });
    const [a, b] = result.builds[0].placements;
    // Both locked and too close: nothing may be moved, the violation is reported.
    const shift = a.boundsMm.max[0] + 2 - b.boundsMm.min[0];
    const close = {
      ...b,
      translationMm: [b.translationMm[0] + shift, a.translationMm[1], b.translationMm[2]] as [number, number, number],
      boundsMm: { min: [b.boundsMm.min[0] + shift, a.boundsMm.min[1], b.boundsMm.min[2]] as [number, number, number], max: [b.boundsMm.max[0] + shift, a.boundsMm.max[1], b.boundsMm.max[2]] as [number, number, number] },
    };
    const both = await editBuild(parts, machine, s, { ...result.builds[0], placements: [{ ...a, locked: true }, { ...close, locked: true }] }, { mode: "renest" });
    expect(both.build.placements).toHaveLength(2);
    expect(both.build.spacingViolations).toHaveLength(1);
    // Only A locked: B is the one that is placed again, A does not move.
    const one = await editBuild(parts, machine, s, { ...result.builds[0], placements: [{ ...a, locked: true }, close] }, { mode: "renest" });
    expect(one.build.spacingViolations).toHaveLength(0);
    expect(one.build.placements.find((p) => p.partId === "a")?.boundsMm).toEqual(a.boundsMm);
  });
});
