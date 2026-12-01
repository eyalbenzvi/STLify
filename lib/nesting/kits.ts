/**
 * Kits (F-08): parts that belong together are nested into one compact block
 * first, and the block is then placed in a build as ONE part. A kit can
 * therefore never be split between builds, and its parts come out of the
 * powder side by side.
 *
 * The block is a composite part for the engine and the editor. For the
 * export and the report it is taken apart again (`expandComposites`), so
 * every member is written as its own object with its own position.
 */

import type { GeometryKernel } from "@/lib/geometry/kernel";
import type { MeshData } from "@/lib/geometry/meshData";
import { meshDataBounds, meshDataVolume } from "@/lib/geometry/meshData";
import type { MjfMachineProfile } from "@/lib/mjf/profiles";
import { planCages } from "./cages";
import { nestBuilds, type NestOptions } from "./engine";
import { multiply3 } from "./extraOrientations";
import { placeMesh } from "./exportBuild";
import { wallMargins, type MjfNestSettings } from "./settings";
import type { BuildResult, KitInfo, NestHooks, NestPart, NestResult, Placement, UnplacedPart } from "./types";

/** Prefix of the composite part that stands for a kit. */
export const KIT_ID_PREFIX = "kit:";

function mergeMeshes(meshes: MeshData[]): MeshData {
  let vp = 0, ip = 0;
  for (const m of meshes) {
    vp += m.positions.length;
    ip += m.indices.length;
  }
  const positions = new Float32Array(vp);
  const indices = new Uint32Array(ip);
  vp = 0;
  ip = 0;
  for (const m of meshes) {
    const base = vp / 3;
    positions.set(m.positions, vp);
    for (let i = 0; i < m.indices.length; i++) indices[ip + i] = m.indices[i] + base;
    vp += m.positions.length;
    ip += m.indices.length;
  }
  return { positions, indices };
}

export interface KitPlan {
  /** Composite parts, one per kit. */
  kitParts: NestPart[];
  kits: KitInfo[];
  /** Parts that are not in a (real) kit. */
  rest: NestPart[];
  /** Members of kits that do not fit the chamber as one block. */
  refused: UnplacedPart[];
  notesHe: string[];
}

/** Kits by name, with their member rows (quantity above zero). */
export function groupKits(parts: NestPart[]): Map<string, NestPart[]> {
  const out = new Map<string, NestPart[]>();
  for (const p of parts) {
    const name = p.kitId?.trim();
    if (!name || p.quantity <= 0) continue;
    out.set(name, [...(out.get(name) ?? []), p]);
  }
  return out;
}

/**
 * Nest every kit into its own block.
 *
 * The members are packed by the ordinary engine into a trial chamber that
 * starts near the kit's own bulk and grows until everything fits in one
 * "build": the smallest trial that holds the kit gives the most compact
 * block. A kit that does not fit even the whole usable chamber is refused
 * as a unit — it is never split.
 */
