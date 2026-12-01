/**
 * Debug snapshot of a nesting run.
 *
 * When a build looks wrong the question is always "what exactly went in and
 * what came out". This module writes that down in a form that can be sent
 * to a developer and replayed headlessly (`npm run nest:replay`):
 *
 *  - `snapshot`: plain JSON, a few kilobytes, no geometry — small enough to
 *    paste into a message. It carries each part's size, volume and a
 *    fingerprint of its mesh, so a replay against the original STL files can
 *    tell whether it is looking at the same geometry.
 *  - `package`: the same JSON plus every part as an STL in millimetres, in a
 *    ZIP. Self-contained: the replay needs nothing else.
 *
 * Nothing here is sent anywhere; the operator decides what to share.
 */

import { meshDataToBinaryStl } from "@/lib/export/stlData";
import { createZip, type ZipEntry } from "@/lib/export/zip";
import type { MeshData } from "@/lib/geometry/meshData";
import { meshDataBounds, meshDataTriangleCount, meshDataVolume } from "@/lib/geometry/meshData";
import type { MjfMachineProfile } from "@/lib/mjf/profiles";
import type { MjfNestSettings } from "./settings";
import type { NestPart, NestResult } from "./types";

export const NEST_DEBUG_FORMAT = "stlify-nest-debug/1";

export interface NestDebugPart {
  id: string;
  name: string;
  /** Name of the part's STL inside the debug package. */
  file: string;
  /** Unit the operator chose for the source file, when known. */
  unit?: string;
  quantity: number;
  mandatory: boolean;
  priority: number;
  dueDate?: string;
  orientation: string;
  sameOrientation?: boolean;
  maxThicknessMm?: number;
  solidEnvelope?: boolean;
  /** Bounding box as nested, mm. */
  sizeMm: [number, number, number];
  volumeMm3: number;
  triangles: number;
  /** Fingerprint of the vertex data as nested. */
  meshHash: string;
}

export interface NestDebugBuild {
  index: number;
  densityPct: number;
  heightMm: number;
  closedBy: string | null;
  spacingViolations: number;
  interlocked: number;
  /** Copies per part id. */
  counts: Record<string, number>;
  /** One row per copy: [part index, instance, orientation index, x, y, z]. */
  placements: number[][];
}

export interface NestDebugSnapshot {
  format: typeof NEST_DEBUG_FORMAT;
  createdAt: string;
  app: { commit: string | null; page?: string };
  device?: { userAgent?: string; cores?: number; memoryGb?: number };
  machine: MjfMachineProfile;
  materialId?: string;
  settings: MjfNestSettings;
  maxBuilds: number | null;
  /** True when the operator stopped the search before it finished. */
  stoppedByUser?: boolean;
  parts: NestDebugPart[];
  result: {
    requested: number;
    placed: number;
    iterations: number;
    elapsedMs: number;
    unplaced: { partId: string; count: number; reason: string }[];
    builds: NestDebugBuild[];
  } | null;
}

/** FNV-1a over the raw vertex bytes: cheap, and enough to tell meshes apart. */
export function meshFingerprint(mesh: MeshData): string {
  const bytes = new Uint8Array(mesh.positions.buffer, mesh.positions.byteOffset, mesh.positions.byteLength);
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) h = Math.imul(h ^ bytes[i], 0x01000193);
  return `${(h >>> 0).toString(16).padStart(8, "0")}-${bytes.length}`;
}

const round = (v: number, digits = 3): number => {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
};

export interface NestDebugInput {
  parts: NestPart[];
  machine: MjfMachineProfile;
  settings: MjfNestSettings;
  maxBuilds?: number;
  materialId?: string;
  /** Unit chosen per part id. */
  units?: Record<string, string>;
  stoppedByUser?: boolean;
  app?: NestDebugSnapshot["app"];
  device?: NestDebugSnapshot["device"];
  createdAt?: string;
}

