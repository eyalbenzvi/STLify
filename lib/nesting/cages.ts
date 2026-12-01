/**
 * Sinter cages for small parts.
 *
 * A 6 mm clip is easy to print and easy to lose: it falls through the
 * unpacking station's grate or disappears in the blasting cabinet. The
 * standard shop answer is a "sinter box" — a printed cage around a handful
 * of small parts, unpacked and blasted as one object.
 *
 * Here that is three steps: nest the small parts into cage-sized mini
 * chambers with the ordinary engine, build a barred box around each result,
 * and hand the cage plus its contents to the main nest as ONE part.
 *
 * The opening between bars is derived from the parts: a part can only slip
 * through a square hole if its two smallest dimensions both fit, so the
 * opening is kept below the smallest "middle" dimension of the contents.
 * Parts too small for even a 2 mm opening (the minimum that still lets
 * powder out) are not caged, and the caller is told.
 */

import type { GeometryKernel, Contour } from "@/lib/geometry/kernel";
import type { MeshData } from "@/lib/geometry/meshData";
import { meshDataBounds, meshDataVolume } from "@/lib/geometry/meshData";
import type { MjfMachineProfile } from "@/lib/mjf/profiles";
import type { MjfNestSettings } from "./settings";
import { nestBuilds, type NestOptions } from "./engine";
import { placeMesh } from "./exportBuild";
import type { CageInfo, NestHooks, NestPart, NestResult, UnplacedPart } from "./types";

/** Largest opening used however large the contents are, mm. */
const MAX_CAGE_OPENING_MM = 8;

/**
 * Opening between the bars for a set of parts (F-05): below the MIDDLE
 * dimension of the smallest part by the clearance — a part can only slip
 * through a square hole when its two smaller dimensions both fit — and never
 * below the smallest opening that can still be cleaned. Null when a part is
 * too small for that.
 */
export function cageOpening(middleDimsMm: number[], settings: Pick<MjfNestSettings, "cageMinOpeningMm" | "cageOpeningClearanceMm">): number | null {
  if (middleDimsMm.length === 0) return null;
  const opening = Math.min(MAX_CAGE_OPENING_MM, Math.min(...middleDimsMm) - settings.cageOpeningClearanceMm);
  return opening + 1e-9 >= settings.cageMinOpeningMm ? opening : null;
}

function sortedDims(mesh: MeshData): [number, number, number] {
  const b = meshDataBounds(mesh);
  return [b.max.x - b.min.x, b.max.y - b.min.y, b.max.z - b.min.z].sort((p, q) => p - q) as [number, number, number];
}

/** Hole positions and size along an inner length, never wider than `opening`. */
function holeRow(inner: number, opening: number, bar: number): { starts: number[]; size: number } {
  const n = Math.max(1, Math.ceil((inner + bar) / (opening + bar)));
  const size = (inner + bar) / n - bar;
  const starts: number[] = [];
  for (let i = 0; i < n; i++) starts.push(i * (size + bar));
  return { starts, size };
}

/**
 * A closed, barred box with inner size `inner`, its outer min corner at the
 * origin. Built as a shell minus three families of through-holes, so it is
 * one clean manifold body.
 */
export function buildCageMesh(
  kernel: GeometryKernel,
  inner: { x: number; y: number; z: number },
  barMm: number,
  openingMm: number
): MeshData {
  const t = barMm;
  const outer = { x: inner.x + 2 * t, y: inner.y + 2 * t, z: inner.z + 2 * t };
  let cage = kernel.box(outer.x, outer.y, outer.z, false);
  cage = cage.subtract(kernel.box(inner.x, inner.y, inner.z, false).translate(t, t, t));

  const rx = holeRow(inner.x, openingMm, t);
  const ry = holeRow(inner.y, openingMm, t);
  const rz = holeRow(inner.z, openingMm, t);
  const squares = (us: number[], uSize: number, vs: number[], vSize: number, map: (u: number, v: number) => [number, number]): Contour[] => {
    const out: Contour[] = [];
    for (const u of us) {
      for (const v of vs) {
        out.push([map(u, v), map(u + uSize, v), map(u + uSize, v + vSize), map(u, v + vSize)]);
      }
    }
    return out;
  };
  const pad = 1;
  // Holes through the top and bottom (prisms along Z).
  cage = cage.subtract(
    kernel.extrude(squares(rx.starts, rx.size, ry.starts, ry.size, (u, v) => [u + t, v + t]), outer.z + pad * 2).translate(0, 0, -pad)
  );
  // Holes through the X faces: an extrusion along Z turned onto X maps
  // (u, v, w) to (w, v, −u), so the Z position goes in as −u.
  cage = cage.subtract(
    kernel
      .extrude(squares(rz.starts, rz.size, ry.starts, ry.size, (u, v) => [-(u + t), v + t]), outer.x + pad * 2)
      .rotate(0, 90, 0)
      .translate(-pad, 0, 0)
  );
  // Holes through the Y faces: turned onto Y maps (u, v, w) to (u, w, −v).
  cage = cage.subtract(
    kernel
      .extrude(squares(rx.starts, rx.size, rz.starts, rz.size, (u, v) => [u + t, -(v + t)]), outer.y + pad * 2)
      .rotate(-90, 0, 0)
      .translate(0, -pad, 0)
  );
  try {
    if (cage.status() !== "NoError" || cage.isEmpty()) throw new Error("בניית הכלוב נכשלה");
    return cage.toMeshData();
  } finally {
    cage.dispose();
  }
}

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