export async function planKits(parts: NestPart[], machine: MjfMachineProfile, settings: MjfNestSettings, hooks: NestHooks = {}): Promise<KitPlan> {
  const groups = groupKits(parts);
  const rest: NestPart[] = parts.filter((p) => !p.kitId?.trim() || p.quantity <= 0);
  const kitParts: NestPart[] = [];
  const kits: KitInfo[] = [];
  const refused: UnplacedPart[] = [];
  const notesHe: string[] = [];
  const v = machine.buildVolumeMm;
  const [mx0, mx1, my0, my1] = wallMargins(settings);
  const zMax = settings.maxBuildHeightMm > 0 ? Math.min(settings.maxBuildHeightMm, v.z) : v.z;
  const usable = [v.x - mx0 - mx1, v.y - my0 - my1, zMax - settings.marginBottomMm - settings.marginTopMm];

  let done = 0;
  for (const [name, members] of groups) {
    hooks.onProgress?.(0, `אורז ערכות (${++done}/${groups.size})`);
    await hooks.checkpoint?.();
    if (members.length < 2) {
      rest.push(...members);
      notesHe.push(`בערכה '${name}' יש חלק אחד. ערכה נועדה לשני חלקים ומעלה, והיא תקונן כחלק רגיל.`);
      continue;
    }
    const copies = members.reduce((s, p) => s + Math.floor(p.quantity), 0);
    let bulk = 0, longest = 0;
    for (const p of members) {
      const b = meshDataBounds(p.mesh);
      const size = [b.max.x - b.min.x, b.max.y - b.min.y, b.max.z - b.min.z];
      bulk += (size[0] + settings.spacingMm) * (size[1] + settings.spacingMm) * (size[2] + settings.spacingMm) * Math.floor(p.quantity);
      longest = Math.max(longest, ...size);
    }
    const mini: MjfNestSettings = {
      ...settings,
      marginsPerWall: false,
      marginSideMm: 0,
      marginBottomMm: 0,
      marginTopMm: 0,
      maxDensityPct: 100,
      maxBuildHeightMm: 0,
      timeBudgetSec: 0,
      useCages: false,
      zones: [],
      heatEnforce: false,
    };
    let packed: NestResult | null = null;
    let edge = Math.max(Math.cbrt(bulk) * 1.15, Math.min(longest, Math.max(...usable)));
    for (let attempt = 0; attempt < 12; attempt++) {
      if (hooks.shouldStop?.()) break;
      const trial: MjfMachineProfile = {
        ...machine,
        id: "kit",
        buildVolumeMm: { x: Math.min(edge, usable[0]), y: Math.min(edge, usable[1]), z: Math.min(edge, usable[2]) },
      };
      const result = await nestBuilds(members, trial, mini, { shouldStop: hooks.shouldStop }, { maxIterations: 1, maxBuilds: 1 });
      if (result.placed === copies && result.builds.length === 1) {
        packed = result;
        break;
      }
      if (edge >= Math.max(...usable)) break;
      edge *= 1.25;
    }
    if (!packed) {
      const reasonHe = `הערכה '${name}' לא שובצה. גם באריזה הצפופה ביותר היא אינה נכנסת לתא (${usable.map((u) => Math.round(u)).join("×")} מ״מ) כגוש אחד. פצלו אותה לשתי ערכות.`;
      for (const p of members) refused.push({ partId: p.id, count: Math.floor(p.quantity), reason: "kit", reasonHe });
      continue;
    }
    const build = packed.builds[0];
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    for (const pl of build.placements) {
      for (let a = 0; a < 3; a++) {
        lo[a] = Math.min(lo[a], pl.boundsMm.min[a]);
        hi[a] = Math.max(hi[a], pl.boundsMm.max[a]);
      }
    }
    const byId = new Map(members.map((p) => [p.id, p]));
    // Block coordinates: the block's min corner is the origin.
    const inBlock: Placement[] = build.placements.map((pl) => ({
      ...pl,
      translationMm: [pl.translationMm[0] - lo[0], pl.translationMm[1] - lo[1], pl.translationMm[2] - lo[2]],
      boundsMm: {
        min: [pl.boundsMm.min[0] - lo[0], pl.boundsMm.min[1] - lo[1], pl.boundsMm.min[2] - lo[2]],
        max: [pl.boundsMm.max[0] - lo[0], pl.boundsMm.max[1] - lo[1], pl.boundsMm.max[2] - lo[2]],
      },
    }));
    const kitId = `${KIT_ID_PREFIX}${name}`;
    let volume = 0, thickest = 0;
    for (const p of members) {
      volume += (p.volumeMm3 ?? Math.abs(meshDataVolume(p.mesh))) * Math.floor(p.quantity);
      thickest = Math.max(thickest, p.maxThicknessMm ?? 0);
    }
    kitParts.push({
      id: kitId,
      name: `ערכה ${name}`,
      mesh: mergeMeshes(inBlock.map((pl) => placeMesh((byId.get(pl.partId) as NestPart).mesh, pl))),
      quantity: 1,
      mandatory: members.some((p) => p.mandatory),
      priority: Math.max(...members.map((p) => p.priority)),
      dueDate: members.map((p) => p.dueDate).filter((d): d is string => !!d).sort()[0],
      // Turning the block turns its members: only about the vertical when
      // any member cares which way is up, and not at all when one is locked.
      orientation: members.some((p) => p.orientation === "locked") ? "locked" : members.every((p) => p.orientation === "free") ? "free" : "zOnly",
      maxThicknessMm: thickest || undefined,
      volumeMm3: volume,
      solidEnvelope: true,
      keepOrientation: true,
    });
    kits.push({
      kitId,
      name,
      contents: members.map((p) => ({ partId: p.id, count: Math.floor(p.quantity) })),
      sizeMm: { x: hi[0] - lo[0], y: hi[1] - lo[1], z: hi[2] - lo[2] },
      members: inBlock,
    });
  }
  return { kitParts, kits, rest, refused, notesHe };
}

