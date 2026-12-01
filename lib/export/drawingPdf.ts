/**
 * A minimal PDF writer for the customer drawing (F-29): one page of lines,
 * filled outlines and Latin text, written object by object — no library.
 *
 * What it writes is deliberately the simplest valid PDF 1.4: a catalog, a
 * page tree, one page, one UNCOMPRESSED content stream and the standard
 * Helvetica font (which every viewer has, so nothing is embedded). Hebrew is
 * not written as text at all: the sheet model carries Hebrew as glyph
 * OUTLINES (see drawing.ts), which are filled paths here. That avoids
 * embedding and subsetting a font, and it cannot come out reversed or as
 * boxes in any viewer; the price is that Hebrew on the sheet is not
 * selectable or searchable.
 *
 * The same sheet model is also rendered as SVG, for the on-screen preview.
 */

/** Sheet coordinates: millimetres, origin top-left, y DOWN. */
export type SheetItem =
  | { kind: "lines"; /** x1, y1, x2, y2 per segment */ data: ArrayLike<number>; widthMm: number; dash?: [number, number] }
  | { kind: "circle"; cx: number; cy: number; r: number; widthMm: number }
  /** Closed sub-paths filled with the non-zero rule (glyph outlines). */
  | { kind: "fill"; path: PathCommand[] }
  /** ASCII text in Helvetica; `rotate` 90 reads bottom-to-top. */
  | { kind: "text"; x: number; y: number; sizeMm: number; text: string; anchor: "start" | "middle" | "end"; rotate?: 0 | 90; bold?: boolean };

export type PathCommand =
  | { c: "M"; x: number; y: number }
  | { c: "L"; x: number; y: number }
  | { c: "C"; x1: number; y1: number; x2: number; y2: number; x: number; y: number }
  | { c: "Z" };

export interface Sheet {
  widthMm: number;
  heightMm: number;
  items: SheetItem[];
  /** Document information. ASCII only. */
  title: string;
}

/** Helvetica advance widths for ASCII 32..126, in 1/1000 em (Adobe AFM). */
const HELVETICA_WIDTHS = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556,
  556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556,
  556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];

/** True when a string can be written as Helvetica text. */
export function isAscii(text: string): boolean {
  return /^[\x20-\x7e]*$/.test(text);
}

/** Width of an ASCII string in Helvetica, in the units of `size`. */
export function helveticaWidth(text: string, size: number): number {
  let width = 0;
  for (let i = 0; i < text.length; i++) width += HELVETICA_WIDTHS[text.charCodeAt(i) - 32] ?? 556;
  return (width / 1000) * size;
}

const MM_TO_PT = 72 / 25.4;
const n = (value: number): string => {
  const rounded = Math.round(value * 1000) / 1000;
  return Object.is(rounded, -0) ? "0" : String(rounded);
};
const pdfString = (text: string): string => `(${text.replace(/[\\()]/g, (ch) => `\\${ch}`)})`;

function contentStream(sheet: Sheet): string {
  const out: string[] = [];
  // Millimetres, y down: flip once, here.
  out.push(`${n(MM_TO_PT)} 0 0 ${n(-MM_TO_PT)} 0 ${n(sheet.heightMm * MM_TO_PT)} cm`);
  out.push("0 G 0 g 1 J 1 j");
  for (const item of sheet.items) {
    switch (item.kind) {
      case "lines": {
        if (item.data.length < 4) break;
        out.push(`${n(item.widthMm)} w ${item.dash ? `[${n(item.dash[0])} ${n(item.dash[1])}] 0 d` : "[] 0 d"}`);
        for (let i = 0; i + 3 < item.data.length; i += 4) {
          out.push(`${n(item.data[i])} ${n(item.data[i + 1])} m ${n(item.data[i + 2])} ${n(item.data[i + 3])} l`);
        }
        out.push("S");
        break;
      }
      case "circle": {
        // Four cubic arcs.
        const k = 0.5522847498 * item.r;
        const { cx, cy, r } = item;
        out.push(
          `${n(item.widthMm)} w [] 0 d`,
          `${n(cx + r)} ${n(cy)} m`,
          `${n(cx + r)} ${n(cy + k)} ${n(cx + k)} ${n(cy + r)} ${n(cx)} ${n(cy + r)} c`,
          `${n(cx - k)} ${n(cy + r)} ${n(cx - r)} ${n(cy + k)} ${n(cx - r)} ${n(cy)} c`,
          `${n(cx - r)} ${n(cy - k)} ${n(cx - k)} ${n(cy - r)} ${n(cx)} ${n(cy - r)} c`,
          `${n(cx + k)} ${n(cy - r)} ${n(cx + r)} ${n(cy - k)} ${n(cx + r)} ${n(cy)} c`,
          "S"
        );
        break;
      }
      case "fill": {
        if (item.path.length === 0) break;
        for (const command of item.path) {
          if (command.c === "M") out.push(`${n(command.x)} ${n(command.y)} m`);
          else if (command.c === "L") out.push(`${n(command.x)} ${n(command.y)} l`);
          else if (command.c === "C") {
            out.push(`${n(command.x1)} ${n(command.y1)} ${n(command.x2)} ${n(command.y2)} ${n(command.x)} ${n(command.y)} c`);
          } else out.push("h");
        }
        out.push("f");
        break;
      }
      case "text": {
        const width = helveticaWidth(item.text, item.sizeMm);
        const shift = item.anchor === "middle" ? -width / 2 : item.anchor === "end" ? -width : 0;
        // The page is flipped, so the text matrix flips back. Rotated text
        // runs up the page (towards smaller y).
        const matrix =
          item.rotate === 90
            ? `0 -1 -1 0 ${n(item.x)} ${n(item.y - shift)}`
            : `1 0 0 -1 ${n(item.x + shift)} ${n(item.y)}`;
        out.push(`BT /${item.bold ? "F2" : "F1"} ${n(item.sizeMm)} Tf ${matrix} Tm ${pdfString(item.text)} Tj ET`);
        break;
      }
    }
  }
  return out.join("\n");
}

