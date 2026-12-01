import { describe, expect, it } from "vitest";
import { DEFAULT_NEST_SETTINGS, getMjfMachine, type MjfNestSettings } from "@/lib/mjf/profiles";
import { boxMesh } from "@/lib/testing/meshFixtures";
import { placeMesh } from "../exportBuild";
import { expandKits, nestComposite, planKits } from "../kits";
import type { NestPart } from "../types";

const machine = getMjfMachine("hpJetFusion5620");
const settings = (patch: Partial<MjfNestSettings> = {}): MjfNestSettings => ({ ...DEFAULT_NEST_SETTINGS, voxelMm: 4, timeBudgetSec: 0, ...patch });
const part = (id: string, size: [number, number, number], patch: Partial<NestPart> = {}): NestPart => ({
  id, name: id, mesh: boxMesh(...size), quantity: 1, mandatory: false, priority: 3, orientation: "free", ...patch,
});

describe("kits (F-08)", () => {
  it("packs the members of a kit into one compact block", async () => {
    const parts = [part("a", [40, 30, 20], { kitId: "A", quantity: 3 }), part("b", [20, 20, 20], { kitId: "A", quantity: 2 }), part("c", [50, 50, 10])];
    const plan = await planKits(parts, machine, settings());
    expect(plan.kits).toHaveLength(1);
    expect(plan.rest.map((p) => p.id)).toEqual(["c"]);
    const kit = plan.kits[0];
    expect(kit.contents).toEqual([{ partId: "a", count: 3 }, { partId: "b", count: 2 }]);
    expect(kit.members).toHaveLength(5);
    // Compact: far smaller than the chamber in every direction.
    expect(Math.max(kit.sizeMm.x, kit.sizeMm.y, kit.sizeMm.z)).toBeLessThan(160);
    // Members keep the spacing from one another.
    for (let i = 0; i < kit.members.length; i++) {
      for (let j = i + 1; j < kit.members.length; j++) {
        const a = kit.members[i].boundsMm, b = kit.members[j].boundsMm;
        let sq = 0;
        for (let ax = 0; ax < 3; ax++) sq += Math.max(a.min[ax] - b.max[ax], b.min[ax] - a.max[ax], 0) ** 2;
        expect(Math.sqrt(sq)).toBeGreaterThanOrEqual(5 - 1e-6);
      }
    }
    const composite = plan.kitParts[0];
    expect(composite.volumeMm3).toBeCloseTo(3 * 24000 + 2 * 8000, 0);
    expect(composite.keepOrientation).toBe(true);
  });

  it("places a kit as one block: all members in the same build, inside the block's box", async () => {
    // Enough filler for two builds; the kit must not be split.
    const parts = [
      part("a", [100, 80, 60], { kitId: "K", quantity: 4 }),
      part("b", [60, 60, 60], { kitId: "K", quantity: 3 }),
      part("fill", [170, 130, 170], { quantity: 9 }),
    ];
    const result = await nestComposite(null, parts, machine, settings({ voxelMm: 6 }), {}, { maxIterations: 1 });
    expect(result.requested).toBe(16);
    expect(result.kits).toHaveLength(1);
    const withKit = result.builds.filter((b) => b.placements.some((p) => p.partId === "kit:K"));
    expect(withKit).toHaveLength(1);
    const block = withKit[0].placements.find((p) => p.partId === "kit:K");
    const expanded = expandKits(withKit[0], result.kits);
    const members = expanded.placements.filter((p) => p.partId === "a" || p.partId === "b");
    expect(members).toHaveLength(7);
    expect(expanded.placements.some((p) => p.partId === "kit:K")).toBe(false);
    for (const m of members) {
      for (let ax = 0; ax < 3; ax++) {
        expect(m.boundsMm.min[ax]).toBeGreaterThanOrEqual((block as NonNullable<typeof block>).boundsMm.min[ax] - 1e-4);
        expect(m.boundsMm.max[ax]).toBeLessThanOrEqual((block as NonNullable<typeof block>).boundsMm.max[ax] + 1e-4);
      }
      // The composed transform puts the real mesh inside its stated bounds.
      const original = parts.find((p) => p.id === m.partId) as NestPart;
      const mesh = placeMesh(original.mesh, m);
      for (let i = 0; i < mesh.positions.length; i += 3) {
        for (let ax = 0; ax < 3; ax++) {
          expect(mesh.positions[i + ax]).toBeGreaterThanOrEqual(m.boundsMm.min[ax] - 1e-3);
          expect(mesh.positions[i + ax]).toBeLessThanOrEqual(m.boundsMm.max[ax] + 1e-3);
        }
      }
    }
    // Every copy of every member exactly once.
    expect(new Set(members.map((m) => `${m.partId}#${m.instance}`)).size).toBe(7);
    // Counts are in original copies.
    const placedFill = result.builds.reduce((s, b) => s + b.placements.filter((p) => p.partId === "fill").length, 0);
    expect(result.placed).toBe(7 + placedFill);
  });

  it("refuses a kit that cannot fit the chamber as one block, as a unit", async () => {
    const parts = [part("a", [300, 200, 150], { kitId: "big", quantity: 2 }), part("b", [300, 200, 150], { kitId: "big", quantity: 2 }), part("c", [20, 20, 20])];
    const result = await nestComposite(null, parts, machine, settings({ voxelMm: 6 }), {}, { maxIterations: 1 });
    expect(result.placed).toBe(1);
    const refused = result.unplaced.filter((u) => u.reason === "kit");
    expect(refused.map((u) => u.partId).sort()).toEqual(["a", "b"]);
    expect(refused[0].reasonHe).toContain("הערכה 'big' לא שובצה");
    expect(refused[0].reasonHe).toContain("פצלו אותה");
  });

  it("treats a kit of one row as an ordinary part, and says so", async () => {
    const plan = await planKits([part("a", [20, 20, 20], { kitId: "solo", quantity: 4 })], machine, settings());
    expect(plan.kits).toHaveLength(0);
    expect(plan.rest).toHaveLength(1);
    expect(plan.notesHe[0]).toContain("בערכה 'solo' יש חלק אחד");
  });
});
