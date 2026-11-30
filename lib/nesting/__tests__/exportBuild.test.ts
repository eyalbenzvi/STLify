import { describe, expect, it } from "vitest";
import { meshDataBounds } from "@/lib/geometry/meshData";
import { parseThreeMf } from "@/lib/import/threeMF";
import { parseStl } from "@/lib/import/stl";
import { readZip } from "@/lib/import/zipRead";
import { DEFAULT_NEST_SETTINGS, EMPTY_COST_RATES, getMjfMachine, getMjfMaterial } from "@/lib/mjf/profiles";
import { boxMesh } from "@/lib/testing/meshFixtures";
import { nestBuilds } from "../engine";
import { buildNestPackage, buildNestThreeMfBlob, placeMesh, placementsCsv } from "../exportBuild";
import { buildReportHtml } from "../report";
import type { NestPart, Placement } from "../types";

const machine = getMjfMachine("hpJetFusion5620");
const settings = { ...DEFAULT_NEST_SETTINGS, voxelMm: 4, timeBudgetSec: 0 };

const parts: NestPart[] = [
  { id: "a", name: "תושבת <A>", mesh: boxMesh(60, 25, 10), quantity: 5, mandatory: false, priority: 3, orientation: "free", volumeMm3: 15000, orderRef: "הזמנה 17" },
  { id: "b", name: "pin.stl", mesh: boxMesh(8, 8, 90), quantity: 4, mandatory: false, priority: 3, orientation: "free", volumeMm3: 5760 },
];

async function nest() {
  return nestBuilds(parts, machine, settings, {}, { maxIterations: 1 });
}

function expectedBoxes(placements: Placement[]): string[] {
  return placements
    .map((p) => [...p.boundsMm.min, ...p.boundsMm.max].map((v) => v.toFixed(2)).join(","))
    .sort();
}

describe("placeMesh", () => {
  it("lands the mesh exactly on the placement's bounds", async () => {
    const result = await nest();
    for (const p of result.builds[0].placements) {
      const part = parts.find((q) => q.id === p.partId) as NestPart;
      const b = meshDataBounds(placeMesh(part.mesh, p));
      expect(b.min.x).toBeCloseTo(p.boundsMm.min[0], 3);
      expect(b.min.z).toBeCloseTo(p.boundsMm.min[2], 3);
      expect(b.max.y).toBeCloseTo(p.boundsMm.max[1], 3);
    }
  });
});

describe("3MF export", () => {
  for (const instanced of [true, false]) {
    it(`round-trips through the importer (${instanced ? "instanced" : "flat"})`, async () => {
      const result = await nest();
      const build = result.builds[0];
      const blob = await buildNestThreeMfBlob(build, parts, instanced, "בדיקה");
      const read = await parseThreeMf(await blob.arrayBuffer());
      expect(read.objects).toHaveLength(build.placements.length);
      const got = read.objects
        .map((o) => {
          const b = meshDataBounds(o.mesh);
          return [
            b.min.x + o.position.x, b.min.y + o.position.y, b.min.z + o.position.z,
            b.max.x + o.position.x, b.max.y + o.position.y, b.max.z + o.position.z,
          ].map((v) => v.toFixed(2)).join(",");
        })
        .sort();
      expect(got).toEqual(expectedBoxes(build.placements));
    });
  }
});

describe("build package", () => {
  it("contains every carrier, with STL files already in position", async () => {
    const result = await nest();
    const build = result.builds[0];
    const report = buildReportHtml(build, {
      title: "עוגת בדיקה",
      parts,
      machine,
      material: getMjfMaterial("pa12"),
      settings,
      rates: EMPTY_COST_RATES,
      result,
    });
    const zip = await buildNestPackage(build, parts, { title: "t", instanced3mf: true, flat3mf: true, stlZip: true, reportHtml: report });
    const files = await readZip(await zip.arrayBuffer());
    const entries = [...files.entries()].map(([name, data]) => ({ name, data }));
    const names = entries.map((e) => e.name);
    expect(names).toContain("build-01.3mf");
    expect(names).toContain("build-01-flat.3mf");
    expect(names).toContain("build-01-placements.csv");
    expect(names).toContain("build-01-report.html");
    const stls = entries.filter((e) => e.name.endsWith(".stl"));
    expect(stls).toHaveLength(build.placements.length);
    const boxes = stls
      .map((e) => {
        const b = meshDataBounds(parseStl(e.data.buffer.slice(e.data.byteOffset, e.data.byteOffset + e.data.byteLength) as ArrayBuffer).mesh);
        return [b.min.x, b.min.y, b.min.z, b.max.x, b.max.y, b.max.z].map((v) => v.toFixed(2)).join(",");
      })
      .sort();
    expect(boxes).toEqual(expectedBoxes(build.placements));
  });

  it("writes a CSV row per copy", async () => {
    const result = await nest();
    const csv = placementsCsv(result.builds[0], parts);
    const lines = csv.trim().split("\r\n");
    expect(lines).toHaveLength(1 + 9);
    expect(lines[0]).toContain("t_x_mm");
    expect(csv).toContain('"הזמנה 17"');
  });
});

describe("report", () => {
  it("is escaped, Hebrew, and honest about missing prices", async () => {
    const result = await nest();
    const html = buildReportHtml(result.builds[0], {
      title: "עוגה <1>",
      parts,
      machine,
      material: getMjfMaterial("pa12"),
      settings,
      rates: EMPTY_COST_RATES,
      result,
    });
    expect(html).toContain('dir="rtl"');
    expect(html).toContain("תושבת &lt;A&gt;");
    expect(html).not.toContain("תושבת <A>");
    expect(html).toContain("מפת פריקה");
    // The sheet identifies the job, leaves room for sign-off, and says how
    // much of each order is in this build.
    const named = buildReportHtml(result.builds[0], {
      title: "עוגה",
      jobName: "261130-PA12",
      parts,
      machine,
      material: getMjfMaterial("pa12"),
      settings,
      rates: EMPTY_COST_RATES,
      result,
      orderedOf: (id) => (id === "a" ? 8 : 4),
    });
    expect(named).toContain("261130-PA12-01");
    expect(named).toContain("אושר לפירוק");
    expect(named).toContain("5 מתוך 8 (3 לא שובצו)");
    expect(named).toContain("מיון לפי הזמנה");
    expect(named).toContain("אבקה להעמסה");
    expect(html).toContain("לא הוזנו כל המחירים");
    expect(html).toContain("<svg");
  });
});
