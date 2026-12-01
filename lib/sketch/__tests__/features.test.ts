/**
 * Extrude / revolve from a sketch (F-20) and the timeline build (F-21):
 * analytic volumes, refusals, dependency-ordered incremental rebuilds.
 */

import { beforeEach, describe, expect, it } from "vitest";
import { defaultPrimitive, identityTransform, type DesignDocument, type DesignLayer, type PrimitiveLayer } from "@/types/design";
import { buildDocument, clearLayerSolidCache, type BuildStats, type DocumentBuildResult } from "@/lib/geometry/buildDocument";
import { emptyDocument } from "@/lib/geometry/documentTemplates";
import { addCircle, addLine, addRectangle } from "../build";
import { makeConstraint } from "../constraints";
import { dimensionBindingPath, editDimension, resolveDocumentSketches } from "../dimensionEdit";
import { makeExtrudeLayer, makeRevolveLayer, makeSketchLayer } from "../featureFactory";
import type { ConstraintSketchLayer } from "../sketchLayer";
import { addConstraint } from "../solver";
import { TIMELINE_FAILED_CODE, TIMELINE_NOT_BUILT_CODE } from "../timeline";
import { ORIGIN_POINT_ID, emptySketch, type SkConstraintKind, type SketchData } from "../types";

beforeEach(() => clearLayerSolidCache());

const SLOT = "slot1";

function must(sketch: SketchData, kind: SkConstraintKind, refs: string[], value?: number): SketchData {
  const made = makeConstraint(sketch, kind, refs, value);
  if (!made.ok) throw new Error(made.messageHe);
  const added = addConstraint(sketch, made.constraint);
  if (!added.ok) throw new Error(added.messageHe);
  return added.sketch;
}

/** Fully defined width × height rectangle with one corner on the origin. */
function plateSketch(width: number, height: number) {
  const rect = addRectangle(emptySketch(), [0, 0], [width, height]);
  let sketch = must(rect.sketch, "coincident", [rect.pointIds[0], ORIGIN_POINT_ID]);
  sketch = must(sketch, "distance", [rect.lineIds[0]], width);
  sketch = must(sketch, "distance", [rect.lineIds[1]], height);
  const widthId = sketch.constraints.find((c) => c.kind === "distance" && c.refs[0] === rect.lineIds[0])!.id;
  return { sketch, widthId, ...{ lineIds: rect.lineIds, pointIds: rect.pointIds } };
}

function documentOf(layers: DesignLayer[], extra: Partial<DesignDocument> = {}): DesignDocument {
  return { ...emptyDocument(), baseMode: "baseless", layers, ...extra };
}

function volumeOf(result: DocumentBuildResult): number {
  return result.parts.reduce((sum, part) => sum + part.stats.volumeMm3, 0);
}

function within(actual: number, exact: number, fraction: number): void {
  expect(Math.abs(actual - exact) / exact).toBeLessThan(fraction);
}

function freshStats(): BuildStats {
  return { layersBuilt: 0, layersFromCache: 0 };
}

function box(id: string, width: number, depth: number, height: number): PrimitiveLayer {
  return {
    id,
    type: "primitive",
    name: id,
    visible: true,
    locked: false,
    materialSlotId: SLOT,
    transform: identityTransform(),
    previewOpacity: 1,
    ...defaultPrimitive("box"),
    widthMm: width,
    depthMm: depth,
    heightMm: height,
  };
}

