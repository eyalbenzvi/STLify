/**
 * Customer approval drawing (F-29): one sheet with front, top and right
 * views plus an isometric one, the three overall dimensions, and a title
 * block. It is derived from the triangle mesh, and says so on the sheet.
 *
 * `buildDrawingSheet` lays the sheet out as a list of primitives (drawingPdf
 * turns that into a PDF, or an SVG for the preview). Text that is plain ASCII
 * — every NUMBER on the sheet, the file name, the hash — is real text.
 * Hebrew is placed as glyph outlines taken from the bundled Alef font, in
 * visual order, so it reads correctly in any viewer without embedding a font.
 */

import type { Font } from "opentype.js";
import { toVisualOrder } from "@/lib/geometry/bidi";
import type { MeshData } from "@/lib/geometry/meshData";
import { helveticaWidth, isAscii, type PathCommand, type Sheet, type SheetItem } from "./drawingPdf";
import { computeViewLines, DEFAULT_VIEW_OPTIONS, prepareViews, type ViewLines, type ViewName } from "./drawingViews";

export type PaperSize = "A4" | "A3";
export type ScaleChoice = "auto" | "2:1" | "1:1" | "1:2" | "1:5";
export type ProjectionAngle = "first" | "third";

export interface DrawingOptions {
  paper: PaperSize;
  scale: ScaleChoice;
  projection: ProjectionAngle;
  fileName: string;
  /** Short content hash of the mesh the drawing was made from. */
  hash: string;
  materialNameHe: string;
  /** Density of the material, or null when it is not known (no weight then). */
  densityGCm3: number | null;
  quantity: number;
  /** Price per unit in shekels; null = not printed. */
  unitPriceIls: number | null;
  customer: string;
  notes: string;
  date: Date;
}

export interface DrawingResult {
  sheet: Sheet;
  /** e.g. "1:2". */
  scaleLabel: string;
  /** Said to the user when the automatic scale had to shrink the part. */
  noteHe: string | null;
  /** Overall dimensions printed on the sheet (mm). */
  dimensionsMm: { x: number; y: number; z: number };
  weightGrams: number | null;
}

export const PAPER_MM: Record<PaperSize, { width: number; height: number }> = {
  A4: { width: 297, height: 210 },
  A3: { width: 420, height: 297 },
};

/** The fixed note every drawing carries. */
export const TOLERANCE_NOTE_HE = "לעיון בלבד. נגזר מרשת משולשים; אין סיבולות מחייבות.";

const SCALES: { label: string; factor: number }[] = [
  { label: "2:1", factor: 2 },
  { label: "1:1", factor: 1 },
  { label: "1:2", factor: 0.5 },
  { label: "1:5", factor: 0.2 },
  { label: "1:10", factor: 0.1 },
  { label: "1:20", factor: 0.05 },
  { label: "1:50", factor: 0.02 },
];

const MARGIN = 8;
const TITLE_HEIGHT = 46;
/** Room between views, where the dimensions go. */
const GAP = 24;
const PAD = 16;
const LINE = { frame: 0.5, edge: 0.3, thin: 0.15 };