/** Serialise the sheet as a one-page PDF. */
export function sheetToPdf(sheet: Sheet, creationDate: Date): Uint8Array {
  const stream = contentStream(sheet);
  const pad = (value: number) => String(value).padStart(2, "0");
  const stamp = `D:${creationDate.getUTCFullYear()}${pad(creationDate.getUTCMonth() + 1)}${pad(creationDate.getUTCDate())}${pad(creationDate.getUTCHours())}${pad(creationDate.getUTCMinutes())}${pad(creationDate.getUTCSeconds())}Z`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${n(sheet.widthMm * MM_TO_PT)} ${n(sheet.heightMm * MM_TO_PT)}] /Contents 4 0 R /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> >>`,
    // Every byte of the stream is ASCII, so its length in bytes is its length.
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>",
    `<< /Title ${pdfString(sheet.title.replace(/[^\x20-\x7e]/g, "?"))} /Producer (PrintCraft drawing) /CreationDate (${stamp}) >>`,
  ];
  let body = "%PDF-1.4\n%\xe2\xe3\xcf\xd3\n";
  const offsets: number[] = [];
  objects.forEach((object, index) => {
    offsets.push(body.length);
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) body += `${String(offset).padStart(10, "0")} 00000 n \n`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 7 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  // One byte per character: the body is Latin-1 by construction.
  const bytes = new Uint8Array(body.length);
  for (let i = 0; i < body.length; i++) bytes[i] = body.charCodeAt(i) & 0xff;
  return bytes;
}

const escapeXml = (text: string): string => text.replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch] as string);

/** The same sheet as SVG, for the on-screen preview. */
export function sheetToSvg(sheet: Sheet): string {
  const out: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n(sheet.widthMm)} ${n(sheet.heightMm)}" width="${n(sheet.widthMm)}mm" height="${n(sheet.heightMm)}mm">`,
    `<rect width="100%" height="100%" fill="#fff"/>`,
  ];
  for (const item of sheet.items) {
    if (item.kind === "lines") {
      let d = "";
      for (let i = 0; i + 3 < item.data.length; i += 4) d += `M${n(item.data[i])} ${n(item.data[i + 1])}L${n(item.data[i + 2])} ${n(item.data[i + 3])}`;
      if (d) out.push(`<path d="${d}" fill="none" stroke="#000" stroke-width="${n(item.widthMm)}" stroke-linecap="round"${item.dash ? ` stroke-dasharray="${n(item.dash[0])} ${n(item.dash[1])}"` : ""}/>`);
    } else if (item.kind === "circle") {
      out.push(`<circle cx="${n(item.cx)}" cy="${n(item.cy)}" r="${n(item.r)}" fill="none" stroke="#000" stroke-width="${n(item.widthMm)}"/>`);
    } else if (item.kind === "fill") {
      const d = item.path
        .map((command) =>
          command.c === "M" || command.c === "L"
            ? `${command.c}${n(command.x)} ${n(command.y)}`
            : command.c === "C"
              ? `C${n(command.x1)} ${n(command.y1)} ${n(command.x2)} ${n(command.y2)} ${n(command.x)} ${n(command.y)}`
              : "Z"
        )
        .join("");
      out.push(`<path d="${d}" fill="#000"/>`);
    } else {
      const rotate = item.rotate === 90 ? ` transform="rotate(-90 ${n(item.x)} ${n(item.y)})"` : "";
      out.push(
        `<text x="${n(item.x)}" y="${n(item.y)}" font-family="Helvetica, Arial, sans-serif" font-size="${n(item.sizeMm)}"${item.bold ? ' font-weight="bold"' : ""} text-anchor="${item.anchor}"${rotate}>${escapeXml(item.text)}</text>`
      );
    }
  }
  out.push("</svg>");
  return out.join("");
}
