/**
 * Live checks for the manual build editor (F-09).
 *
 * While a part is dragged its position is tested on the collision grid on
 * every pointer move — the same test the search uses, tens of microseconds —
 * so the operator sees "fits / too close" without a round trip to the
 * worker. The exact mesh check runs once, on drop (engine `checkPlacement`).
 *
 * Everything here is plain data in, plain data out: positions are lattice
 * voxels of the usable chamber, exactly as the engine stores them.
 */

import { Container } from "./container";
import type { EditRecord, NestFrame } from "./engine";
import { multiply3 } from "./extraOrientations";
import type { PartMask } from "./partMask";

export const editKey = (r: { partId: string; instance: number }): string => `${r.partId}#${r.instance}`;

export interface LiveCheck {
  ok: boolean;
  /** What is wrong, when something is. */
  reason: null | "bounds" | "zone" | "spacing";
  /** The closest other part, by bounding box, and that gap in mm. */
  nearest: { key: string; gapMm: number } | null;
}

interface Grids {
  bodies: Container;
  keepOuts: Container;
  zones: Container;
}

/** The chamber with everything but one part stamped in. */
function gridsWithout(frame: NestFrame, records: EditRecord[], key: string): Grids {
  const make = (): Container => new Container(frame.nx, frame.ny, frame.nz, frame.pad);
  const grids = { bodies: make(), keepOuts: make(), zones: make() };
  for (const { box } of frame.zoneBoxes) grids.zones.stampBox(box[0], box[1], box[2], box[3], box[4], box[5]);
  for (const r of records) {
    if (editKey(r) === key || !inside(frame, r.mask, r.ox, r.oy, r.oz)) continue;
    grids.bodies.stamp(r.mask.body, r.ox, r.oy, r.oz);
    if (r.mask.keepOut) grids.keepOuts.stamp(r.mask.keepOut, r.ox - r.mask.haloPad, r.oy - r.mask.haloPad, r.oz - r.mask.haloPad);
  }
  return grids;
}

function inside(frame: NestFrame, mask: PartMask, ox: number, oy: number, oz: number): boolean {
  const d = mask.bodyDims;
  return ox >= 0 && oy >= 0 && oz >= 0 && ox + d.nx <= frame.nx && oy + d.ny <= frame.ny && oz + d.nz <= frame.nz;
}

/** Grids are rebuilt only when the draft or the moving part changes. */
const gridCache = new WeakMap<EditRecord[], Map<string, Grids>>();

/**
 * Test one part of `records` at a lattice position (and optionally with a
 * different mask, when it is being turned).
 */
export function liveCheck(frame: NestFrame, records: EditRecord[], key: string, ox: number, oy: number, oz: number, mask?: PartMask): LiveCheck {
  const self = records.find((r) => editKey(r) === key);
  if (!self) return { ok: false, reason: "bounds", nearest: null };
  const m = mask ?? self.mask;
  let nearest: LiveCheck["nearest"] = null;
  for (const r of records) {
    if (r === self) continue;
    const a = [ox, oy, oz], ad = [m.bodyDims.nx, m.bodyDims.ny, m.bodyDims.nz];
    const b = [r.ox, r.oy, r.oz], bd = [r.mask.bodyDims.nx, r.mask.bodyDims.ny, r.mask.bodyDims.nz];
    let sq = 0;
    for (let i = 0; i < 3; i++) {
      const gap = Math.max(a[i] - (b[i] + bd[i]), b[i] - (a[i] + ad[i]), 0);
      sq += gap * gap;
    }
    const gapMm = Math.sqrt(sq) * frame.h;
    if (!nearest || gapMm < nearest.gapMm) nearest = { key: editKey(r), gapMm };
  }
  if (!inside(frame, m, ox, oy, oz)) return { ok: false, reason: "bounds", nearest };
  let byKey = gridCache.get(records);
  if (!byKey) gridCache.set(records, (byKey = new Map()));
  let grids = byKey.get(key);
  if (!grids) byKey.set(key, (grids = gridsWithout(frame, records, key)));
  if (grids.zones.collides(m.body, ox, oy, oz)) return { ok: false, reason: "zone", nearest };
  const hp = m.haloPad;
  if (grids.bodies.collides(m.halo, ox - hp, oy - hp, oz - hp) || grids.keepOuts.collides(m.body, ox, oy, oz)) {
    return { ok: false, reason: "spacing", nearest };
  }
  return { ok: true, reason: null, nearest };
}

/** Row-major quarter turns about the chamber's X, Y and Z axes. */
export const QUARTER_TURNS: Record<"x" | "y" | "z", number[]> = {
  x: [1, 0, 0, 0, 0, -1, 0, 1, 0],
  y: [0, 0, 1, 0, 1, 0, -1, 0, 0],
  z: [0, -1, 0, 1, 0, 0, 0, 0, 1],
};

/** `rotation` followed by a quarter turn about a chamber axis, snapped to clean numbers. */
export function turned(rotation: number[], axis: "x" | "y" | "z"): number[] {
  return multiply3(QUARTER_TURNS[axis], rotation).map((v) => (Math.abs(v) < 1e-9 ? 0 : Math.abs(Math.abs(v) - 1) < 1e-9 ? Math.sign(v) : v));
}

/**
 * Where a part lands when it is turned in place: the new box keeps the old
 * box's centre (snapped to the lattice) and is pushed back inside the
 * usable chamber if the turn swung it out.
 */
export function turnedPosition(frame: NestFrame, record: EditRecord, mask: PartMask): { ox: number; oy: number; oz: number } {
  const d0 = record.mask.bodyDims, d1 = mask.bodyDims;
  const fit = (o: number, n0: number, n1: number, limit: number): number => Math.max(0, Math.min(limit - n1, Math.round(o + (n0 - n1) / 2)));
  return {
    ox: fit(record.ox, d0.nx, d1.nx, frame.nx),
    oy: fit(record.oy, d0.ny, d1.ny, frame.ny),
    oz: fit(record.oz, d0.nz, d1.nz, frame.nz),
  };
}