describe("extrude", () => {
  it("a plate with a hole has the analytic volume (±0.5%)", async () => {
    const plate = plateSketch(40, 20);
    const sketch = makeSketchLayer({ name: "סקיצה 1", materialSlotId: SLOT, sketch: addCircle(plate.sketch, [10, 10], 4).sketch });
    const extrude = makeExtrudeLayer({ name: "הוצאה 1", materialSlotId: SLOT, sketchId: sketch.id, mode: "add", depthMm: 10 });
    const result = await buildDocument(documentOf([sketch, extrude]));
    expect(result.status).toBe("ok");
    expect(result.parts).toHaveLength(1);
    within(volumeOf(result), (40 * 20 - Math.PI * 16) * 10, 0.005);
    const { bounds } = result.parts[0].stats;
    expect(bounds.min.z).toBeCloseTo(0, 6);
    expect(bounds.max.z).toBeCloseTo(10, 6);
    expect(result.parts[0].stats.watertight).toBe(true);
  });

  it("a cylinder from a small circle is still within ±0.5% (segment floor)", async () => {
    const sketch = makeSketchLayer({ name: "s", materialSlotId: SLOT, sketch: addCircle(emptySketch(), [0, 0], 1).sketch });
    const extrude = makeExtrudeLayer({ name: "e", materialSlotId: SLOT, sketchId: sketch.id, mode: "add", depthMm: 5 });
    within(volumeOf(await buildDocument(documentOf([sketch, extrude]))), Math.PI * 5, 0.005);
  });

  it("symmetric and reverse directions, and the three datum planes", async () => {
    const plate = plateSketch(40, 20);
    const build = async (plane: "xy" | "xz" | "yz", direction: "one" | "symmetric" | "reverse", offset = 0) => {
      const sketch = makeSketchLayer({ name: "s", materialSlotId: SLOT, sketch: plate.sketch, plane, planeOffsetMm: offset });
      const extrude = makeExtrudeLayer({ name: "e", materialSlotId: SLOT, sketchId: sketch.id, mode: "add", depthMm: 10, direction });
      const result = await buildDocument(documentOf([sketch, extrude]), { useLayerCache: false });
      within(volumeOf(result), 8000, 0.0001);
      return result.parts[0].stats.bounds;
    };
    const symmetric = await build("xy", "symmetric");
    expect(symmetric.min.z).toBeCloseTo(-5, 6);
    expect(symmetric.max.z).toBeCloseTo(5, 6);
    const reverse = await build("xy", "reverse", 3);
    expect(reverse.min.z).toBeCloseTo(-7, 6);
    expect(reverse.max.z).toBeCloseTo(3, 6);
    // XZ: sketch u → X, v → Z; the plane sits at Y = offset and grows towards −Y.
    const front = await build("xz", "one", 2);
    expect([front.min.x, front.max.x, front.min.z, front.max.z].map((v) => Math.round(v))).toEqual([0, 40, 0, 20]);
    expect(front.min.y).toBeCloseTo(-8, 6);
    expect(front.max.y).toBeCloseTo(2, 6);
    // YZ: sketch u → Y, v → Z; grows towards +X.
    const side = await build("yz", "one", 1);
    expect([side.min.y, side.max.y, side.min.z, side.max.z].map((v) => Math.round(v))).toEqual([0, 40, 0, 20]);
    expect(side.min.x).toBeCloseTo(1, 6);
    expect(side.max.x).toBeCloseTo(11, 6);
  });

  it("cut and add merge into the target body, which stays one part", async () => {
    const block = box("block", 40, 20, 10);
    block.transform = { ...identityTransform(), x: 20, y: 10 }; // occupies 0..40 × 0..20 × 0..10
    const hole = makeSketchLayer({ name: "s", materialSlotId: SLOT, sketch: addCircle(emptySketch(), [10, 10], 4).sketch });
    const cut = makeExtrudeLayer({ name: "חיסור", materialSlotId: SLOT, sketchId: hole.id, targetId: block.id, mode: "cut", depthMm: 4 });
    const blind = await buildDocument(documentOf([block, hole, cut]));
    expect(blind.parts).toHaveLength(1);
    expect(blind.parts[0].layerIds).toEqual([block.id, cut.id]);
    within(volumeOf(blind), 8000 - Math.PI * 16 * 4, 0.005);

    const through = await buildDocument(documentOf([block, hole, { ...cut, throughAll: true }]));
    within(volumeOf(through), 8000 - Math.PI * 16 * 10, 0.005);

    const boss = makeExtrudeLayer({ name: "הוספה", materialSlotId: SLOT, sketchId: hole.id, targetId: block.id, mode: "add", depthMm: 15 });
    const added = await buildDocument(documentOf([block, hole, boss]));
    expect(added.parts).toHaveLength(1);
    within(volumeOf(added), 8000 + Math.PI * 16 * 5, 0.005);
    expect(added.parts[0].stats.bounds.max.z).toBeCloseTo(15, 6);
  });

  it("a cut that misses the body says so and changes nothing", async () => {
    const block = box("block", 10, 10, 10);
    const far = makeSketchLayer({ name: "s", materialSlotId: SLOT, sketch: addCircle(emptySketch(), [100, 100], 4).sketch });
    const cut = makeExtrudeLayer({ name: "חיסור", materialSlotId: SLOT, sketchId: far.id, targetId: block.id, mode: "cut", depthMm: 4 });
    const result = await buildDocument(documentOf([block, far, cut]));
    within(volumeOf(result), 1000, 1e-6);
    expect(result.issues.find((i) => i.code === "timeline/cut-no-effect")?.detailHe).toBe("החיסור אינו נוגע בגוף, ולכן לא ישנה דבר.");
  });

  it("an open profile is blocked with the reason, never auto-closed", async () => {
    const a = addLine(emptySketch(), [0, 0], [12, 0]);
    const b = addLine(a.sketch, a.b, [12, 4.5]);
    const sketch = makeSketchLayer({ name: "s", materialSlotId: SLOT, sketch: b.sketch });
    const extrude = makeExtrudeLayer({ name: "הוצאה 1", materialSlotId: SLOT, sketchId: sketch.id, mode: "add", depthMm: 10 });
    const result = await buildDocument(documentOf([sketch, extrude]));
    expect(result.parts).toHaveLength(0);
    const failure = result.issues.find((i) => i.code === TIMELINE_FAILED_CODE);
    expect(failure?.layerId).toBe(extrude.id);
    expect(failure?.detailHe).toContain("הפרופיל פתוח בנקודה");
  });

  it("a self-intersecting profile is blocked", async () => {
    const a = addLine(emptySketch(), [0, 0], [10, 10]);
    const b = addLine(a.sketch, a.b, [10, 0]);
    const c = addLine(b.sketch, b.b, [0, 10]);
    const d = addLine(c.sketch, c.b, a.a);
    const sketch = makeSketchLayer({ name: "s", materialSlotId: SLOT, sketch: d.sketch });
    const extrude = makeExtrudeLayer({ name: "e", materialSlotId: SLOT, sketchId: sketch.id, mode: "add", depthMm: 10 });
    const result = await buildDocument(documentOf([sketch, extrude]));
    expect(result.parts).toHaveLength(0);
    expect(result.issues.find((i) => i.code === TIMELINE_FAILED_CODE)?.detailHe).toContain("חוצה את עצמו");
  });
});

