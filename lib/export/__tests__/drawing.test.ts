/**
 * Customer drawing: the views are the right lines, the PDF is a file a
 * reader can open (parsed back here), and the dimensions printed on it are
 * the bounding box of the part.
 */

import { writeFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import type { Font } from "opentype.js";
import { loadFont } from "@/lib/geometry/fonts";
import { getGeometryKernel } from "@/lib/geometry/kernel";
import type { MeshData } from "@/lib/geometry/meshData";
import { installNodeFontFetch } from "@/lib/geometry/nodeFontFetch";
import { buildDrawingSheet, drawingFileName, meshContentHash, TOLERANCE_NOTE_HE, type DrawingOptions } from "../drawing";
import { helveticaWidth, sheetToPdf, sheetToSvg } from "../drawingPdf";
import { computeViewLines, prepareViews } from "../drawingViews";

let font: Font;
let bracket: MeshData;
let box: MeshData;

beforeAll(async () => {
  installNodeFontFetch();
  font = await loadFont("alef", false);
  const kernel = await getGeometryKernel();
  const solid = kernel.box(40, 30, 20, false);
  box = solid.toMeshData();
  solid.dispose();
  // An L bracket with a hole: 60 x 40 x 35 overall.
  const body = kernel
    .box(60, 40, 6, false)
    .union(kernel.box(6, 40, 35, false))
    .subtract(kernel.cylinder(5, 20, 48).translate(35, 20, -5));
  bracket = body.toMeshData();
  body.dispose();
});

const options = (over: Partial<DrawingOptions> = {}): DrawingOptions => ({
  paper: "A4",
  scale: "auto",
  projection: "first",
  fileName: "bracket.stl",
  hash: "a1b2c3d4e5f6",
  materialNameHe: "PA12 (ניילון 12)",
  densityGCm3: 1.01,
  quantity: 12,
  unitPriceIls: 18.5,
  customer: "דנה לוי",
  notes: "לבדוק התאמה לבורג M5 לפני ייצור סדרתי",
  date: new Date(2026, 10, 30),
  ...over,
});

/** A small PDF reader: enough to prove the file is well formed and to read its text back. */
function parsePdf(bytes: Uint8Array) {
  const text = Array.from(bytes, (byte) => String.fromCharCode(byte)).join("");
  expect(text.startsWith("%PDF-1.4\n")).toBe(true);
  expect(text.trimEnd().endsWith("%%EOF")).toBe(true);
  const startxref = Number(/startxref\n(\d+)\n%%EOF/.exec(text)?.[1]);
  expect(text.slice(startxref, startxref + 4)).toBe("xref");
  const header = /xref\n0 (\d+)\n/.exec(text.slice(startxref));
  const count = Number(header?.[1]);
  const entries = text.slice(startxref + (header?.[0].length ?? 0)).split("\n").slice(0, count);
  expect(entries[0]).toBe("0000000000 65535 f ");
  const objects = new Map<number, string>();
  for (let i = 1; i < count; i++) {
    const match = /^(\d{10}) 00000 n $/.exec(entries[i]);
    expect(match, `xref entry ${i}`).not.toBeNull();
    const offset = Number(match?.[1]);
    const head = `${i} 0 obj\n`;
    expect(text.slice(offset, offset + head.length)).toBe(head);
    objects.set(i, text.slice(offset + head.length, text.indexOf("\nendobj", offset)));
  }
  const root = Number(/\/Root (\d+) 0 R/.exec(text.slice(startxref))?.[1]);
  expect(objects.get(root)).toContain("/Type /Catalog");
  const page = [...objects.values()].find((object) => object.includes("/Type /Page "));
  const mediaBox = /\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/.exec(page ?? "");
  const contents = objects.get(Number(/\/Contents (\d+) 0 R/.exec(page ?? "")?.[1])) ?? "";
  const length = Number(/\/Length (\d+)/.exec(contents)?.[1]);
  const streamStart = contents.indexOf("stream\n") + 7;
  const stream = contents.slice(streamStart, streamStart + length);
  // The declared length is exactly the stream.
  expect(contents.slice(streamStart + length)).toBe("\nendstream");
  const strings = [...stream.matchAll(/\(((?:[^()\\]|\\.)*)\) Tj/g)].map((match) => match[1].replace(/\\(.)/g, "$1"));
  return {
    widthMm: (Number(mediaBox?.[1]) * 25.4) / 72,
    heightMm: (Number(mediaBox?.[2]) * 25.4) / 72,
    stream,
    strings,
    fonts: [...objects.values()].filter((object) => object.includes("/Type /Font")).length,
  };
}

describe("drawing views", () => {
  it("the front view of a box is its 40 x 20 outline, and nothing else", () => {
    const view = computeViewLines(prepareViews(box), "front");
    expect(view.widthMm).toBeCloseTo(40, 5);
    expect(view.heightMm).toBeCloseTo(20, 5);
    let length = 0;
    for (let i = 0; i < view.segments.length; i += 4) {
      const [x1, y1, x2, y2] = view.segments.slice(i, i + 4);
      length += Math.hypot(x2 - x1, y2 - y1);
      // Every segment lies on the outline.
      const onOutline = (x: number, y: number) => Math.min(Math.abs(x), Math.abs(x - 40), Math.abs(y), Math.abs(y - 20)) < 1e-4;
      expect(onOutline(x1, y1) && onOutline(x2, y2)).toBe(true);
    }
    // The perimeter, once: the back edges are hidden, not drawn twice.
    expect(length).toBeCloseTo(2 * (40 + 20), 2);
  });

  it("the three views have the extents of the bounding box", () => {
    const prepared = prepareViews(bracket);
    const front = computeViewLines(prepared, "front");
    const top = computeViewLines(prepared, "top");
    const right = computeViewLines(prepared, "right");
    expect([front.widthMm, front.heightMm]).toEqual([60, 35]);
    expect([top.widthMm, top.heightMm]).toEqual([60, 40]);
    expect([right.widthMm, right.heightMm]).toEqual([40, 35]);
  });

  it("an isometric box shows nine edges: three are hidden", () => {
    const view = computeViewLines(prepareViews(box), "iso");
    let length = 0;
    for (let i = 0; i < view.segments.length; i += 4) {
      length += Math.hypot(view.segments[i + 2] - view.segments[i], view.segments[i + 3] - view.segments[i + 1]);
    }
    // Edges along X and Y foreshorten by sqrt(2/3), as do those along Z.
    expect(length).toBeCloseTo(3 * (40 + 30 + 20) * Math.sqrt(2 / 3), 1);
  });

  it("the hole shows in the top view and is hidden in the front view", () => {
    const prepared = prepareViews(bracket);
    const near = (view: ReturnType<typeof computeViewLines>, x: number, y: number, r: number) => {
      let count = 0;
      for (let i = 0; i < view.segments.length; i += 4) {
        const mx = (view.segments[i] + view.segments[i + 2]) / 2;
        const my = (view.segments[i + 1] + view.segments[i + 3]) / 2;
        if (Math.abs(Math.hypot(mx - x, my - y) - r) < 0.2) count++;
      }
      return count;
    };
    expect(near(computeViewLines(prepared, "top"), 35, 20, 5)).toBeGreaterThanOrEqual(40);
    // Inside the plate's front outline there is nothing to draw.
    const front = computeViewLines(prepared, "front");
    for (let i = 0; i < front.segments.length; i += 4) {
      const mx = (front.segments[i] + front.segments[i + 2]) / 2;
      const my = (front.segments[i + 1] + front.segments[i + 3]) / 2;
      expect(mx > 6.01 && mx < 59.99 && my > 0.01 && my < 5.99).toBe(false);
    }
  });
});

describe("drawing sheet and PDF", () => {
  it("opens as a PDF and prints the bounding box as its dimensions", async () => {
    const hash = await meshContentHash(bracket);
    expect(hash).toMatch(/^[0-9a-f]{12}$/);
    const result = buildDrawingSheet(bracket, 20_000, options({ hash }), font);
    const bytes = sheetToPdf(result.sheet, new Date(Date.UTC(2026, 10, 30)));
    if (process.env.DRAWING_OUT) writeFileSync(process.env.DRAWING_OUT, bytes);
    const pdf = parsePdf(bytes);
    expect(pdf.widthMm).toBeCloseTo(297, 1);
    expect(pdf.heightMm).toBeCloseTo(210, 1);
    expect(pdf.fonts).toBe(2);

    // The three dimension labels are the bounding box, to 0.1 mm.
    expect(result.dimensionsMm).toEqual({ x: 60, y: 40, z: 35 });
    for (const label of ["60.0", "40.0", "35.0"]) expect(pdf.strings.filter((text) => text === label)).toHaveLength(1);
    expect(pdf.strings).toContain("60.0 x 40.0 x 35.0 mm");
    // The title block: file name, hash, date, scale, quantity, weight, price.
    expect(pdf.strings).toEqual(expect.arrayContaining(["bracket.stl", hash, "2026-11-30", result.scaleLabel, "12", "20.2 g", "18.50 ILS"]));
    expect(result.scaleLabel).toBe("1:1");
    expect(result.weightGrams).toBeCloseTo(20.2, 6);
    // Hebrew is drawn as filled outlines, not written as text.
    expect(pdf.strings.every((text) => /^[\x20-\x7e]*$/.test(text))).toBe(true);
    expect(pdf.stream.split("\n").filter((line) => line === "f").length).toBeGreaterThan(12);
    expect(pdf.stream).not.toMatch(/NaN|Infinity|undefined/);
  });

  it("first and third angle put the side view on opposite sides of the front view", () => {
    const xOf = (projection: "first" | "third") => {
      const { sheet } = buildDrawingSheet(bracket, 20_000, options({ projection }), font);
      const edges = sheet.items.filter((item) => item.kind === "lines" && item.widthMm === 0.3) as { data: ArrayLike<number> }[];
      const centre = (data: ArrayLike<number>) => {
        let min = Infinity;
        let max = -Infinity;
        for (let i = 0; i < data.length; i += 2) {
          min = Math.min(min, data[i]);
          max = Math.max(max, data[i]);
        }
        return (min + max) / 2;
      };
      // Views are emitted front, top, right, iso.
      return { front: centre(edges[0].data), right: centre(edges[2].data), topY: edges[1].data[1], frontY: edges[0].data[1] };
    };
    const first = xOf("first");
    const third = xOf("third");
    expect(first.right).toBeLessThan(first.front);
    expect(first.topY).toBeGreaterThan(first.frontY);
    expect(third.right).toBeGreaterThan(third.front);
    expect(third.topY).toBeLessThan(third.frontY);
  });

  it("the automatic scale shrinks a large part and says so; a fixed scale is honoured", () => {
    const big: MeshData = { positions: bracket.positions.map((value) => value * 8), indices: bracket.indices };
    const auto = buildDrawingSheet(big, 1e6, options(), font);
    expect(auto.scaleLabel).toBe("1:10");
    expect(auto.noteHe).toBe("החלק גדול: נבחר קנה מידה 1:10.");
    expect(auto.dimensionsMm.x).toBeCloseTo(480, 3);
    // Everything stays on the sheet.
    for (const item of auto.sheet.items) {
      if (item.kind !== "lines") continue;
      for (let i = 0; i < item.data.length; i += 2) {
        expect(item.data[i]).toBeGreaterThanOrEqual(7.9);
        expect(item.data[i]).toBeLessThanOrEqual(289.1);
        expect(item.data[i + 1]).toBeGreaterThanOrEqual(7.9);
        expect(item.data[i + 1]).toBeLessThanOrEqual(202.1);
      }
    }
    expect(buildDrawingSheet(bracket, 1, options({ scale: "1:2" }), font).scaleLabel).toBe("1:2");
    expect(buildDrawingSheet(bracket, 1, options({ paper: "A3" }), font).sheet.widthMm).toBe(420);
  });

  it("leaves out what is not known: no price, no weight without a density", () => {
    const { sheet, weightGrams } = buildDrawingSheet(bracket, 20_000, options({ unitPriceIls: null, densityGCm3: null }), font);
    const strings = parsePdf(sheetToPdf(sheet, new Date(0))).strings;
    expect(strings.some((text) => text.includes("ILS"))).toBe(false);
    expect(weightGrams).toBeNull();
  });

  it("renders the same sheet as SVG for the preview", () => {
    const { sheet } = buildDrawingSheet(bracket, 20_000, options(), font);
    const svg = sheetToSvg(sheet);
    expect(svg.startsWith("<svg")).toBe(true);
    expect(svg).toContain(">60.0</text>");
    expect(svg).toContain('viewBox="0 0 297 210"');
  });

  it("names the file after the design, and knows Helvetica's widths", () => {
    expect(drawingFileName("bracket.stl")).toBe("bracket-approval.pdf");
    expect(drawingFileName("תיבה")).toBe("part-approval.pdf");
    expect(helveticaWidth("40.0", 10)).toBeCloseTo((556 * 3 + 278) / 100, 9);
    expect(TOLERANCE_NOTE_HE).toContain("לעיון בלבד");
  });
});