/** Short hex digest of the mesh, to tie the sheet to the geometry it shows. */
export async function meshContentHash(mesh: MeshData): Promise<string> {
  const bytes = new Uint8Array(mesh.positions.byteLength + mesh.indices.byteLength);
  bytes.set(new Uint8Array(mesh.positions.buffer, mesh.positions.byteOffset, mesh.positions.byteLength), 0);
  bytes.set(new Uint8Array(mesh.indices.buffer, mesh.indices.byteOffset, mesh.indices.byteLength), mesh.positions.byteLength);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(digest.slice(0, 6), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** `2024-03-09`, in local time. */
export function isoDate(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * The PDF's file name. ASCII only: a Hebrew download name has come out of
 * the browser as a file called "download" with no extension.
 */
export function drawingFileName(fileName: string): string {
  const base = fileName.replace(/\.[a-z0-9.]+$/i, "").replace(/[\\/:*?"<>|\s]+/g, "-").trim();
  return `${/^[\x21-\x7e]+$/.test(base) ? base : "part"}-approval.pdf`;
}

const MIRRORED: Record<string, string> = { "(": ")", ")": "(", "[": "]", "]": "[" };

/**
 * Visual order of a line that contains Hebrew. Brackets are mirrored: after
 * the reordering an opening bracket sits at the visual end of what it opens.
 */
function visualOrder(text: string): string {
  return Array.from(toVisualOrder(text), (char) => MIRRORED[char] ?? char).join("");
}

class SheetWriter {
  readonly items: SheetItem[] = [];
  private readonly thin: number[] = [];
  private readonly frame: number[] = [];

  constructor(private readonly font: Font) {}

  line(x1: number, y1: number, x2: number, y2: number, heavy = false): void {
    (heavy ? this.frame : this.thin).push(x1, y1, x2, y2);
  }

  rect(x: number, y: number, w: number, h: number, heavy = false): void {
    this.line(x, y, x + w, y, heavy);
    this.line(x + w, y, x + w, y + h, heavy);
    this.line(x + w, y + h, x, y + h, heavy);
    this.line(x, y + h, x, y, heavy);
  }

  /** Width of a string as it will be placed. */
  width(text: string, size: number): number {
    if (isAscii(text)) return helveticaWidth(text, size);
    let width = 0;
    for (const char of text) width += ((this.font.charToGlyph(char).advanceWidth ?? this.font.unitsPerEm / 2) / this.font.unitsPerEm) * size;
    return width;
  }

  /**
   * Text on a baseline at (x, y). ASCII becomes real text; anything else is
   * laid out in visual order and placed as filled glyph outlines.
   */
  text(x: number, y: number, size: number, text: string, anchor: "start" | "middle" | "end" = "start", options: { rotate?: 0 | 90; bold?: boolean } = {}): void {
    if (text === "") return;
    if (isAscii(text)) {
      this.items.push({ kind: "text", x, y, sizeMm: size, text, anchor, rotate: options.rotate, bold: options.bold });
      return;
    }
    const visual = visualOrder(text);
    const width = this.width(visual, size);
    let cursor = anchor === "middle" ? x - width / 2 : anchor === "end" ? x - width : x;
    const path: PathCommand[] = [];
    for (const char of visual) {
      const glyph = this.font.charToGlyph(char);
      for (const command of glyph.getPath(cursor, y, size).commands) {
        if (command.type === "M") path.push({ c: "M", x: command.x as number, y: command.y as number });
        else if (command.type === "L") path.push({ c: "L", x: command.x as number, y: command.y as number });
        else if (command.type === "C") {
          path.push({ c: "C", x1: command.x1 as number, y1: command.y1 as number, x2: command.x2 as number, y2: command.y2 as number, x: command.x as number, y: command.y as number });
        } else if (command.type === "Q") {
          // Quadratic -> cubic, from the current point.
          const last = path[path.length - 1];
          const from = last && last.c !== "Z" ? last : { x: command.x as number, y: command.y as number };
          const qx = command.x1 as number;
          const qy = command.y1 as number;
          const ex = command.x as number;
          const ey = command.y as number;
          path.push({
            c: "C",
            x1: from.x + (2 / 3) * (qx - from.x),
            y1: from.y + (2 / 3) * (qy - from.y),
            x2: ex + (2 / 3) * (qx - ex),
            y2: ey + (2 / 3) * (qy - ey),
            x: ex,
            y: ey,
          });
        } else path.push({ c: "Z" });
      }
      cursor += ((glyph.advanceWidth ?? this.font.unitsPerEm / 2) / this.font.unitsPerEm) * size;
    }
    if (path.length > 0) this.items.push({ kind: "fill", path });
  }

  arrow(x: number, y: number, dx: number, dy: number): void {
    // A slim filled head, 2.2 mm long, pointing along (dx, dy).
    const length = 2.2;
    const half = 0.45;
    const bx = x - dx * length;
    const by = y - dy * length;
    this.items.push({
      kind: "fill",
      path: [
        { c: "M", x, y },
        { c: "L", x: bx - dy * half, y: by + dx * half },
        { c: "L", x: bx + dy * half, y: by - dx * half },
        { c: "Z" },
      ],
    });
  }

  /** A horizontal dimension between x1 and x2, on a line at `lineY`. */
  dimensionH(x1: number, x2: number, fromY: number, lineY: number, label: string): void {
    const sign = Math.sign(lineY - fromY) || 1;
    this.line(x1, fromY + sign * 1.5, x1, lineY + sign * 1.5);
    this.line(x2, fromY + sign * 1.5, x2, lineY + sign * 1.5);
    this.line(x1, lineY, x2, lineY);
    this.arrow(x1, lineY, -1, 0);
    this.arrow(x2, lineY, 1, 0);
    this.text((x1 + x2) / 2, lineY - 1.2, 3.2, label, "middle");
  }

  /** A vertical dimension between y1 and y2, on a line at `lineX`. */
  dimensionV(y1: number, y2: number, fromX: number, lineX: number, label: string): void {
    const sign = Math.sign(lineX - fromX) || 1;
    this.line(fromX + sign * 1.5, y1, lineX + sign * 1.5, y1);
    this.line(fromX + sign * 1.5, y2, lineX + sign * 1.5, y2);
    this.line(lineX, y1, lineX, y2);
    this.arrow(lineX, y1, 0, -1);
    this.arrow(lineX, y2, 0, 1);
    this.text(lineX - 1.2, (y1 + y2) / 2, 3.2, label, "middle", { rotate: 90 });
  }

  finish(): SheetItem[] {
    return [
      { kind: "lines", data: this.frame, widthMm: LINE.frame },
      { kind: "lines", data: this.thin, widthMm: LINE.thin },
      ...this.items,
    ];
  }
}

const VIEW_LABELS_HE: Record<ViewName, string> = {
  front: "מבט חזית",
  top: "מבט על",
  right: "מבט מימין",
  iso: "איזומטרי",
};

/** Lay out the whole sheet. */
export function buildDrawingSheet(
  mesh: MeshData,
  volumeMm3: number,
  options: DrawingOptions,
  font: Font,
  onProgress?: (viewIndex: number, viewCount: number) => void
): DrawingResult {
  const paper = PAPER_MM[options.paper];
  const prepared = prepareViews(mesh);
  const names: ViewName[] = ["front", "top", "right", "iso"];
  const views = {} as Record<ViewName, ViewLines>;
  names.forEach((name, index) => {
    onProgress?.(index + 1, names.length);
    views[name] = computeViewLines(prepared, name, DEFAULT_VIEW_OPTIONS);
  });
  const size = { x: views.front.widthMm, y: views.top.heightMm, z: views.front.heightMm };

  // --- scale ---------------------------------------------------------------
  const area = { x: MARGIN, y: MARGIN, width: paper.width - 2 * MARGIN, height: paper.height - 2 * MARGIN - TITLE_HEIGHT };
  const needs = (factor: number) => ({
    width: 2 * PAD + (size.x + size.y + views.iso.widthMm) * factor + 2 * GAP,
    height: 2 * PAD + Math.max((size.z + size.y) * factor + GAP, views.iso.heightMm * factor),
  });
  const fits = (factor: number) => needs(factor).width <= area.width && needs(factor).height <= area.height;
  let chosen = SCALES.find((scale) => scale.label === options.scale);
  let noteHe: string | null = null;
  if (!chosen) {
    chosen = SCALES.find((scale) => fits(scale.factor)) ?? SCALES[SCALES.length - 1];
    if (chosen.factor < 0.5) noteHe = `החלק גדול: נבחר קנה מידה ${chosen.label}.`;
  } else if (!fits(chosen.factor)) {
    noteHe = `בקנה מידה ${chosen.label} המבטים אינם נכנסים בדף. בחרו ״אוטומטי״ או דף גדול יותר.`;
  }
  const s = chosen.factor;

  // --- view placement --------------------------------------------------------
  const first = options.projection === "first";
  const column = first ? [size.y * s, size.x * s] : [size.x * s, size.y * s];
  const row = first ? [size.z * s, size.y * s] : [size.y * s, size.z * s];
  const blockWidth = column[0] + GAP + column[1] + GAP + views.iso.widthMm * s;
  const blockHeight = Math.max(row[0] + GAP + row[1], views.iso.heightMm * s);
  const left = area.x + (area.width - blockWidth) / 2;
  const top = area.y + (area.height - blockHeight) / 2;
  const columnX = [left, left + column[0] + GAP];
  const rowY = [top, top + row[0] + GAP];
  // First angle: the view from the right goes on the LEFT, the top view BELOW.
  const origin: Record<ViewName, { x: number; y: number }> = first
    ? {
        front: { x: columnX[1], y: rowY[0] },
        right: { x: columnX[0], y: rowY[0] },
        top: { x: columnX[1], y: rowY[1] },
        iso: { x: columnX[1] + column[1] + GAP, y: top + (blockHeight - views.iso.heightMm * s) / 2 },
      }
    : {
        front: { x: columnX[0], y: rowY[1] },
        right: { x: columnX[1], y: rowY[1] },
        top: { x: columnX[0], y: rowY[0] },
        iso: { x: columnX[1] + column[1] + GAP, y: top + (blockHeight - views.iso.heightMm * s) / 2 },
      };

  const writer = new SheetWriter(font);
  const edgeItems: SheetItem[] = [];
  for (const name of names) {
    const view = views[name];
    const at = origin[name];
    const data = new Float32Array(view.segments.length);
    for (let i = 0; i < view.segments.length; i += 2) {
      data[i] = at.x + view.segments[i] * s;
      // View y is up; the sheet's is down.
      data[i + 1] = at.y + (view.heightMm - view.segments[i + 1]) * s;
    }
    edgeItems.push({ kind: "lines", data, widthMm: LINE.edge });
    writer.text(at.x + (view.widthMm * s) / 2, at.y + view.heightMm * s + (name === "iso" ? 6 : 15.5), 2.6, VIEW_LABELS_HE[name], "middle");
  }

  // --- overall dimensions ------------------------------------------------------
  const f = origin.front;
  const t = origin.top;
  const mm = (value: number) => value.toFixed(1);
  const dimOffset = 9;
  // Width over the front view, on the side away from the top view.
  if (first) writer.dimensionH(f.x, f.x + size.x * s, f.y, f.y - dimOffset, mm(size.x));
  else writer.dimensionH(f.x, f.x + size.x * s, f.y + size.z * s, f.y + size.z * s + dimOffset, mm(size.x));
  // Height beside the front view, depth beside the top view: away from the side view.
  const sideX = first ? f.x + size.x * s : f.x;
  const sign = first ? 1 : -1;
  writer.dimensionV(f.y, f.y + size.z * s, sideX, sideX + sign * dimOffset, mm(size.z));
  writer.dimensionV(t.y, t.y + size.y * s, sideX, sideX + sign * dimOffset, mm(size.y));

  // --- frame and title block ---------------------------------------------------
  writer.rect(MARGIN, MARGIN, paper.width - 2 * MARGIN, paper.height - 2 * MARGIN, true);
  const tbY = paper.height - MARGIN - TITLE_HEIGHT;
  const tbX = MARGIN;
  const tbW = paper.width - 2 * MARGIN;
  writer.line(tbX, tbY, tbX + tbW, tbY, true);

  const weightGrams = options.densityGCm3 !== null ? (volumeMm3 / 1000) * options.densityGCm3 : null;
  // Cells run right to left, as the sheet is read in Hebrew.
  const cells: { labelHe: string; value: string; span?: number }[] = [
    { labelHe: "שם קובץ", value: options.fileName, span: 2 },
    { labelHe: "גיבוב תוכן", value: options.hash },
    { labelHe: "תאריך", value: isoDate(options.date) },
    { labelHe: "קנה מידה", value: chosen.label },
    { labelHe: "יחידות", value: "מ״מ" },
    { labelHe: "חומר", value: options.materialNameHe, span: 2 },
    { labelHe: "כמות", value: String(options.quantity) },
    { labelHe: "משקל ליחידה", value: weightGrams !== null ? `${weightGrams.toFixed(1)} g` : "-" },
    { labelHe: "מידות כלליות", value: `${mm(size.x)} x ${mm(size.y)} x ${mm(size.z)} mm`, span: 2 },
    ...(options.unitPriceIls !== null ? [{ labelHe: "מחיר ליחידה", value: `${options.unitPriceIls.toFixed(2)} ILS` }] : []),
    ...(options.customer.trim() !== "" ? [{ labelHe: "לקוח", value: options.customer.trim(), span: 2 }] : []),
  ];
  const gridW = tbW * 0.6;
  const gridX = tbX + tbW - gridW;
  const columns = 4;
  const rows = 4;
  const cellW = gridW / columns;
  const cellH = (TITLE_HEIGHT - 8) / rows;
  writer.line(gridX, tbY, gridX, tbY + TITLE_HEIGHT, false);
  let slot = 0;
  for (const cell of cells) {
    const span = cell.span ?? 1;
    if ((slot % columns) + span > columns) slot += columns - (slot % columns);
    if (slot >= columns * rows) break;
    const col = slot % columns;
    const rowIndex = Math.floor(slot / columns);
    const right = gridX + gridW - col * cellW;
    const y = tbY + rowIndex * cellH;
    writer.rect(right - span * cellW, y, span * cellW, cellH);
    writer.text(right - 1.5, y + 2.9, 2, cell.labelHe, "end");
    // Shrink a long value to its cell.
    let valueSize = 3.3;
    const room = span * cellW - 5;
    const natural = writer.width(cell.value, valueSize);
    if (natural > room) valueSize = Math.max(1.6, (valueSize * room) / natural);
    writer.text(right - 2, y + cellH - 1.8, valueSize, cell.value, "end");
    slot += span;
  }
  // The fixed note, across the bottom of the grid.
  writer.line(gridX, tbY + rows * cellH, gridX + gridW, tbY + rows * cellH);
  writer.text(gridX + gridW - 1.5, tbY + TITLE_HEIGHT - 2.6, 3, TOLERANCE_NOTE_HE, "end");

  // Projection symbol, signature box and notes on the left part.
  const leftW = tbW - gridW;
  const symbolW = 34;
  const sx = gridX - symbolW;
  writer.line(sx, tbY, sx, tbY + TITLE_HEIGHT);
  writer.text(sx + symbolW - 1.5, tbY + 3.4, 2.3, first ? "היטל: זווית ראשונה" : "היטל: זווית שלישית", "end");
  // Truncated cone seen from the side (narrow end to the left) and from its
  // narrow end. First angle: the end view is drawn on the far side, the right.
  const cy = tbY + 17;
  const coneX = first ? sx + 5 : sx + 19;
  const circleX = first ? sx + 25 : sx + 9;
  writer.line(coneX, cy - 2.2, coneX + 10, cy - 4.4);
  writer.line(coneX + 10, cy - 4.4, coneX + 10, cy + 4.4);
  writer.line(coneX + 10, cy + 4.4, coneX, cy + 2.2);
  writer.line(coneX, cy + 2.2, coneX, cy - 2.2);
  writer.items.push({ kind: "circle", cx: circleX, cy, r: 4.4, widthMm: LINE.thin }, { kind: "circle", cx: circleX, cy, r: 2.2, widthMm: LINE.thin });
  writer.items.push({ kind: "lines", data: [coneX - 2, cy, coneX + 12, cy, circleX - 6, cy, circleX + 6, cy, circleX, cy - 6, circleX, cy + 6], widthMm: 0.1, dash: [2, 0.8] });
  if (noteHe) writer.text(sx + symbolW - 1.5, tbY + 30, 2, noteHe.length > 34 ? "קנה המידה אינו מתאים לדף" : noteHe, "end");

  // Signature.
  const signW = leftW - symbolW;
  writer.text(tbX + signW - 1.5, tbY + 3.4, 2.3, "אישור הלקוח: שם, חתימה ותאריך", "end");
  writer.line(tbX + 4, tbY + 19, tbX + signW - 4, tbY + 19);
  writer.line(tbX, tbY + 23, tbX + signW, tbY + 23);
  writer.text(tbX + signW - 1.5, tbY + 26.4, 2.3, "הערות", "end");
  // Notes, wrapped to the box.
  const words = options.notes.trim().slice(0, 200).split(/\s+/).filter(Boolean);
  const linesOut: string[] = [];
  let current = "";
  for (const word of words) {
    const candidate = current === "" ? word : `${current} ${word}`;
    if (writer.width(candidate, 2.6) > signW - 4 && current !== "") {
      linesOut.push(current);
      current = word;
    } else current = candidate;
  }
  if (current !== "") linesOut.push(current);
  linesOut.slice(0, 5).forEach((text, index) => writer.text(tbX + signW - 1.5, tbY + 30.5 + index * 3.4, 2.6, text, "end"));

  return {
    sheet: {
      widthMm: paper.width,
      heightMm: paper.height,
      items: [...edgeItems, ...writer.finish()],
      title: `${options.fileName} - approval drawing`,
    },
    scaleLabel: chosen.label,
    noteHe,
    dimensionsMm: size,
    weightGrams,
  };
}
