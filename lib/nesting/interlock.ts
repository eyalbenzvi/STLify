/**
 * Which parts to take out of a build so that nothing in it is locked into
 * a neighbour.
 *
 * Every locked pair needs one of its two parts gone, so this is a vertex
 * cover of the "is locked with" graph. The fewest parts win; among equally
 * small answers the one that costs the job least: never a mandatory part
 * if another choice exists, then lower priority, then the smaller part
 * (it is the easier one to find room for in the next build).
 */

import type { BuildResult, NestPart } from "./types";

export interface PartRef {
  partId: string;
  instance: number;
}

const keyOf = (r: PartRef): string => `${r.partId}#${r.instance}`;

export function minimalInterlockRemoval(build: BuildResult, parts: NestPart[]): PartRef[] {
  const pairs = build.interlocked;
  if (pairs.length === 0) return [];
  const byId = new Map(parts.map((p) => [p.id, p]));
  const refs = new Map<string, PartRef>();
  for (const p of pairs) {
    refs.set(keyOf(p.part), p.part);
    refs.set(keyOf(p.heldBy), p.heldBy);
  }
  const keys = [...refs.keys()];
  const index = new Map(keys.map((k, i) => [k, i]));
  let maxVolume = 1;
  for (const p of parts) maxVolume = Math.max(maxVolume, p.volumeMm3 ?? 0);
  const cost = keys.map((k) => {
    const part = byId.get((refs.get(k) as PartRef).partId);
    if (!part) return 1;
    return (part.mandatory ? 1000 : 0) + part.priority * 10 + (part.volumeMm3 ?? 0) / maxVolume;
  });
  const edges = pairs.map((p) => [index.get(keyOf(p.part)) as number, index.get(keyOf(p.heldBy)) as number]);

  let chosen: number[] = [];
  if (keys.length <= 18) {
    // Small enough to try every subset: fewest parts, then lowest cost.
    let bestCount = Infinity;
    let bestCost = Infinity;
    for (let mask = 1; mask < 1 << keys.length; mask++) {
      let count = 0, total = 0;
      for (let i = 0; i < keys.length; i++) {
        if (mask & (1 << i)) {
          count++;
          total += cost[i];
        }
      }
      if (count > bestCount || (count === bestCount && total >= bestCost)) continue;
      if (edges.every(([a, b]) => mask & (1 << a) || mask & (1 << b))) {
        bestCount = count;
        bestCost = total;
        chosen = keys.map((_, i) => i).filter((i) => mask & (1 << i));
      }
    }
  } else {
    // Greedy: the part that resolves the most pairs per unit of cost.
    const open = new Set(edges.map((_, i) => i));
    while (open.size > 0) {
      const degree = new Map<number, number>();
      for (const e of open) for (const v of edges[e]) degree.set(v, (degree.get(v) ?? 0) + 1);
      let pick = -1;
      let best = -Infinity;
      for (const [v, d] of degree) {
        const score = d / (1 + cost[v]);
        if (score > best) {
          best = score;
          pick = v;
        }
      }
      chosen.push(pick);
      for (const e of [...open]) if (edges[e].includes(pick)) open.delete(e);
    }
  }
  return chosen.map((i) => refs.get(keys[i]) as PartRef);
}
