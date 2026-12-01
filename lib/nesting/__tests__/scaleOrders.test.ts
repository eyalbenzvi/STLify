import { describe, expect, it } from "vitest";
import { DEFAULT_NEST_SETTINGS, getMjfMachine, type MjfNestSettings } from "@/lib/mjf/profiles";
import { boxMesh } from "@/lib/testing/meshFixtures";
import { nestBuilds } from "../engine";
import { buildNestModelXml, placeMesh, placementsCsv } from "../exportBuild";
import { expandKits, nestComposite } from "../kits";
import { assignCopyIds, labelHook, orderCompleteness, sampleIdsHe } from "../orders";
import { copyIdsSection, ordersSection, scaleSection } from "../reportSections";
import { checkScaledBuild, clampScale, isUnitScale, scaleBuild, scaleLimit, suggestScale } from "../scale";
import type { NestPart } from "../types";

const machine = getMjfMachine("hpJetFusion5620");
const settings = (patch: Partial<MjfNestSettings> = {}): MjfNestSettings => ({ ...DEFAULT_NEST_SETTINGS, voxelMm: 2, timeBudgetSec: 0, ...patch });
const part = (id: string, size: [number, number, number], patch: Partial<NestPart> = {}): NestPart => ({
  id, name: id, mesh: boxMesh(...size), quantity: 1, mandatory: false, priority: 3, orientation: "locked", ...patch,
});

describe("residual scale (F-11a)", () => {
  it("clamps to ±0.5% for PA12 and ±1.5% for TPU", () => {
    expect(scaleLimit("pa12")).toBe(0.005);
    expect(scaleLimit("tpu01")).toBe(0.015);
    expect(clampScale([1.02, 0.9, 1.0024], "pa12")).toEqual([1.005, 0.995, 1.002]);
    expect(clampScale([1.02, 0.9, 1], "tpu01")).toEqual([1.015, 0.985, 1]);
    expect(isUnitScale([1, 1, 1])).toBe(true);
    expect(isUnitScale([1, 1.001, 1])).toBe(false);
  });

  it("calibration helper: nominal over measured, and a refusal outside the range", () => {
    const ok = suggestScale([100, 100, 50], [99.8, 99.9, 50.15], "pa12");
    expect(ok.factors).toEqual([1.002, 1.001, 0.997]);
    expect(ok.outOfRange).toEqual([]);
    const bad = suggestScale([100, 100, 50], [99.8, null, 48.97], "pa12");
    expect(bad.outOfRange).toEqual([2]);
    expect(bad.raw[2]).toBeCloseTo(1.021, 3);
    expect(bad.factors).toEqual([1.002, 1, 1]);
    // The same measurement is within TPU's wider range? 2.1% is not.
    expect(suggestScale([100, 100, 50], [99.8, null, 48.97], "tpu01").outOfRange).toEqual([2]);
    expect(suggestScale([100, null, null], [98.8, null, null], "tpu01").factors).toEqual([1.012, 1, 1]);
  });

  it("scales every copy about its own centre, by exactly the factor, in every carrier", async () => {
    const parts = [part("a", [100, 60, 40], { quantity: 2 })];
    const s = settings();
    const result = await nestBuilds(parts, machine, s, {}, { maxIterations: 1 });
    const f: [number, number, number] = [1.004, 1, 0.996];
    const scaled = scaleBuild(result.builds[0], f);
    expect(scaleBuild(result.builds[0], [1, 1, 1])).toBe(result.builds[0]);
    for (let i = 0; i < 2; i++) {
      const before = result.builds[0].placements[i], after = scaled.placements[i];
      const mesh = placeMesh(parts[0].mesh, after);
      const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
      for (let v = 0; v < mesh.positions.length; v += 3) {
        for (let a = 0; a < 3; a++) {
          lo[a] = Math.min(lo[a], mesh.positions[v + a]);
          hi[a] = Math.max(hi[a], mesh.positions[v + a]);
        }
      }
      for (let a = 0; a < 3; a++) {
        const size0 = before.boundsMm.max[a] - before.boundsMm.min[a];
        expect(hi[a] - lo[a]).toBeCloseTo(size0 * f[a], 3);
        // Same centre.
        expect((hi[a] + lo[a]) / 2).toBeCloseTo((before.boundsMm.max[a] + before.boundsMm.min[a]) / 2, 3);
        expect(after.boundsMm.min[a]).toBeCloseTo(lo[a], 3);
      }
    }
    // The instanced 3MF carries the scale in its transform; the CSV in its sizes.
    const xml = buildNestModelXml(scaled, parts, true, "t");
    expect(xml).toContain('transform="1.004 0 0 0 1 0 0 0 0.996');
    expect(placementsCsv(scaled, parts)).toContain(",100.4,60,39.84,");
    expect(checkScaledBuild(scaled, parts, machine, s).ok).toBe(true);
  });

  it("re-checks spacing and bounds after scaling, and the search leaves room for the growth", async () => {
    // Two 300 mm slabs stacked exactly 5 mm apart is what the search does without a reserve.
    const parts = [part("a", [300, 200, 100], { quantity: 2 })];
    const tight = await nestBuilds(parts, machine, settings(), {}, { maxIterations: 1 });
    expect(tight.placed).toBe(2);
    const f: [number, number, number] = [1.015, 1.015, 1.015];
    const grown = checkScaledBuild(scaleBuild(tight.builds[0], f), parts, machine, settings());
    expect(grown.ok).toBe(false);
    expect(grown.violations).toHaveLength(1);
    expect(grown.violations[0].distanceMm).toBeLessThan(5);
    // With the factors known at nesting time the same pair passes.
    const roomy = await nestBuilds(parts, machine, settings({ exportScale: f }), {}, { maxIterations: 1 });
    expect(roomy.placed).toBe(2);
    expect(checkScaledBuild(scaleBuild(roomy.builds[0], f), parts, machine, settings()).ok).toBe(true);
    // A part at the wall of a chamber with no margin grows out of it.
    const wall = await nestBuilds([part("w", [380, 100, 100])], machine, settings({ marginSideMm: 0 }), {}, { maxIterations: 1 });
    const out = checkScaledBuild(scaleBuild(wall.builds[0], f), [part("w", [380, 100, 100])], machine, settings({ marginSideMm: 0 }));
    expect(out.outOfChamber).toHaveLength(1);
  });

  it("prints the factors and the double-compensation warning on the sheet", () => {
    expect(scaleSection([1, 1, 1], "PA12")).toContain("ללא סקיילינג");
    const html = scaleSection([1.002, 1, 0.997], "PA12");
    expect(html).toContain("X 1.002 · Y 1.000 · Z 0.997");
    expect(html).toContain("כבר מפצה על התכווצות");
  });
});

