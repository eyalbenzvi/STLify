/** The real sample parts, loaded the way the screens load them (millimetres). */

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { MeshData } from "@/lib/geometry/meshData";
import { loadStlBuffer, toMillimetres } from "@/lib/parts/intake";

export const SAMPLE_NAMES = [
  "trimesh_featuretype",
  "trimesh_idler_riser",
  "trimesh_plate_holes",
  "trimesh_adis16480_housing",
  "trimesh_tray_bottom",
  "trimesh_busted_broken_mesh",
  "trimesh_multibody",
  "nasa_mars2020_wheel",
  "nasa_mars2020_sample_tube",
  "nasa_fablab_artifact",
] as const;

export function samplePart(name: string): MeshData {
  const buf = readFileSync(join(process.cwd(), "test-assets/mjf-samples", `${name}.stl`));
  const part = loadStlBuffer(name, buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer);
  return toMillimetres(part.rawMesh, part.guess.confident ? "mm" : part.guess.suggested);
}