export interface CagePlan {
  /** Composite parts, one per cage. */
  cageParts: NestPart[];
  cages: CageInfo[];
  /** Parts left for the main nest (large parts, and small ones not caged). */
  rest: NestPart[];
  /** Small parts that could not be caged, with the reason. */
  notCaged: UnplacedPart[];
  notesHe: string[];
}

/** Pack every part under the size threshold into cages. */
export async function planCages(
  kernel: GeometryKernel,
  parts: NestPart[],
  settings: MjfNestSettings
): Promise<CagePlan> {
  const small: NestPart[] = [];
  const rest: NestPart[] = [];
  const notesHe: string[] = [];
  const middles: number[] = [];
  for (const part of parts) {
    const d = sortedDims(part.mesh);
    if (part.quantity <= 0 || d[2] >= settings.cageMaxPartMm) {
      rest.push(part);
    } else if (cageOpening([d[1]], settings) === null) {
      // Would slip through the smallest opening that can still be cleaned.
      rest.push(part);
      notesHe.push(
        `החלק '${part.name}' לא הוכנס לכלוב: הממד האמצעי שלו ${d[1].toFixed(1)} מ״מ, ופתח שאפשר לנקות דרכו הוא ${settings.cageMinOpeningMm} מ״מ לפחות. הוא ייפול דרך הפתח. הדפיסו אותו מחובר לעץ, או בלי כלוב.`
      );
    } else {
      small.push(part);
      middles.push(d[1]);
    }
  }
  if (small.length === 0) return { cageParts: [], cages: [], rest, notCaged: [], notesHe };
  let opening = cageOpening(middles, settings) as number;
  if (settings.cageOpeningManualMm > 0) {
    opening = Math.max(settings.cageMinOpeningMm, settings.cageOpeningManualMm);
    const smallest = Math.min(...middles);
    if (opening >= smallest) notesHe.push(`פתח של ${opening} מ״מ גדול מהחלק הקטן ביותר (${smallest.toFixed(1)} מ״מ). הוא עלול לצאת מהכלוב.`);
  }

  // Parts keep at least the cage gap from the bars (and the build's spacing
  // from one another).
  const clearance = Math.max(2, settings.cageGapMm);
  const edge = settings.cageInnerMm;
  const miniMachine: MjfMachineProfile = {
    id: "cage",
    nameHe: "כלוב",
    buildVolumeMm: { x: edge, y: edge, z: edge },
    layerHeightMm: 0.08,
    secondsPerLayer: 0,
  };
  const miniSettings: MjfNestSettings = {
    ...settings,
    marginSideMm: clearance,
    marginBottomMm: clearance,
    marginTopMm: clearance,
    maxDensityPct: 100,
    maxBuildHeightMm: 0,
    voxelMm: Math.min(settings.voxelMm, 1),
    searchStepMm: 2,
    timeBudgetSec: 0,
    useCages: false,
    allowNestingInside: true,
  };
  const packed = await nestBuilds(small, miniMachine, miniSettings, {}, { maxIterations: 1, maxBuilds: 500 });

  const byId = new Map(small.map((p) => [p.id, p]));
  const cageParts: NestPart[] = [];
  const cages: CageInfo[] = [];
  for (const build of packed.builds) {
    // Shrink the cage to what it actually holds.
    const used = [0, 0, 0];
    for (const p of build.placements) {
      for (let a = 0; a < 3; a++) used[a] = Math.max(used[a], p.boundsMm.max[a] + clearance);
    }
    const inner = { x: used[0], y: used[1], z: used[2] };
    const t = Math.min(1.5, Math.max(1, settings.cageBarMm));
    const cageMesh = buildCageMesh(kernel, inner, t, opening);
    const meshes: MeshData[] = [cageMesh];
    const counts = new Map<string, number>();
    let volume = Math.abs(meshDataVolume(cageMesh));
    let mandatory = false;
    let priority = 1;
    for (const p of build.placements) {
      const part = byId.get(p.partId) as NestPart;
      const placed = placeMesh(part.mesh, p);
      // Mini-chamber coordinates are the cage interior; shift by the bar.
      for (let i = 0; i < placed.positions.length; i++) placed.positions[i] += t;
      meshes.push(placed);
      counts.set(p.partId, (counts.get(p.partId) ?? 0) + 1);
      volume += part.volumeMm3 ?? Math.abs(meshDataVolume(part.mesh));
      mandatory = mandatory || part.mandatory;
      priority = Math.max(priority, part.priority);
    }
    const total = build.placements.length;
    const cageId = `cage-${cages.length + 1}`;
    const name = `כלוב ${cages.length + 1} (${total} חלקים)`;
    cageParts.push({
      id: cageId,
      name,
      mesh: mergeMeshes(meshes),
      quantity: 1,
      mandatory,
      priority,
      orientation: "zOnly",
      volumeMm3: volume,
      solidEnvelope: true,
    });
    cages.push({
      cageId,
      name,
      contents: [...counts.entries()].map(([partId, count]) => ({ partId, count })),
      sizeMm: { x: inner.x + 2 * t, y: inner.y + 2 * t, z: inner.z + 2 * t },
      openingMm: opening,
      cageVolumeMm3: Math.abs(meshDataVolume(cageMesh)),
    });
  }
  if (cages.length > 0) {
    const total = cages.reduce((sum, c) => sum + (c.cageVolumeMm3 ?? 0), 0);
    notesHe.push(`${packed.placed} חלקים קטנים נארזו ב-${cages.length} כלובים, עם פתחים של ${opening.toFixed(1)} מ״מ. נפח הכלובים עצמם: ${(total / 1000).toFixed(1)} סמ״ק. כלוב נפתח בחיתוך אחרי הניקוי.`);
  }
  return { cageParts, cages, rest, notCaged: packed.unplaced, notesHe };
}

