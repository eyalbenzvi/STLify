import { describe, expect, it } from "vitest";
import { getGeometryKernel, liveSolidCount } from "@/lib/geometry/kernel";
import { meshDataBounds } from "@/lib/geometry/meshData";
import { analyzeTopology } from "@/lib/geometry/repair/topology";
import { DEFAULT_NEST_SETTINGS, getMjfMachine } from "@/lib/mjf/profiles";
import { boxMesh } from "@/lib/testing/meshFixtures";
import { buildCageMesh, nestWithCages, planCages } from "../cages";
import type { NestPart } from "../types";

const machine = getMjfMachine("hpJetFusion5620");
const settings = { ...DEFAULT_NEST_SETTINGS, voxelMm: 2, timeBudgetSec: 0, useCages: true };
const part = (id: string, size: [number, number, number], quantity: number): NestPart => ({
  id, name: id, mesh: boxMesh(...size), quantity, mandatory: false, priority: 3, orientation: "free", volumeMm3: size[0] * size[1] * size[2],
});

describe("buildCageMesh", () => {
  it("is one closed body with the requested outer size", async () => {
    const kernel = await getGeometryKernel();
    const live = liveSolidCount();
    const mesh = buildCageMesh(kernel, { x: 40, y: 30, z: 20 }, 1.5, 5);
    const topo = analyzeTopology(mesh);
    expect(topo.boundaryEdgeCount).toBe(0);
    expect(topo.nonManifoldEdgeCount).toBe(0);
    expect(topo.componentCount).toBe(1);
    const b = meshDataBounds(mesh);
    expect(b.max.x - b.min.x).toBeCloseTo(43, 3);
    expect(b.max.z - b.min.z).toBeCloseTo(23, 3);
    // Mostly air: far less material than the solid shell would have.
    const shell = 43 * 33 * 23 - 40 * 30 * 20;
    const volume = kernel.fromMeshData(mesh);
    expect(volume.solid.volumeMm3()).toBeLessThan(shell * 0.6);
    volume.solid.dispose();
    expect(liveSolidCount()).toBe(live);
  });
});

describe("planCages", () => {
  it("cages small parts, leaves large ones, and sizes the openings from the contents", async () => {
    const kernel = await getGeometryKernel();
    const plan = await planCages(kernel, [part("clip", [10, 6, 4], 30), part("bracket", [80, 40, 20], 2)], settings);
    expect(plan.rest.map((p) => p.id)).toEqual(["bracket"]);
    expect(plan.cages.length).toBeGreaterThan(0);
    expect(plan.cages.reduce((s, c) => s + c.contents[0].count, 0)).toBe(30);
    // The clip's middle dimension is 6 mm: the opening must be smaller.
    expect(plan.cages[0].openingMm).toBeLessThan(6);
    expect(plan.cages[0].openingMm).toBeGreaterThanOrEqual(2);
    expect(plan.cageParts[0].solidEnvelope).toBe(true);
    // Every caged part lies inside its cage's outer box.
    const b = meshDataBounds(plan.cageParts[0].mesh);
    expect(b.min.x).toBeCloseTo(0, 3);
    expect(b.max.x).toBeCloseTo(plan.cages[0].sizeMm.x, 3);
  });

  it("does not cage a part that would fall through the smallest opening", async () => {
    const kernel = await getGeometryKernel();
    const plan = await planCages(kernel, [part("pin", [12, 1.5, 1.5], 10)], settings);
    expect(plan.cages).toHaveLength(0);
    expect(plan.rest).toHaveLength(1);
    expect(plan.notesHe[0]).toContain("קטן מדי לכלוב");
  });
});

describe("nestWithCages", () => {
  it("counts original copies and nests cages as solid units", async () => {
    const kernel = await getGeometryKernel();
    const parts = [part("clip", [10, 6, 4], 40), part("bracket", [80, 40, 20], 3)];
    const result = await nestWithCages(kernel, parts, machine, settings, {}, { maxIterations: 1 });
    expect(result.requested).toBe(43);
    expect(result.placed).toBe(43);
    expect(result.cages?.length).toBeGreaterThan(0);
    const ids = new Set(result.builds[0].placements.map((p) => p.partId));
    expect(ids.has("clip")).toBe(false);
    expect([...ids].some((id) => id.startsWith("cage-"))).toBe(true);
    expect(result.builds[0].spacingViolations).toHaveLength(0);
    expect(result.nestedParts?.some((p) => p.id === "cage-1")).toBe(true);
  });
});
