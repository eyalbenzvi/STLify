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
    // …by the 1 mm clearance: 5 mm, and never under the 3 mm that can be cleaned.
    expect(plan.cages[0].openingMm).toBeCloseTo(5, 6);
    expect(plan.cages[0].cageVolumeMm3).toBeGreaterThan(0);
    expect(plan.cages[0].cageVolumeMm3).toBeLessThan(plan.cages[0].sizeMm.x * plan.cages[0].sizeMm.y * plan.cages[0].sizeMm.z * 0.5);
    // Parts keep the 2 mm gap from the bars (1.2 mm thick): nothing within 3.2 mm of the outer faces.
    const kept = settings.cageBarMm + settings.cageGapMm;
    const contents = plan.cageParts[0].mesh.positions.subarray((await import("../cages")).buildCageMesh(kernel, { x: plan.cages[0].sizeMm.x - 2 * settings.cageBarMm, y: plan.cages[0].sizeMm.y - 2 * settings.cageBarMm, z: plan.cages[0].sizeMm.z - 2 * settings.cageBarMm }, settings.cageBarMm, plan.cages[0].openingMm).positions.length);
    for (let i = 0; i < contents.length; i += 3) {
      expect(contents[i]).toBeGreaterThanOrEqual(kept - 1e-3);
      expect(contents[i + 2]).toBeGreaterThanOrEqual(kept - 1e-3);
      expect(contents[i]).toBeLessThanOrEqual(plan.cages[0].sizeMm.x - kept + 1e-3);
    }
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
    expect(plan.notesHe[0]).toContain("לא הוכנס לכלוב: הממד האמצעי שלו 1.5 מ״מ");
    expect(plan.notesHe[0]).toContain("3 מ״מ לפחות");
  });
});

describe("cage opening rule (F-05)", () => {
  it("is the smallest middle dimension minus 1 mm, at least 3 mm, at most 8 mm", async () => {
    const { cageOpening } = await import("../cages");
    const rule = { cageMinOpeningMm: 3, cageOpeningClearanceMm: 1 };
    expect(cageOpening([6, 9, 7.5], rule)).toBeCloseTo(5, 9);
    expect(cageOpening([4], rule)).toBeCloseTo(3, 9);
    expect(cageOpening([3.9], rule)).toBeNull();
    expect(cageOpening([40], rule)).toBe(8);
    expect(cageOpening([], rule)).toBeNull();
  });

  it("a manual opening wider than the smallest part is used, with a warning", async () => {
    const kernel = await getGeometryKernel();
    const plan = await planCages(kernel, [part("clip", [10, 6, 4], 4)], { ...settings, cageOpeningManualMm: 7 });
    expect(plan.cages[0].openingMm).toBe(7);
    expect(plan.notesHe.some((n) => n.includes("עלול לצאת מהכלוב"))).toBe(true);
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
