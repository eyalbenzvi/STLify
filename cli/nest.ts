/**
 * Headless build nesting:
 *
 *   npm run nest -- --dir parts/ [--csv quantities.csv] --out builds/
 *                   [--material pa12|tpu01] [--spacing 5] [--density 15]
 *                   [--voxel 2] [--seconds 60]
 *
 * Reads every STL in --dir, applies quantities from the CSV
 * (`name,quantity[,priority[,mandatory[,order]]]`), plans the builds and
 * writes one package per build into --out. The same engine and exporters as
 * the browser module; this is the escape hatch for pools too large to be
 * comfortable in a tab (docs/MJF-PLAN.md §7.1). Local only.
 */

import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { massProperties } from "../lib/mjf/massProperties";
import { DEFAULT_NEST_SETTINGS, EMPTY_COST_RATES, getMjfMachine, getMjfMaterial } from "../lib/mjf/profiles";
import { nestBuilds } from "../lib/nesting/engine";
import { buildNestPackage } from "../lib/nesting/exportBuild";
import { buildReportHtml } from "../lib/nesting/report";
import type { NestPart } from "../lib/nesting/types";
import { loadStlBuffer, normalizePartName, parseQuantityCsv, toMillimetres } from "../lib/parts/intake";

function arg(name: string, fallback?: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : fallback;
}

async function main(): Promise<number> {
  const dir = arg("dir");
  const out = arg("out");
  if (!dir || !out) {
    console.error("usage: npm run nest -- --dir <folder of STL> --out <folder> [--csv quantities.csv]");
    return 2;
  }
  const csv = arg("csv");
  const rows = csv ? parseQuantityCsv(readFileSync(csv, "utf8")) : [];
  const machine = getMjfMachine("hpJetFusion5620");
  const material = getMjfMaterial(arg("material", "pa12") as string);
  const settings = {
    ...DEFAULT_NEST_SETTINGS,
    spacingMm: Number(arg("spacing", String(DEFAULT_NEST_SETTINGS.spacingMm))),
    maxDensityPct: Number(arg("density", String(DEFAULT_NEST_SETTINGS.maxDensityPct))),
    voxelMm: Number(arg("voxel", String(DEFAULT_NEST_SETTINGS.voxelMm))),
    timeBudgetSec: Number(arg("seconds", String(DEFAULT_NEST_SETTINGS.timeBudgetSec))),
  };

  const parts: NestPart[] = [];
  for (const file of readdirSync(dir).filter((f) => /\.stl$/i.test(f)).sort()) {
    const buf = readFileSync(join(dir, file));
    try {
      const loaded = loadStlBuffer(file, buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer);
      const mesh = toMillimetres(loaded.rawMesh, loaded.guess.suggested);
      const row = rows.find((r) => normalizePartName(r.name) === normalizePartName(file));
      if (!loaded.guess.confident) console.warn(`${file}: assumed ${loaded.guess.suggested}, converted to mm`);
      parts.push({
        id: file,
        name: file,
        mesh,
        quantity: row?.quantity ?? 1,
        mandatory: row?.mandatory ?? false,
        priority: row?.priority ?? 3,
        orientation: "free",
        volumeMm3: massProperties(mesh).volumeMm3,
        orderRef: row?.orderRef,
      });
    } catch (err) {
      console.error(`${file}: skipped (${err instanceof Error ? err.message : "unreadable"})`);
    }
  }
  if (parts.length === 0) {
    console.error("no readable STL files");
    return 1;
  }

  let lastLine = "";
  const result = await nestBuilds(parts, machine, settings, {
    onProgress: (f, label) => {
      const line = `${Math.round(f * 100)}% ${label}`;
      if (line !== lastLine) process.stderr.write(`\r${line.padEnd(70)}`);
      lastLine = line;
    },
  });
  process.stderr.write("\n");

  mkdirSync(out, { recursive: true });
  for (const build of result.builds) {
    const reportHtml = buildReportHtml(build, { title: "MJF builds", parts, machine, material, settings, rates: EMPTY_COST_RATES, result });
    const blob = await buildNestPackage(build, parts, { title: `build ${build.index + 1}`, instanced3mf: true, flat3mf: true, stlZip: true, reportHtml });
    const name = `mjf-build-${String(build.index + 1).padStart(2, "0")}.zip`;
    writeFileSync(join(out, name), Buffer.from(await blob.arrayBuffer()));
    console.log(`${name}: ${build.placements.length} parts, density ${build.densityPct.toFixed(1)}%, height ${build.heightMm.toFixed(0)} mm, spacing violations ${build.spacingViolations.length}, interlocked ${build.interlocked.length}`);
  }
  console.log(`placed ${result.placed} of ${result.requested} copies in ${result.builds.length} build(s), ${(result.elapsedMs / 1000).toFixed(1)} s`);
  for (const u of result.unplaced) console.log(`not placed: ${u.partId} x${u.count} (${u.reason})`);
  return result.unplaced.length > 0 ? 3 : 0;
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error(err);
    process.exit(1);
  }
);