describe("revolve", () => {
  /** Rectangle 5..10 × 0..4 in the sketch, plus a vertical axis line on u = 0. */
  function ringSketch() {
    const rect = addRectangle(emptySketch(), [5, 0], [10, 4]);
    const axis = addLine(rect.sketch, [0, -2], [0, 8]);
    return { sketch: axis.sketch, axisId: axis.entityId };
  }

  it("a full turn about a sketch line gives the analytic ring volume (±0.5%)", async () => {
    const ring = ringSketch();
    const sketch = makeSketchLayer({ name: "s", materialSlotId: SLOT, sketch: ring.sketch });
    const revolve = makeRevolveLayer({ name: "סיבוב 1", materialSlotId: SLOT, sketchId: sketch.id, mode: "add", axis: ring.axisId, angleDeg: 360 });
    const result = await buildDocument(documentOf([sketch, revolve]));
    expect(result.status).toBe("ok");
    within(volumeOf(result), Math.PI * (100 - 25) * 4, 0.005);
    const { bounds } = result.parts[0].stats;
    // Axis along the sketch's v = world Y on the XY plane.
    expect(bounds.max.x).toBeCloseTo(10, 1);
    expect(bounds.min.x).toBeCloseTo(-10, 1);
    expect(bounds.min.y).toBeCloseTo(0, 6);
    expect(bounds.max.y).toBeCloseTo(4, 6);
  });

  it("a quarter turn is a quarter of the volume; the reference axes work too", async () => {
    const ring = ringSketch();
    const sketch = makeSketchLayer({ name: "s", materialSlotId: SLOT, sketch: ring.sketch });
    const quarter = makeRevolveLayer({ name: "r", materialSlotId: SLOT, sketchId: sketch.id, mode: "add", axis: ring.axisId, angleDeg: 90 });
    within(volumeOf(await buildDocument(documentOf([sketch, quarter]))), (Math.PI * 75 * 4) / 4, 0.005);

    // About the sketch's own v axis with no axis line drawn at all.
    const plain = makeSketchLayer({ name: "s2", materialSlotId: SLOT, sketch: addRectangle(emptySketch(), [5, 0], [10, 4]).sketch });
    const aboutV = makeRevolveLayer({ name: "r2", materialSlotId: SLOT, sketchId: plain.id, mode: "add", axis: "v", angleDeg: 360 });
    within(volumeOf(await buildDocument(documentOf([plain, aboutV]))), Math.PI * 75 * 4, 0.005);
    // About u: the rectangle 0..4 from the axis, 5 long → a disc r = 4, h = 5.
    const aboutU = makeRevolveLayer({ name: "r3", materialSlotId: SLOT, sketchId: plain.id, mode: "add", axis: "u", angleDeg: 360 });
    within(volumeOf(await buildDocument(documentOf([plain, aboutU]))), Math.PI * 16 * 5, 0.005);
  });

  it("a profile on the other side of the axis revolves the same", async () => {
    const rect = addRectangle(emptySketch(), [-10, 0], [-5, 4]);
    const sketch = makeSketchLayer({ name: "s", materialSlotId: SLOT, sketch: rect.sketch });
    const revolve = makeRevolveLayer({ name: "r", materialSlotId: SLOT, sketchId: sketch.id, mode: "add", axis: "v", angleDeg: 360 });
    within(volumeOf(await buildDocument(documentOf([sketch, revolve]))), Math.PI * 75 * 4, 0.005);
  });

  it("a profile across the axis is refused", async () => {
    const rect = addRectangle(emptySketch(), [-3, 0], [10, 4]);
    const sketch = makeSketchLayer({ name: "s", materialSlotId: SLOT, sketch: rect.sketch });
    const revolve = makeRevolveLayer({ name: "r", materialSlotId: SLOT, sketchId: sketch.id, mode: "add", axis: "v", angleDeg: 360 });
    const result = await buildDocument(documentOf([sketch, revolve]));
    expect(result.parts).toHaveLength(0);
    expect(result.issues.find((i) => i.code === TIMELINE_FAILED_CODE)?.detailHe).toBe(
      "הפרופיל חוצה את ציר הסיבוב. הזיזו אותו לצד אחד של הציר."
    );
  });

  it("an axis line that was deleted fails the feature — it is not re-attached", async () => {
    const ring = ringSketch();
    const sketch = makeSketchLayer({ name: "סקיצה 1", materialSlotId: SLOT, sketch: ring.sketch });
    const revolve = makeRevolveLayer({ name: "סיבוב 1", materialSlotId: SLOT, sketchId: sketch.id, mode: "add", axis: ring.axisId, angleDeg: 360 });
    const withoutAxis: ConstraintSketchLayer = {
      ...sketch,
      sketch: { ...sketch.sketch, entities: sketch.sketch.entities.filter((e) => e.id !== ring.axisId) },
    };
    const result = await buildDocument(documentOf([withoutAxis, revolve]));
    expect(result.parts).toHaveLength(0);
    const failure = result.issues.find((i) => i.code === TIMELINE_FAILED_CODE);
    expect(failure?.detailHe).toContain("כבר אינו קיים בסקיצה");
  });
});

