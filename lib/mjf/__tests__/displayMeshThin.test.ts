import { describe, expect, it } from "vitest";
import type { MeshData } from "@/lib/geometry/meshData";
import { meshDataBounds } from "@/lib/geometry/meshData";
import { displayProxy } from "../displayMesh";

/** A thin wall: two dense, facing skins `gap` mm apart (no rim needed for a proxy). */
function thinWall(size: number, cells: number, gap: number): MeshData {
  const positions: number[] = [];
  const indices: number[] = [];
  for (const [z, flip] of [[0, true], [gap, false]] as const) {
    const base = positions.length / 3;
    for (let j = 0; j <= cells; j++) for (let i = 0; i <= cells; i++) positions.push((i / cells) * size, (j / cells) * size, z);
    for (let j = 0; j < cells; j++) {
      for (let i = 0; i < cells; i++) {
        const a = base + i + (cells + 1) * j, b = a + 1, c = a + cells + 1, d = c + 1;
        if (flip) indices.push(a, c, b, b, c, d);
        else indices.push(a, b, c, b, d, c);
      }
    }
  }
  return { positions: Float32Array.from(positions), indices: Uint32Array.from(indices) };
}

describe("display proxy of thin-walled parts", () => {
  it("keeps the two skins of a thin wall apart instead of averaging them into one sheet", () => {
    // 20,000 triangles reduced to about 600: the cells are ~8 mm, the wall 1 mm.
    const proxy = displayProxy(thinWall(100, 70, 1), 600);
    expect(proxy.indices.length / 3).toBeLessThan(1200);
    const zs = new Set<number>();
    for (let v = 2; v < proxy.positions.length; v += 3) zs.add(Math.round(proxy.positions[v] * 1000) / 1000);
    // Every vertex still lies on one of the two original skins.
    expect([...zs].sort()).toEqual([0, 1]);
    const b = meshDataBounds(proxy);
    expect(b.max.z - b.min.z).toBeCloseTo(1, 5);
    // And both skins are still there, facing opposite ways.
    let up = 0, down = 0;
    const p = proxy.positions, idx = proxy.indices;
    for (let t = 0; t < idx.length; t += 3) {
      const a = idx[t] * 3, bb = idx[t + 1] * 3, c = idx[t + 2] * 3;
      const nz = (p[bb] - p[a]) * (p[c + 1] - p[a + 1]) - (p[bb + 1] - p[a + 1]) * (p[c] - p[a]);
      if (nz > 0) up++;
      else if (nz < 0) down++;
    }
    expect(up).toBeGreaterThan(100);
    expect(down).toBeGreaterThan(100);
  });
});