export function nestDebugSnapshot(input: NestDebugInput, result: NestResult | null): NestDebugSnapshot {
  const index = new Map(input.parts.map((p, i) => [p.id, i]));
  const parts: NestDebugPart[] = input.parts.map((p, i) => {
    const b = meshDataBounds(p.mesh);
    return {
      id: p.id,
      name: p.name,
      file: `parts/${String(i + 1).padStart(3, "0")}.stl`,
      unit: input.units?.[p.id],
      quantity: p.quantity,
      mandatory: p.mandatory,
      priority: p.priority,
      dueDate: p.dueDate,
      orientation: p.orientation,
      sameOrientation: p.sameOrientation,
      maxThicknessMm: p.maxThicknessMm,
      solidEnvelope: p.solidEnvelope,
      sizeMm: [round(b.max.x - b.min.x), round(b.max.y - b.min.y), round(b.max.z - b.min.z)],
      volumeMm3: round(p.volumeMm3 ?? Math.abs(meshDataVolume(p.mesh)), 1),
      triangles: meshDataTriangleCount(p.mesh),
      meshHash: meshFingerprint(p.mesh),
    };
  });
  return {
    format: NEST_DEBUG_FORMAT,
    createdAt: input.createdAt ?? new Date().toISOString(),
    app: input.app ?? { commit: null },
    device: input.device,
    machine: input.machine,
    materialId: input.materialId,
    settings: input.settings,
    maxBuilds: input.maxBuilds ?? null,
    stoppedByUser: input.stoppedByUser,
    parts,
    result: result && {
      requested: result.requested,
      placed: result.placed,
      iterations: result.iterations,
      elapsedMs: Math.round(result.elapsedMs),
      unplaced: result.unplaced.map((u) => ({ partId: u.partId, count: u.count, reason: u.reason })),
      builds: result.builds.map((b) => {
        const counts: Record<string, number> = {};
        for (const p of b.placements) counts[p.partId] = (counts[p.partId] ?? 0) + 1;
        return {
          index: b.index,
          densityPct: round(b.densityPct),
          heightMm: round(b.heightMm, 1),
          closedBy: b.closedBy,
          spacingViolations: b.spacingViolations.length,
          interlocked: b.interlocked.length,
          counts,
          // Parts the run created itself (sinter cages) have no input row.
          placements: b.placements.map((p) => [
            index.get(p.partId) ?? -1,
            p.instance,
            p.orientationIndex,
            round(p.translationMm[0], 2),
            round(p.translationMm[1], 2),
            round(p.translationMm[2], 2),
          ]),
        };
      }),
    },
  };
}

/** The snapshot plus every part's geometry, as one ZIP. */
export async function buildNestDebugPackage(snapshot: NestDebugSnapshot, parts: NestPart[]): Promise<Blob> {
  const entries: ZipEntry[] = [
    { name: "debug.json", data: new TextEncoder().encode(JSON.stringify(snapshot, null, 1)) },
  ];
  for (let i = 0; i < parts.length; i++) {
    const stl = await meshDataToBinaryStl(parts[i].mesh).arrayBuffer();
    entries.push({ name: snapshot.parts[i].file, data: new Uint8Array(stl) });
  }
  return createZip(entries);
}

/** One line per build, for comparing a recorded run with a replay. */
export function describeDebugBuilds(snapshot: NestDebugSnapshot): string[] {
  if (!snapshot.result) return ["(no result recorded)"];
  const name = new Map(snapshot.parts.map((p) => [p.id, p.name]));
  const lines = snapshot.result.builds.map((b) => {
    const counts = Object.entries(b.counts).map(([id, n]) => `${name.get(id) ?? id} x${n}`).join(", ");
    return `build ${b.index + 1}: ${b.placements.length} parts, density ${b.densityPct.toFixed(2)}%, height ${b.heightMm} mm, closed by ${b.closedBy ?? "-"} | ${counts}`;
  });
  for (const u of snapshot.result.unplaced) lines.push(`not placed: ${name.get(u.partId) ?? u.partId} x${u.count} (${u.reason})`);
  return lines;
}