describe("timeline", () => {
  /** plate sketch → extrude (body); hole sketch → cut into it; plus an unrelated box. */
  function model() {
    const plate = plateSketch(40, 20);
    const plateSketchLayer = makeSketchLayer({ name: "סקיצה 1", materialSlotId: SLOT, sketch: plate.sketch });
    const body = makeExtrudeLayer({ name: "הוצאה 1", materialSlotId: SLOT, sketchId: plateSketchLayer.id, mode: "add", depthMm: 10 });
    const holeSketchLayer = makeSketchLayer({ name: "סקיצה 2", materialSlotId: SLOT, sketch: addCircle(emptySketch(), [10, 10], 4).sketch });
    const cut = makeExtrudeLayer({ name: "חיסור 1", materialSlotId: SLOT, sketchId: holeSketchLayer.id, targetId: body.id, mode: "cut", depthMm: 10, throughAll: true });
    const other = box("other", 5, 5, 5);
    other.transform = { ...identityTransform(), x: 200 };
    return { plate, plateSketchLayer, body, holeSketchLayer, cut, other, layers: [plateSketchLayer, body, holeSketchLayer, cut, other] as DesignLayer[] };
  }

  function withWidth(m: ReturnType<typeof model>, width: number): DesignLayer[] {
    const edited = editDimension(m.plateSketchLayer, m.plate.widthId, String(width), new Map());
    if (!edited.ok) throw new Error(edited.messageHe);
    return m.layers.map((l) => (l.id === m.plateSketchLayer.id ? { ...m.plateSketchLayer, sketch: edited.sketch } : l));
  }

  it("changing an early dimension changes the final solid as expected", async () => {
    const m = model();
    const before = await buildDocument(documentOf(m.layers));
    const plateOf = (r: DocumentBuildResult) => r.parts.find((p) => p.primaryLayerId === m.body.id)!;
    within(plateOf(before).stats.volumeMm3, (800 - Math.PI * 16) * 10, 0.005);

    const after = await buildDocument(documentOf(withWidth(m, 60)));
    within(plateOf(after).stats.volumeMm3, (1200 - Math.PI * 16) * 10, 0.005);
    expect(plateOf(after).stats.dimensionsMm.x).toBeCloseTo(60, 5);
  });

  it("an upstream change rebuilds exactly what depends on it", async () => {
    const m = model();
    const first = freshStats();
    await buildDocument(documentOf(m.layers), { stats: first });
    // Two extrusions and the box; sketches have no body to build.
    expect(first).toMatchObject({ layersBuilt: 3, layersFromCache: 0, mergesBuilt: 1 });

    // Nothing changed: everything from cache, including the merged body.
    const idle = freshStats();
    await buildDocument(documentOf(m.layers), { stats: idle });
    expect(idle.layersBuilt).toBe(0);
    expect(idle.layersFromCache).toBe(3);
    expect(idle.mergesFromCache).toBe(1);
    expect(idle.mergesBuilt ?? 0).toBe(0);

    // The plate sketch changes: its extrusion is rebuilt and the body merged
    // again; the hole tool and the unrelated box are untouched.
    const widened = freshStats();
    await buildDocument(documentOf(withWidth(m, 60)), { stats: widened });
    expect(widened.layersBuilt).toBe(1);
    expect(widened.layersFromCache).toBe(2);
    expect(widened.mergesBuilt).toBe(1);

    // The hole sketch changes: only the cut tool is rebuilt.
    const holeMoved = freshStats();
    const bigger = withWidth(m, 60).map((l) =>
      l.id === m.holeSketchLayer.id ? { ...m.holeSketchLayer, sketch: addCircle(emptySketch(), [12, 10], 3).sketch } : l
    );
    await buildDocument(documentOf(bigger), { stats: holeMoved });
    expect(holeMoved.layersBuilt).toBe(1);
    expect(holeMoved.layersFromCache).toBe(2);
    await buildDocument(documentOf(withWidth(m, 60)));

    // Moving the unrelated box rebuilds nothing at all.
    const moved = freshStats();
    const layers = withWidth(m, 60).map((l) => (l.id === m.other.id ? { ...l, transform: { ...l.transform, x: 300 } } : l));
    await buildDocument(documentOf(layers), { stats: moved });
    expect(moved.layersBuilt).toBe(0);
    expect(moved.mergesFromCache).toBe(1);
  });

  it("an incremental rebuild equals a from-scratch rebuild", async () => {
    const m = model();
    await buildDocument(documentOf(m.layers));
    const edited = documentOf(withWidth(m, 55));
    const incremental = await buildDocument(edited);
    clearLayerSolidCache();
    const scratch = await buildDocument(edited, { useLayerCache: false });
    expect(incremental.parts.length).toBe(scratch.parts.length);
    for (let i = 0; i < scratch.parts.length; i++) {
      expect(incremental.parts[i].stats.volumeMm3).toBeCloseTo(scratch.parts[i].stats.volumeMm3, 6);
      expect(incremental.parts[i].stats.triangleCount).toBe(scratch.parts[i].stats.triangleCount);
      expect(incremental.parts[i].stats.bounds).toEqual(scratch.parts[i].stats.bounds);
      expect(Array.from(incremental.parts[i].localMesh.positions)).toEqual(Array.from(scratch.parts[i].localMesh.positions));
    }
  });

  it("builds in dependency order even when the layers are listed the other way round", async () => {
    const m = model();
    const reversed = [...m.layers].reverse();
    const result = await buildDocument(documentOf(reversed));
    const plate = result.parts.find((p) => p.primaryLayerId === m.body.id)!;
    within(plate.stats.volumeMm3, (800 - Math.PI * 16) * 10, 0.005);
  });

  it("a feature whose sketch is gone fails visibly and stops the timeline there", async () => {
    const m = model();
    // The plate sketch is deleted: 'הוצאה 1' cannot be built; the cut after it is not built either.
    const layers = m.layers.filter((l) => l.id !== m.plateSketchLayer.id);
    const result = await buildDocument(documentOf(layers));
    const failed = result.issues.filter((i) => i.code === TIMELINE_FAILED_CODE);
    expect(failed.map((i) => i.layerId)).toEqual([m.body.id]);
    expect(failed[0].detailHe).toContain("לא הוצמדה לשכבה אחרת");
    const notBuilt = result.issues.filter((i) => i.code === TIMELINE_NOT_BUILT_CODE);
    expect(notBuilt.map((i) => i.layerId)).toEqual([m.cut.id]);
    expect(notBuilt[0].detailHe).toContain("הוצאה 1");
    // What does not depend on the timeline is still shown.
    expect(result.parts.map((p) => p.primaryLayerId)).toEqual([m.other.id]);
    expect(result.status).toBe("error");
  });

  it("the body is shown up to the last good feature when a later one fails", async () => {
    const m = model();
    const open = addLine(emptySketch(), [0, 0], [5, 5]);
    const layers = m.layers.map((l) => (l.id === m.holeSketchLayer.id ? { ...m.holeSketchLayer, sketch: open.sketch } : l));
    const result = await buildDocument(documentOf(layers));
    expect(result.issues.find((i) => i.code === TIMELINE_FAILED_CODE)?.layerId).toBe(m.cut.id);
    const plate = result.parts.find((p) => p.primaryLayerId === m.body.id)!;
    within(plate.stats.volumeMm3, 8000, 1e-6); // the plate without its hole
  });

  it("'build up to here' leaves later layers out; a suppressed feature is skipped", async () => {
    const m = model();
    const rolled = await buildDocument(documentOf(m.layers, { timelineEndLayerId: m.body.id }));
    expect(rolled.parts.map((p) => p.primaryLayerId)).toEqual([m.body.id]);
    within(volumeOf(rolled), 8000, 1e-6);
    expect(rolled.issues.filter((i) => i.code.startsWith("timeline/"))).toEqual([]);

    const suppressed = m.layers.map((l) => (l.id === m.cut.id ? { ...l, visible: false } : l));
    const result = await buildDocument(documentOf(suppressed));
    within(result.parts.find((p) => p.primaryLayerId === m.body.id)!.stats.volumeMm3, 8000, 1e-6);
    expect(result.status).toBe("ok");
  });

  it("a hidden sketch still feeds its features; a cycle fails instead of hanging", async () => {
    const m = model();
    const hidden = m.layers.map((l) => (l.id === m.plateSketchLayer.id ? { ...l, visible: false } : l));
    const result = await buildDocument(documentOf(hidden));
    expect(result.status).toBe("ok");

    const a = makeExtrudeLayer({ name: "a", materialSlotId: SLOT, sketchId: "x", mode: "add", depthMm: 1 });
    const b = makeExtrudeLayer({ name: "b", materialSlotId: SLOT, sketchId: a.id, mode: "add", depthMm: 1 });
    a.inputs = [b.id];
    const cyclic = await buildDocument(documentOf([a, b]));
    expect(cyclic.parts).toHaveLength(0);
    expect(cyclic.issues.some((i) => i.code === TIMELINE_FAILED_CODE && i.detailHe.includes("מעגלית"))).toBe(true);
  });
});