describe("order completeness and copy identifiers (F-34)", () => {
  it("counts per order across builds, through kits, and names what is missing", async () => {
    const parts = [
      part("housing", [170, 130, 170], { quantity: 6, orderRef: "1042" }),
      part("lid", [60, 60, 10], { quantity: 4, orderRef: "1042", kitId: "K" }),
      part("pin", [20, 20, 20], { quantity: 4, orderRef: "1043", kitId: "K" }),
      part("free", [10, 10, 10], { quantity: 2 }),
    ];
    const result = await nestComposite(null, parts, machine, settings({ voxelMm: 6 }), {}, { maxIterations: 1, maxBuilds: 1 });
    const lines = orderCompleteness(parts, result);
    expect(lines.map((l) => l.orderRef)).toEqual(["1042", "1043"]);
    const a = lines[0];
    expect(a.requested).toBe(10);
    const housing = a.parts.find((p) => p.partId === "housing")!;
    expect(housing.placed).toBeLessThan(6);
    expect(housing.missing).toBe(6 - housing.placed);
    expect(housing.reasonHe).toBeTruthy();
    expect(a.parts.find((p) => p.partId === "lid")!.placed).toBe(4);
    expect(a.missing).toBe(housing.missing);
    expect(lines[1]).toMatchObject({ requested: 4, placed: 4, missing: 0, builds: [1] });
    const html = ordersSection(lines);
    expect(html).toContain("✓ מלאה");
    expect(html).toContain(`▲ חסרים ${housing.missing}`);
  });

  it("gives every copy a unique identifier and a row in the table", async () => {
    const parts = [
      part("a", [30, 30, 10], { quantity: 3, orderRef: "1042" }),
      part("b", [20, 20, 10], { quantity: 2, orderRef: "לקוח גדול" }),
      part("c", [20, 20, 10], { quantity: 2, orderRef: "po-7" }),
    ];
    const result = await nestBuilds(parts, machine, settings(), {}, { maxIterations: 1 });
    const builds = result.builds.map((b) => expandKits(b, result.kits));
    const table = assignCopyIds(builds, parts, { pattern: "{ORDER}-{N}", start: 1 });
    expect(table.rows).toHaveLength(7);
    expect(new Set(table.rows.map((r) => r.id)).size).toBe(7);
    const ids = table.rows.map((r) => r.id).sort();
    expect(ids).toEqual(["1042-001", "1042-002", "1042-003", "B1-001", "B1-002", "PO-7-001", "PO-7-002"]);
    expect(table.notesHe[0]).toContain("כולל אותיות בעברית");
    expect(sampleIdsHe(table)).toMatch(/^לדוגמה: .* \(7 מזהים\)$/);
    // Without {ORDER} the number runs over everything; without {N} it is appended.
    const flat = assignCopyIds(builds, parts, { pattern: "X{N}", start: 40 });
    expect(flat.rows.map((r) => r.id).sort()).toEqual(["X040", "X041", "X042", "X043", "X044", "X045", "X046"]);
    const fixed = assignCopyIds(builds, parts, { pattern: "LOT", start: 1 });
    expect(new Set(fixed.rows.map((r) => r.id)).size).toBe(7);
    // Each row points at its copy.
    for (const r of table.rows) {
      const pl = builds[r.buildIndex].placements[r.index - 1];
      expect(pl.partId).toBe(r.partId);
      expect(pl.instance).toBe(r.instance);
    }
    const html = copyIdsSection(table, 0, parts, false);
    expect(html).toContain("<b>1042-001</b>");
    expect(html).toContain("אינם מוטבעים");
  });

  it("the label hook hands each copy its own text and reports what was marked", async () => {
    const parts = [part("a", [30, 30, 10], { quantity: 2, orderRef: "9" }), part("b", [20, 20, 10], { orderRef: "9" })];
    const result = await nestBuilds(parts, machine, settings(), {}, { maxIterations: 1 });
    const table = assignCopyIds(result.builds, parts, { pattern: "{ORDER}-{N}", start: 1 });
    const seen: string[] = [];
    const marked: boolean[] = [];
    // A stand-in engraver: marks only part "a".
    const hook = labelHook(table, 0, (mesh, text, p) => {
      seen.push(text);
      return p.id === "a" ? { positions: mesh.positions.slice(), indices: mesh.indices } : null;
    }, (_row, ok) => marked.push(ok));
    buildNestModelXml(result.builds[0], parts, false, "t", { perInstanceMesh: hook });
    expect(seen.sort()).toEqual(["9-001", "9-002", "9-003"]);
    expect(marked.filter(Boolean)).toHaveLength(2);
  });
});
