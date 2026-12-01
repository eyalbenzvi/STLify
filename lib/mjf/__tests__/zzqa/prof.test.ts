import { test } from "vitest";
import { getGeometryKernel } from "@/lib/geometry/kernel";
import { samplePart } from "../sampleParts";
import { checkPart } from "../../checks";
import { lightenPart } from "../../lighten";
import { defaultDesignRulesFor, getMjfMachine, getMjfMaterial } from "../../profiles";

const machine = getMjfMachine("hpJetFusion5620");
function timed(name: string, mesh: Parameters<typeof checkPart>[0]) {
  let last = performance.now(), lastLabel = "start";
  const t0 = last; const parts: string[] = [];
  const r = checkPart(mesh, machine, getMjfMaterial("pa12"), defaultDesignRulesFor("pa12"), { onProgress: (_f, l) => { const now = performance.now(); parts.push(`${lastLabel}:${(now - last).toFixed(0)}`); last = now; lastLabel = l; } });
  console.log(name, "tris", mesh.indices.length / 3, "total", (performance.now() - t0).toFixed(0), "ms |", parts.join(" | "), "| findings", r.findings.map((f) => f.id + ":" + f.severity).join(","));
  return r;
}
test("profile", async () => {
  const kernel = await getGeometryKernel();
  for (const name of (process.env.QA_PARTS ?? "trimesh_featuretype").split(",")) {
    const mesh = samplePart(name);
    timed(name + " base", mesh);
    let t = performance.now();
    const h = lightenPart(kernel, mesh, { shellMm: 2.5, lattice: null });
    console.log(name, "hollow", (performance.now() - t).toFixed(0), "ms tris", h.mesh.indices.length / 3);
    timed(name + " hollow", h.mesh);
    if (process.env.QA_LATTICE) {
      t = performance.now();
      const g = lightenPart(kernel, mesh, { shellMm: 2.5, lattice: { kind: process.env.QA_LATTICE as "gyroid", cellMm: 10, wallMm: Number(process.env.QA_WALL ?? 1), axis: "z" } });
      console.log(name, process.env.QA_LATTICE, (performance.now() - t).toFixed(0), "ms tris", g.mesh.indices.length / 3, g.warningsHe.join(" "));
      timed(name + " lattice", g.mesh);
    }
  }
});
