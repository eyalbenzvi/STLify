/**
 * Replay a nesting debug file:
 *
 *   npm run nest:replay -- debug.zip            (package with geometry)
 *   npm run nest:replay -- debug.json --dir parts/   (snapshot + original STLs)
 *                          [--seconds 60] [--iterations N]
 *
 * Runs the recorded pool through the current engine with the recorded
 * settings and prints the recorded and the replayed result side by side.
 * With a bare snapshot the STL files are matched by name in --dir and scaled
 * to the recorded size, whatever unit they were saved in. Sinter cages are
 * not rebuilt: a run that used them is replayed without.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { meshDataBounds } from "../lib/geometry/meshData";
import { parseStl } from "../lib/import/stl";
import { readZip } from "../lib/import/zipRead";
import { scaleMesh } from "../lib/mjf/units";
import { NEST_DEBUG_FORMAT, describeDebugBuilds, nestDebugSnapshot, type NestDebugSnapshot } from "../lib/nesting/debug";
import { nestBuilds } from "../lib/nesting/engine";
import type { NestPart, OrientationMode } from "../lib/nesting/types";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const toArrayBuffer = (b: Uint8Array): ArrayBuffer => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;

async function main(): Promise<number> {
  const file = process.argv[2];
  if (!file || file.startsWith("--")) {
    console.error("usage: npm run nest:replay -- <debug.zip | debug.json> [--dir <folder of STL>] [--seconds N] [--iterations N]");
    return 2;
  }
  const raw = readFileSync(file);
  let snapshot: NestDebugSnapshot;
  let packaged: Map<string, Uint8Array> | null = null;
  if (raw[0] === 0x50 && raw[1] === 0x4b) {
    packaged = await readZip(toArrayBuffer(raw));
    const json = packaged.get("debug.json");
    if (!json) {
      console.error("debug.json is missing from the package");
      return 1;
    }
    snapshot = JSON.parse(new TextDecoder().decode(json)) as NestDebugSnapshot;
  } else {
    snapshot = JSON.parse(raw.toString("utf8")) as NestDebugSnapshot;
  }
  if (snapshot.format !== NEST_DEBUG_FORMAT) {
    console.error(`unsupported debug format: ${String(snapshot.format)}`);
    return 1;
  }

  const dir = arg("dir");
  const parts: NestPart[] = [];
  for (const p of snapshot.parts) {
    let bytes = packaged?.get(p.file);
    if (!bytes && dir) bytes = readFileSync(join(dir, p.name));
    if (!bytes) {
      console.error(`${p.name}: no geometry (give a package, or --dir with the original STL files)`);
      return 1;
    }
    let mesh = parseStl(toArrayBuffer(bytes)).mesh;
    if (!packaged) {
      // Unit-agnostic: bring the file to the size that was nested.
      const b = meshDataBounds(mesh);
      const longest = Math.max(b.max.x - b.min.x, b.max.y - b.min.y, b.max.z - b.min.z);
      const scale = Math.max(...p.sizeMm) / longest;
      if (Math.abs(scale - 1) > 1e-6) mesh = scaleMesh(mesh, scale);
      const s = meshDataBounds(mesh);
      const size = [s.max.x - s.min.x, s.max.y - s.min.y, s.max.z - s.min.z];
      if (size.some((v, a) => Math.abs(v - p.sizeMm[a]) > 0.05 + p.sizeMm[a] * 1e-3)) {
        console.warn(`${p.name}: size ${size.map((v) => v.toFixed(1)).join("x")} differs from recorded ${p.sizeMm.join("x")} - not the same file?`);
      }
    }
    parts.push({
      id: p.id,
      name: p.name,
      mesh,
      quantity: p.quantity,
      mandatory: p.mandatory,
      priority: p.priority,
      dueDate: p.dueDate,
      orientation: p.orientation as OrientationMode,
      sameOrientation: p.sameOrientation,
      maxThicknessMm: p.maxThicknessMm,
      solidEnvelope: p.solidEnvelope,
      volumeMm3: p.volumeMm3,
    });
  }

  const seconds = arg("seconds");
  const iterations = arg("iterations");
  const settings = { ...snapshot.settings, ...(seconds ? { timeBudgetSec: Number(seconds) } : {}) };
  console.log(`recorded ${snapshot.createdAt}, commit ${snapshot.app.commit ?? "?"}, ${snapshot.device?.userAgent ?? "unknown device"}`);
  console.log(`settings: ${JSON.stringify(settings)}${snapshot.maxBuilds ? `, max builds ${snapshot.maxBuilds}` : ""}${snapshot.stoppedByUser ? ", STOPPED BY USER" : ""}`);
  for (const p of snapshot.parts) {
    console.log(`  ${p.name}: ${p.sizeMm.join("x")} mm, ${(p.volumeMm3 / 1000).toFixed(2)} cm3, x${p.quantity}${p.mandatory ? ", mandatory" : ""}, priority ${p.priority}, ${p.orientation}${p.unit ? `, unit ${p.unit}` : ""}`);
  }
  if (snapshot.settings.useCages) console.warn("note: the recorded run used sinter cages; the replay does not rebuild them");

  console.log("\n-- recorded --");
  if (snapshot.result) console.log(`placed ${snapshot.result.placed}/${snapshot.result.requested}, ${snapshot.result.iterations} passes, ${(snapshot.result.elapsedMs / 1000).toFixed(1)} s`);
  for (const line of describeDebugBuilds(snapshot)) console.log(line);

  const result = await nestBuilds(parts, snapshot.machine, settings, {}, {
    ...(snapshot.maxBuilds ? { maxBuilds: snapshot.maxBuilds } : {}),
    ...(iterations ? { maxIterations: Number(iterations) } : {}),
  });
  const replay = nestDebugSnapshot({ parts, machine: snapshot.machine, settings, maxBuilds: snapshot.maxBuilds ?? undefined }, result);
  console.log("\n-- replayed with the current engine --");
  console.log(`placed ${result.placed}/${result.requested}, ${result.iterations} passes, ${(result.elapsedMs / 1000).toFixed(1)} s`);
  for (const line of describeDebugBuilds(replay)) console.log(line);
  return 0;
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error(err);
    process.exit(1);
  }
);