describe("bindings on nested paths (F-27)", () => {
  it("a sketch dimension and a feature depth follow a parameter", async () => {
    const plate = plateSketch(40, 20);
    const sketchLayer = makeSketchLayer({
      name: "סקיצה 1",
      materialSlotId: SLOT,
      sketch: plate.sketch,
      bindings: { [dimensionBindingPath(plate.widthId)]: "אורך" },
    });
    const extrude = makeExtrudeLayer({
      name: "הוצאה 1",
      materialSlotId: SLOT,
      sketchId: sketchLayer.id,
      mode: "add",
      depthMm: 10,
      bindings: { depthMm: "עובי * 2" },
    });
    const parameters = [
      { name: "אורך", value: 40, expression: "", noteHe: "" },
      { name: "עובי", value: 5, expression: "", noteHe: "" },
    ];
    const document = documentOf([sketchLayer, extrude], { parameters });
    // Already consistent: nothing to re-solve.
    expect(resolveDocumentSketches(document).changed).toBe(false);
    within(volumeOf(await buildDocument(document)), 40 * 20 * 10, 1e-6);

    // The parameters change; the sketch is re-solved OUTSIDE the build…
    const changed = { ...document, parameters: [{ ...parameters[0], value: 70 }, { ...parameters[1], value: 3 }] };
    // …so the build alone still sees the old solved width (and never solves).
    within(volumeOf(await buildDocument(changed)), 40 * 20 * 6, 1e-6);
    const resolved = resolveDocumentSketches(changed);
    expect(resolved.changed).toBe(true);
    expect(resolved.failuresHe).toEqual([]);
    const result = await buildDocument(resolved.document);
    within(volumeOf(result), 70 * 20 * 6, 1e-6);
    expect(result.parts[0].stats.dimensionsMm.x).toBeCloseTo(70, 5);
  });

  it("a modifier field can be bound by index or by id", async () => {
    const block = box("block", 20, 20, 20);
    const withModifier = {
      ...block,
      modifiers: [{ id: "mod_a", kind: "taper" as const, enabled: true, axis: "z" as const, endScale: 1 }],
    } as unknown as PrimitiveLayer;
    const untouched = volumeOf(await buildDocument(documentOf([withModifier]), { useLayerCache: false }));
    const parameters = [{ name: "k", value: 0.5, expression: "", noteHe: "" }];
    for (const path of ["modifiers.0.endScale", "modifiers.mod_a.endScale"]) {
      const bound = { ...withModifier, bindings: { [path]: "k" } } as PrimitiveLayer;
      const result = await buildDocument(documentOf([bound], { parameters }), { useLayerCache: false });
      expect(volumeOf(result)).toBeLessThan(untouched * 0.9);
    }
  });
});
