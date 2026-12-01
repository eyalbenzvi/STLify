/**
 * Order completeness (F-34) and per-copy identifiers (the nesting half of
 * F-02).
 *
 * Completeness answers one question at export time: for every order
 * reference, were all the copies that were asked for placed in the planned
 * builds? Copies travelling inside a kit block or a sinter cage count.
 *
 * Identifiers give every exported copy a unique text ("1042-003") and a row
 * in the build sheet that ties text, copy, order, build and position
 * together. They are assigned whether or not the text is also engraved:
 * engraving needs the label geometry of the part-preparation package and
 * plugs in through `LabelEngraver`.
 */

import type { MeshData } from "@/lib/geometry/meshData";
import type { PerInstanceMesh } from "./exportBuild";
import type { BuildResult, NestPart, NestResult, Placement } from "./types";

export interface OrderPartLine {
  partId: string;
  name: string;
  requested: number;
  placed: number;
  missing: number;
  /** Why the missing copies were left out, where the run said so. */
  reasonHe: string | null;
}

export interface OrderLine {
  orderRef: string;
  requested: number;
  placed: number;
  missing: number;
  /** 1-based numbers of the builds that hold copies of this order. */
  builds: number[];
  parts: OrderPartLine[];
}

/** What is inside a composite (kit block or cage), by original part id. */
function insideOf(result: NestResult): Map<string, { partId: string; count: number }[]> {
  const out = new Map<string, { partId: string; count: number }[]>();
  for (const c of result.cages ?? []) out.set(c.cageId, c.contents);
  for (const k of result.kits ?? []) out.set(k.kitId, k.contents);
  return out;
}

/** Copies of every original part per build, composites counted by their contents. */
export function placedPerBuild(result: NestResult): Map<string, number>[] {
  const inside = insideOf(result);
  return result.builds.map((b) => {
    const counts = new Map<string, number>();
    for (const pl of b.placements) {
      for (const c of inside.get(pl.partId) ?? [{ partId: pl.partId, count: 1 }]) counts.set(c.partId, (counts.get(c.partId) ?? 0) + c.count);
    }
    return counts;
  });
}

/**
 * One line per order reference that at least one part carries. `parts` are
 * the rows as ordered (quantity = copies asked for).
 */
export function orderCompleteness(parts: Pick<NestPart, "id" | "name" | "quantity" | "orderRef">[], result: NestResult): OrderLine[] {
  const perBuild = placedPerBuild(result);
  const reason = new Map(result.unplaced.map((u) => [u.partId, u.reasonHe]));
  const lines = new Map<string, OrderLine>();
  for (const p of parts) {
    const orderRef = p.orderRef?.trim();
    const requested = Math.max(0, Math.floor(p.quantity));
    if (!orderRef || requested === 0) continue;
    const line = lines.get(orderRef) ?? { orderRef, requested: 0, placed: 0, missing: 0, builds: [], parts: [] };
    let placed = 0;
    perBuild.forEach((counts, i) => {
      const n = counts.get(p.id) ?? 0;
      if (n > 0) {
        placed += n;
        if (!line.builds.includes(i + 1)) line.builds.push(i + 1);
      }
    });
    const missing = Math.max(0, requested - placed);
    line.requested += requested;
    line.placed += placed;
    line.missing += missing;
    line.parts.push({ partId: p.id, name: p.name, requested, placed, missing, reasonHe: missing > 0 ? (reason.get(p.id) ?? null) : null });
    lines.set(orderRef, line);
  }
  return [...lines.values()].map((l) => ({ ...l, builds: l.builds.sort((a, b) => a - b) })).sort((a, b) => a.orderRef.localeCompare(b.orderRef, "he", { numeric: true }));
}

// --- Per-copy identifiers ----------------------------------------------------

export interface LabelOptions {
  /** `{ORDER}` order reference, `{N}` running number, `{BUILD}` build number. */
  pattern: string;
  /** First running number. */
  start: number;
}

export interface CopyId {
  id: string;
  partId: string;
  /** 0-based copy number of the part. */
  instance: number;
  orderRef: string;
  /** 0-based build index. */
  buildIndex: number;
  /** 1-based row of the copy in the build's placements file. */
  index: number;
  /** Min corner of the copy in the build, mm. */
  positionMm: [number, number, number];
}

export interface CopyIdTable {
  rows: CopyId[];
  notesHe: string[];
}

