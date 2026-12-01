/**
 * Build-sheet sections added through `extraReportSections`: calibration,
 * kits, order completeness and the identifier table. Each returns a ready
 * HTML fragment, with every piece of text escaped here.
 */

import type { CopyIdTable, OrderLine } from "./orders";
import { isUnitScale, type ScaleFactors } from "./scale";
import type { BuildResult, KitInfo, NestPart } from "./types";

const esc = (s: string): string => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const n0 = (v: number): string => Math.round(v).toString();

export function scaleSection(factors: ScaleFactors | null, materialNameHe: string): string {
  if (isUnitScale(factors) || !factors) return `<h2>כיול מידות</h2><p class="note">ללא סקיילינג (מקדמים 1.000).</p>`;
  const f = factors.map((v) => v.toFixed(3));
  return `<h2>כיול מידות</h2><p class="warn">כיול פעיל ל-${esc(materialNameHe)}: <span dir="ltr">X ${f[0]} · Y ${f[1]} · Z ${f[2]}</span>. כל חלק הוגדל סביב מרכזו בקובצי הייצוא; המרווחים והגבולות נבדקו מחדש אחרי ההגדלה. פרופיל ההדפסה של HP כבר מפצה על התכווצות: המקדם הוא תיקון שיורי בלבד, ואין להוסיף פיצוי בתוכנה אחרת.</p>`;
}

/** Kits whose block stands in this build (`build` before the blocks are taken apart). */
export function kitsSection(build: BuildResult, kits: KitInfo[] | undefined, nameOf: (partId: string) => string): string {
  const here = (kits ?? []).filter((k) => build.placements.some((p) => p.partId === k.kitId));
  if (here.length === 0) return "";
  const rows = here
    .map((k) => {
      const block = build.placements.find((p) => p.partId === k.kitId)!;
      return `<tr><td>${esc(k.name)}</td><td>${k.contents.map((c) => `${c.count}× ${esc(nameOf(c.partId))}`).join(", ")}</td><td dir="ltr">${block.boundsMm.min.map(n0).join(" / ")}</td><td dir="ltr">${[0, 1, 2].map((a) => n0(block.boundsMm.max[a] - block.boundsMm.min[a])).join(" × ")}</td></tr>`;
    })
    .join("");
  return `<h2>ערכות</h2><table><tr><th>ערכה</th><th>תכולה</th><th>פינת הגוש X/Y/Z (מ״מ)</th><th>גודל הגוש (מ״מ)</th></tr>${rows}</table>`;
}

export function ordersSection(lines: OrderLine[]): string {
  if (lines.length === 0) return "";
  const rows = lines
    .map(
      (l) =>
        `<tr><td>${esc(l.orderRef)}</td><td>${l.requested}</td><td>${l.placed}</td><td>${l.missing}</td><td>${l.builds.join(", ") || "—"}</td><td>${l.missing === 0 ? "✓ מלאה" : `▲ חסרים ${l.missing}: ${l.parts.filter((p) => p.missing > 0).map((p) => `${p.missing}× ${esc(p.name)}`).join(", ")}`}</td></tr>`
    )
    .join("");
  return `<h2>שלמות הזמנות</h2><table><tr><th>הזמנה</th><th>התבקשו</th><th>שובצו</th><th>חסרים</th><th>עוגות</th><th>מצב</th></tr>${rows}</table>`;
}

/** Identifier ↔ copy ↔ order ↔ position, for the copies of one build, sorted by identifier. */
export function copyIdsSection(table: CopyIdTable, buildIndex: number, parts: NestPart[], engraved: boolean): string {
  const rows = table.rows.filter((r) => r.buildIndex === buildIndex).sort((a, b) => a.id.localeCompare(b.id, "en", { numeric: true }));
  if (rows.length === 0) return "";
  const byId = new Map(parts.map((p) => [p.id, p]));
  const body = rows
    .map(
      (r) =>
        `<tr><td dir="ltr"><b>${esc(r.id)}</b></td><td>${esc(byId.get(r.partId)?.name ?? r.partId)}</td><td>${r.instance + 1}</td><td>${esc(r.orderRef)}</td><td>${r.buildIndex + 1}</td><td>${r.index}</td><td dir="ltr">${r.positionMm.map(n0).join(" / ")}</td></tr>`
    )
    .join("");
  const how = engraved
    ? "המזהה מוטבע על העותקים שהוכן בהם אזור תווית."
    : "המזהים אינם מוטבעים על החלקים: זיהוי לפי המיקום והמספר במפת הפריקה.";
  return `<h2>מזהים לעותקים</h2><p class="note">${how}${table.notesHe.length ? " " + table.notesHe.map(esc).join(" ") : ""}</p><table><tr><th>מזהה</th><th>חלק</th><th>עותק</th><th>הזמנה</th><th>עוגה</th><th>מספר במפה</th><th>פינה X/Y/Z (מ״מ)</th></tr>${body}</table>`;
}

/**
 * Parts whose geometry was changed in part preparation (hollowed, drained,
 * thickened, cut, wrapped), with the sign-off recorded there. The customer
 * sent a different shape, and the build sheet is where that is on record.
 */
export function geometryChangesSection(rows: { name: string; note: string }[]): string {
  if (rows.length === 0) return "";
  return `<h2>שינויים בגאומטריה של הלקוח</h2><table><thead><tr><th>חלק</th><th>מה שונה ומי אישר</th></tr></thead><tbody>${rows
    .map((r) => `<tr><td>${esc(r.name)}</td><td>${esc(r.note)}</td></tr>`)
    .join("")}</tbody></table>`;
}