/** A member's placement inside a placed block, in build coordinates. */
function composed(block: Placement, member: Placement): Placement {
  const R = block.rotation, t = block.translationMm;
  const rotation = multiply3(R, member.rotation).map((x) => (Math.abs(x) < 1e-9 ? 0 : Math.abs(Math.abs(x) - 1) < 1e-9 ? Math.sign(x) : x));
  const apply = (p: number[]): [number, number, number] => [
    R[0] * p[0] + R[1] * p[1] + R[2] * p[2] + t[0],
    R[3] * p[0] + R[4] * p[1] + R[5] * p[2] + t[1],
    R[6] * p[0] + R[7] * p[1] + R[8] * p[2] + t[2],
  ];
  const min: [number, number, number] = [Infinity, Infinity, Infinity], max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let c = 0; c < 8; c++) {
    const corner = apply([0, 1, 2].map((a) => ((c >> a) & 1 ? member.boundsMm.max[a] : member.boundsMm.min[a])));
    for (let a = 0; a < 3; a++) {
      min[a] = Math.min(min[a], corner[a]);
      max[a] = Math.max(max[a], corner[a]);
    }
  }
  return {
    partId: member.partId,
    instance: member.instance,
    orientationIndex: member.orientationIndex,
    rotation,
    translationMm: apply(member.translationMm),
    boundsMm: { min, max },
    ...(block.locked ? { locked: true } : {}),
    ...(member.diagonal ? { diagonal: true } : {}),
  };
}

/**
 * A build with its kit blocks taken apart into their members. Everything
 * else (including sinter cages, which are printed as one object) stays.
 */
export function expandKits(build: BuildResult, kits: KitInfo[] | undefined): BuildResult {
  if (!kits || kits.length === 0) return build;
  const byId = new Map(kits.map((k) => [k.kitId, k]));
  if (!build.placements.some((pl) => byId.has(pl.partId))) return build;
  const placements: Placement[] = [];
  for (const pl of build.placements) {
    const kit = byId.get(pl.partId);
    if (!kit) placements.push(pl);
    else for (const m of kit.members) placements.push(composed(pl, m));
  }
  return { ...build, placements };
}

/**
 * Nest with kits and (when switched on) sinter cages: kits and cages are
 * built first, then blocks, cages and the remaining parts are nested
 * together. Counts in the result are in ORIGINAL copies.
 */
export async function nestComposite(
  kernel: GeometryKernel | null,
  parts: NestPart[],
  machine: MjfMachineProfile,
  settings: MjfNestSettings,
  hooks: NestHooks = {},
  options: NestOptions = {}
): Promise<NestResult & { notesHe: string[] }> {
  const kitPlan = await planKits(parts, machine, settings, hooks);
  let cageParts: NestPart[] = [];
  let cages: NonNullable<NestResult["cages"]> = [];
  let rest = kitPlan.rest;
  const notesHe = [...kitPlan.notesHe];
  const unplaced: UnplacedPart[] = [...kitPlan.refused];
  if (settings.useCages && kernel) {
    hooks.onProgress?.(0, "אורז חלקים קטנים לכלובים");
    const plan = await planCages(kernel, kitPlan.rest, settings);
    cageParts = plan.cageParts;
    cages = plan.cages;
    rest = plan.rest;
    notesHe.push(...plan.notesHe);
    unplaced.push(...plan.notCaged);
  }
  const nested = [...kitPlan.kitParts, ...cageParts, ...rest];
  const inside = new Map<string, { partId: string; count: number }[]>();
  for (const k of kitPlan.kits) inside.set(k.kitId, k.contents);
  for (const c of cages) inside.set(c.cageId, c.contents);
  const requested = parts.reduce((s, p) => s + Math.max(0, Math.floor(p.quantity)), 0);
  const composite = kitPlan.kits.length > 0 || cages.length > 0;
  const adapt = (r: NestResult): NestResult => {
    let placed = 0;
    for (const b of r.builds) for (const p of b.placements) placed += inside.get(p.partId)?.reduce((s, c) => s + c.count, 0) ?? 1;
    return {
      ...r,
      requested,
      placed,
      ...(cages.length > 0 ? { cages } : {}),
      ...(kitPlan.kits.length > 0 ? { kits: kitPlan.kits } : {}),
      ...(composite ? { nestedParts: nested } : {}),
    };
  };
  const result = await nestBuilds(nested, machine, settings, { ...hooks, onSnapshot: hooks.onSnapshot ? (r) => hooks.onSnapshot?.(adapt(r)) : undefined }, options);
  // A block or a cage that found no room is reported as its contents.
  for (const u of result.unplaced) {
    const contents = inside.get(u.partId);
    if (!contents) unplaced.push(u);
    else {
      const kit = kitPlan.kits.find((k) => k.kitId === u.partId);
      const reasonHe = kit && u.reason !== "tooLarge" ? `הערכה '${kit.name}' נשארת יחד: ${u.reasonHe}` : u.reasonHe;
      for (const c of contents) unplaced.push({ partId: c.partId, count: c.count, reason: u.reason, reasonHe });
    }
  }
  return { ...adapt(result), unplaced, notesHe };
}