/** Only what stays legible in a small engraving: Latin capitals, digits, hyphen. */
const cleanId = (s: string): string => s.toUpperCase().replace(/[^A-Z0-9-]/g, "");
const hasHebrew = (s: string): boolean => /[֐-׿]/.test(s);

/** The largest number of copies identified in one export. */
export const MAX_COPY_IDS = 500;

/**
 * A unique identifier for every placed copy of the given builds. `builds`
 * must be the builds as exported (kit blocks taken apart). The running
 * number counts per order reference, so "1042-001 … 1042-064" stays dense;
 * without `{ORDER}` in the pattern it counts over everything. An order
 * reference written in Hebrew cannot be engraved legibly: the build number
 * stands in for it, and a note says so.
 */
export function assignCopyIds(builds: BuildResult[], parts: NestPart[], options: LabelOptions): CopyIdTable {
  const byId = new Map(parts.map((p) => [p.id, p]));
  const pattern = options.pattern.trim() || "{ORDER}-{N}";
  const perOrder = pattern.includes("{ORDER}");
  const counters = new Map<string, number>();
  const used = new Set<string>();
  const hebrewOrders = new Set<string>();
  const rows: CopyId[] = [];
  const total = builds.reduce((n, b) => n + b.placements.length, 0);
  const width = Math.max(3, String(options.start + total).length);
  for (const build of builds) {
    build.placements.forEach((pl: Placement, i) => {
      const part = byId.get(pl.partId);
      const orderRef = part?.orderRef?.trim() ?? "";
      const buildNo = String(build.index + 1);
      let order = orderRef;
      if (hasHebrew(orderRef)) {
        hebrewOrders.add(orderRef);
        order = `B${buildNo}`;
      }
      order = cleanId(order) || `B${buildNo}`;
      const scope = perOrder ? order : "";
      let n = counters.get(scope) ?? options.start;
      let id = "";
      // The pattern may not contain {N} at all; uniqueness is still owed.
      for (let guard = 0; guard < 100000; guard++, n++) {
        id = cleanId(pattern.replace(/\{ORDER\}/g, order).replace(/\{BUILD\}/g, buildNo).replace(/\{N\}/g, String(n).padStart(width, "0")));
        if (!pattern.includes("{N}")) id = `${id}-${String(n).padStart(width, "0")}`;
        if (id && !used.has(id)) break;
      }
      counters.set(scope, n + 1);
      used.add(id);
      rows.push({ id, partId: pl.partId, instance: pl.instance, orderRef, buildIndex: build.index, index: i + 1, positionMm: [pl.boundsMm.min[0], pl.boundsMm.min[1], pl.boundsMm.min[2]] });
    });
  }
  const notesHe = [...hebrewOrders].map((o) => `מספר ההזמנה '${o}' כולל אותיות בעברית, שלא נקראות בהדפסה קטנה. במקומן נכתב מספר העוגה.`);
  return { rows, notesHe };
}

/** "1042-001, 1042-002, … (64 מזהים)". */
export function sampleIdsHe(table: CopyIdTable): string {
  const ids = table.rows.map((r) => r.id);
  if (ids.length === 0) return "אין עותקים לסימון.";
  const head = ids.slice(0, 2).join(", ");
  return `לדוגמה: ${head}${ids.length > 2 ? ", …" : ""} (${ids.length} מזהים)`;
}

/**
 * The label geometry this module needs from the part-preparation package:
 * engrave `text` on a copy that already stands at its build position.
 * Returns the changed mesh, or null when the part has no prepared label
 * area or the text does not fit — the copy is then written unmarked.
 */
export type LabelEngraver = (mesh: MeshData, text: string, part: NestPart, placement: Placement) => MeshData | null;

/**
 * The export hook that engraves each copy's identifier. `onResult` hears,
 * per copy, whether it was marked — for the "61 of 64 marked" line.
 */
export function labelHook(table: CopyIdTable, buildIndex: number, engrave: LabelEngraver, onResult?: (row: CopyId, marked: boolean) => void): PerInstanceMesh {
  const byCopy = new Map(table.rows.filter((r) => r.buildIndex === buildIndex).map((r) => [`${r.partId}#${r.instance}`, r]));
  return (part, placement, mesh) => {
    const row = byCopy.get(`${placement.partId}#${placement.instance}`);
    if (!row) return mesh;
    const marked = engrave(mesh, row.id, part, placement);
    onResult?.(row, marked !== null);
    return marked ?? mesh;
  };
}
