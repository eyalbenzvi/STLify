/**
 * Small shaded previews of a part, drawn without WebGL.
 *
 * A table of fifty parts cannot afford fifty 3D canvases (browsers cap live
 * WebGL contexts at around sixteen), and a file name alone does not tell an
 * operator which bracket is which. So each part is projected once, from the
 * same three-quarter view the 3D viewer opens with, painted back-to-front
 * on a 2D canvas, and kept as an image.
 *
 * The projection is a pure function (and tested); only the last step touches
 * a canvas.
 */

import type { MeshData } from "@/lib/geometry/meshData";

export interface ThumbnailGeometry {
  /** Screen-space triangles, 6 numbers each, in a [0, 1] box, y down. */
  triangles: Float32Array;
  /** Brightness per triangle, 0..1. */
  shade: Float32Array;
  count: number;
}

const VIEW = (() => {
  // Camera sits up, to the front-left; f points from the camera into the scene.
  const f = norm([0.85, 1.25, -0.8]);
  const right = norm(cross(f, [0, 0, 1]));
  const up = cross(right, f);
  const light = norm([-0.35, -0.6, 0.75]);
  return { f, right, up, light };
})();

function norm(v: number[]): number[] {
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
}
function cross(a: number[], b: number[]): number[] {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

/** Project, cull, shade and depth-sort a mesh for a three-quarter preview. */
export function projectForThumbnail(mesh: MeshData): ThumbnailGeometry {
  const p = mesh.positions;
  const idx = mesh.indices;
  const { f, right, up, light } = VIEW;
  const vertexCount = p.length / 3;
  const sx = new Float32Array(vertexCount);
  const sy = new Float32Array(vertexCount);
  const sz = new Float32Array(vertexCount);
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (let v = 0; v < vertexCount; v++) {
    const x = p[v * 3], y = p[v * 3 + 1], z = p[v * 3 + 2];
    sx[v] = x * right[0] + y * right[1] + z * right[2];
    sy[v] = x * up[0] + y * up[1] + z * up[2];
    sz[v] = x * f[0] + y * f[1] + z * f[2];
    if (sx[v] < minX) minX = sx[v];
    if (sx[v] > maxX) maxX = sx[v];
    if (sy[v] < minY) minY = sy[v];
    if (sy[v] > maxY) maxY = sy[v];
  }
  const span = Math.max(maxX - minX, maxY - minY, 1e-9);
  const offX = (span - (maxX - minX)) / 2;
  const offY = (span - (maxY - minY)) / 2;

  const visible: { t: number; depth: number; shade: number }[] = [];
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3;
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-12) continue;
    nx /= len; ny /= len; nz /= len;
    // Facing away from the camera.
    if (nx * f[0] + ny * f[1] + nz * f[2] >= 0) continue;
    const lit = Math.max(0, nx * light[0] + ny * light[1] + nz * light[2]);
    visible.push({
      t,
      depth: (sz[idx[t]] + sz[idx[t + 1]] + sz[idx[t + 2]]) / 3,
      shade: 0.38 + 0.62 * lit,
    });
  }
  // Painter's algorithm: farthest first.
  visible.sort((a, b) => b.depth - a.depth);
  const triangles = new Float32Array(visible.length * 6);
  const shade = new Float32Array(visible.length);
  visible.forEach((tri, n) => {
    for (let k = 0; k < 3; k++) {
      const v = idx[tri.t + k];
      triangles[n * 6 + k * 2] = (sx[v] - minX + offX) / span;
      // Screen y grows downward.
      triangles[n * 6 + k * 2 + 1] = 1 - (sy[v] - minY + offY) / span;
    }
    shade[n] = tri.shade;
  });
  return { triangles, shade, count: visible.length };
}

function hexToRgb(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!m) return [148, 163, 184];
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

const cache = new WeakMap<MeshData, Map<string, string>>();

/**
 * PNG data URL of a part preview, `sizePx` square (drawn at 2× for sharp
 * display). Returns null where there is no canvas (server render, tests).
 */
export function renderThumbnail(mesh: MeshData, sizePx: number, colorHex: string): string | null {
  if (typeof document === "undefined") return null;
  const key = `${sizePx}|${colorHex}`;
  let byKey = cache.get(mesh);
  if (!byKey) cache.set(mesh, (byKey = new Map()));
  const hit = byKey.get(key);
  if (hit) return hit;
  const canvas = document.createElement("canvas");
  const px = sizePx * 2;
  canvas.width = px;
  canvas.height = px;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  const g = projectForThumbnail(mesh);
  const [r, gr, b] = hexToRgb(colorHex);
  const pad = px * 0.07;
  const scale = px - pad * 2;
  ctx.lineJoin = "round";
  ctx.lineWidth = 0.8;
  for (let n = 0; n < g.count; n++) {
    const s = g.shade[n];
    const color = `rgb(${Math.round(r * s)},${Math.round(gr * s)},${Math.round(b * s)})`;
    ctx.fillStyle = color;
    // Stroking in the fill colour closes the hairline gaps between triangles.
    ctx.strokeStyle = color;
    ctx.beginPath();
    ctx.moveTo(pad + g.triangles[n * 6] * scale, pad + g.triangles[n * 6 + 1] * scale);
    ctx.lineTo(pad + g.triangles[n * 6 + 2] * scale, pad + g.triangles[n * 6 + 3] * scale);
    ctx.lineTo(pad + g.triangles[n * 6 + 4] * scale, pad + g.triangles[n * 6 + 5] * scale);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }
  const url = canvas.toDataURL("image/png");
  byKey.set(key, url);
  return url;
}

/**
 * Shorten a file name from the MIDDLE, keeping its start and its end: the
 * end is where the revision and the extension live, and it is what tells
 * `bracket_left_v3.stl` from `bracket_left_v4.stl`.
 */
export function middleEllipsis(name: string, maxChars: number): string {
  if (name.length <= maxChars) return name;
  const keep = Math.max(4, maxChars - 1);
  const tail = Math.min(Math.ceil(keep * 0.4), 12);
  const head = keep - tail;
  return `${name.slice(0, head)}…${name.slice(name.length - tail)}`;
}
