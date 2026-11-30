/**
 * Timing probe for the nesting engine on the sample parts.
 *   npx tsx scripts/mjfNestBench.ts [voxelMm] [copiesScale]
 * Not a test: it prints measurements so the numbers in docs/MJF-PLAN.md can
 * be replaced by real ones.
 */
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { parseStl } from "../lib/import/stl";
import { meshDataBounds, meshDataVolume } from "../lib/geometry/meshData";
import { DEFAULT_NEST_SETTINGS, getMjfMachine } from "../lib/mjf/profiles";
import { nestBuilds } from "../lib/nesting/engine";
import type { NestPart } from "../lib/nesting/types";
import { detectUnits, scaleMesh } from "../lib/mjf/units";

async function main(): Promise<void> {
  const voxelMm = Number(process.argv[2] ?? 2);
  const scale = Number(process.argv[3] ?? 1);
  const dir = join(process.cwd(), "test-assets/mjf-samples");
  const parts: NestPart[] = [];
  for (const file of readdirSync(dir).filter((f) => f.endsWith(".stl")).sort()) {
    if (file.includes("busted") || file.includes("multibody")) continue;
    const buf = readFileSync(join(dir, file));
    let mesh = parseStl(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)).mesh;
    const units = detectUnits(mesh);
    if (units.suggested !== "mm") mesh = scaleMesh(mesh, units.scaleToMm);
    const b = meshDataBounds(mesh);
    const size = Math.max(b.max.x - b.min.x, b.max.y - b.min.y, b.max.z - b.min.z);
    const quantity = Math.max(1, Math.round((size > 250 ? 1 : size > 100 ? 4 : 40) * scale));
    parts.push({ id: file, name: file, mesh, quantity, mandatory: false, priority: 3, orientation: "free", volumeMm3: Math.abs(meshDataVolume(mesh)) });
    console.log(`${file}: ${(b.max.x - b.min.x).toFixed(0)}x${(b.max.y - b.min.y).toFixed(0)}x${(b.max.z - b.min.z).toFixed(0)} mm, x${quantity}`);
  }
  const t0 = Date.now();
  const result = await nestBuilds(parts, getMjfMachine("hpJetFusion5620"), { ...DEFAULT_NEST_SETTINGS, voxelMm, timeBudgetSec: 0 }, {}, { maxIterations: 1 });
  console.log(`voxel ${voxelMm} mm: ${result.placed}/${result.requested} placed in ${result.builds.length} build(s), ${Date.now() - t0} ms, heap ${(process.memoryUsage().heapUsed / 1e6).toFixed(0)} MB`);
  for (const b of result.builds) {
    console.log(`  build ${b.index + 1}: ${b.placements.length} parts, density ${b.densityPct.toFixed(2)}%, used-height density ${b.densityOfUsedHeightPct.toFixed(2)}%, height ${b.heightMm.toFixed(0)} mm, violations ${b.spacingViolations.length}`);
  }
  for (const u of result.unplaced) console.log(`  unplaced ${u.partId} x${u.count}: ${u.reason}`);
}
void main();