/**
 * Nest with caging: small parts go into cages first, then cages and the
 * remaining parts are nested together. Counts in the result are in ORIGINAL
 * copies, so "placed 240 of 240" means parts, not cages.
 */
export async function nestWithCages(
  kernel: GeometryKernel,
  parts: NestPart[],
  machine: MjfMachineProfile,
  settings: MjfNestSettings,
  hooks: NestHooks = {},
  options: NestOptions = {}
): Promise<NestResult & { notesHe: string[] }> {
  hooks.onProgress?.(0, "אורז חלקים קטנים לכלובים");
  const plan = await planCages(kernel, parts, settings);
  const nested = [...plan.cageParts, ...plan.rest];
  const cageSize = new Map(plan.cages.map((c) => [c.cageId, c.contents.reduce((s, x) => s + x.count, 0)]));
  const requested = parts.reduce((s, p) => s + Math.max(0, Math.floor(p.quantity)), 0);
  const adapt = (r: NestResult): NestResult => {
    let placed = 0;
    for (const b of r.builds) for (const p of b.placements) placed += cageSize.get(p.partId) ?? 1;
    return { ...r, requested, placed, cages: plan.cages, nestedParts: nested };
  };
  const result = await nestBuilds(
    nested,
    machine,
    settings,
    { ...hooks, onSnapshot: hooks.onSnapshot ? (r) => hooks.onSnapshot?.(adapt(r)) : undefined },
    options
  );
  // A cage that found no room is reported as its contents.
  const unplaced: UnplacedPart[] = [...plan.notCaged];
  for (const u of result.unplaced) {
    const cage = plan.cages.find((c) => c.cageId === u.partId);
    if (!cage) unplaced.push(u);
    else for (const c of cage.contents) unplaced.push({ partId: c.partId, count: c.count, reason: u.reason, reasonHe: u.reasonHe });
  }
  return { ...adapt(result), unplaced, notesHe: plan.notesHe };
}
