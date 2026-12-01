/**
 * Printable build sheet and unpacking map, as one self-contained HTML page.
 *
 * HTML rather than PDF: the browser prints it to PDF on demand, it needs no
 * library, and Hebrew right-to-left text is rendered by the engine that is
 * best at it. The unpacking map exists because the hardest manual step in an
 * MJF shop is telling near-identical grey parts apart as they come out of
 * the powder — the map says what to expect at each depth.
 */

import { buildCost, buildQuantities, partShare } from "@/lib/mjf/cost";
import type { MjfCostRates, MjfMachineProfile, MjfMaterialProfile } from "@/lib/mjf/profiles";
import { wallMargins, type MjfNestSettings } from "./settings";
import { meshDataBounds } from "@/lib/geometry/meshData";
import { HE } from "@/lib/mjf/hebrew";
import type { BuildResult, NestPart, NestResult } from "./types";

const esc = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const n1 = (v: number): string => v.toFixed(1);
const n0 = (v: number): string => Math.round(v).toLocaleString("en-US");

/**
 * Colour of the i-th unique part, as #rrggbb so the same value works in
 * SVG, CSS and three.js.
 *
 * Hues run from green-teal through blue to magenta only. Red, amber and
 * plain green mean "blocks printing", "check this" and "fine" everywhere
 * else in the product; a bracket drawn in alarm red reads as a bracket with
 * a problem. Lightness alternates so neighbours in the list stay apart.
 */
export function partColor(i: number): string {
  const hue = 160 + ((i * 67) % 170);
  const h = hue / 60;
  const s = 0.55;
  const l = [0.5, 0.38, 0.62][i % 3];
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs((h % 2) - 1));
  const m = l - c / 2;
  const [r, g, b] = h < 1 ? [c, x, 0] : h < 2 ? [x, c, 0] : h < 3 ? [0, c, x] : h < 4 ? [0, x, c] : h < 5 ? [x, 0, c] : [c, 0, x];
  const hex = (v: number): string => Math.round((v + m) * 255).toString(16).padStart(2, "0");
  return `#${hex(r)}${hex(g)}${hex(b)}`;
}

function areaChart(build: BuildResult, chamberArea: number, limitPct?: number): string {
  const w = 560, h = 120;
  const a = build.layerAreaMm2;
  let max = 0;
  for (const v of a) if (v > max) max = v;
  if (max <= 0) return "";
  const limit = limitPct !== undefined && limitPct < 100 ? (limitPct / 100) * chamberArea : null;
  const scale = Math.max(max, limit !== null ? limit * 1.08 : 0);
  const pts: string[] = [];
  for (let i = 0; i < a.length; i++) {
    pts.push(`${((i / Math.max(1, a.length - 1)) * w).toFixed(1)},${(h - (a[i] / scale) * h).toFixed(1)}`);
  }
  const limitLine =
    limit !== null
      ? `<line x1="0" x2="${w}" y1="${(h - (limit / scale) * h).toFixed(1)}" y2="${(h - (limit / scale) * h).toFixed(1)}" stroke="#ea580c" stroke-width="1.2" stroke-dasharray="6 4"/>
<text x="${w - 2}" y="${Math.max(10, h - (limit / scale) * h - 3).toFixed(1)}" font-size="10" text-anchor="end" fill="#c2410c">סף ${limitPct}%</text>`
      : "";
  return `<svg viewBox="0 0 ${w} ${h + 18}" width="100%" role="img" direction="ltr" style="direction:ltr" aria-label="שטח חתך לפי גובה">
<polygon points="0,${h} ${pts.join(" ")} ${w},${h}" fill="#bfdbfe" stroke="#2563eb" stroke-width="1"/>${limitLine}
<text x="0" y="${h + 14}" font-size="10">תחתית</text><text x="${w}" y="${h + 14}" font-size="10" text-anchor="end">גובה ${n0(build.heightMm)} מ״מ</text>
<text x="${w / 2}" y="${h + 14}" font-size="10" text-anchor="middle">שיא: ${n1((max / chamberArea) * 100)}% משטח התא</text></svg>`;
}

export interface ReportContext {
  title: string;
  /**
   * Name of the job as typed by the operator. Printed on the sheet and used
   * in file names, so paper, files and the machine's job list can be matched.
   */
  jobName?: string;
  parts: NestPart[];
  machine: MjfMachineProfile;
  material: MjfMaterialProfile;
  settings: MjfNestSettings;
  rates: MjfCostRates;
  /** The whole run: other builds, unplaced parts, cages. */
  result?: NestResult;
  dateHe?: string;
  /** Colour of a part, the SAME one the screen uses. */
  colorOf?: (partId: string) => string;
  /** Preview image of a part (data URL), where the caller can draw one. */
  thumbnailOf?: (partId: string) => string | null;
  /** Copies of a part ordered in total, to print "8 of 10". */
  orderedOf?: (partId: string) => number;
  /**
   * Further sections, appended after the unpacking map in the order given.
   * Each is a ready HTML fragment (typically `<h2>…</h2>` plus content) and
   * is inserted AS IS — the caller escapes any text it puts in.
   */
  extraReportSections?: string[];
}

/** Identifier of one build: job name plus build number. */
export function buildId(jobName: string | undefined, index: number): string {
  const n = String(index + 1).padStart(2, "0");
  return jobName ? `${jobName}-${n}` : `build-${n}`;
}

function unpackMap(
  build: BuildResult,
  ctx: ReportContext,
  colorOf: (id: string) => string,
  bandMm: number
): string {
  const { machine, parts } = ctx;
  const byId = new Map(parts.map((p) => [p.id, p]));
  const scale = 0.9;
  const w = machine.buildVolumeMm.x * scale, h = machine.buildVolumeMm.y * scale;
  const bands: string[] = [];
  // Top band first: that is the order parts come out of the powder.
  for (let top = Math.ceil(build.heightMm / bandMm) * bandMm; top > 0; top -= bandMm) {
    const low = top - bandMm;
    const here = build.placements
      .map((p, i) => ({ p, i }))
      .filter(({ p }) => p.boundsMm.max[2] > low && p.boundsMm.max[2] <= top);
    if (here.length === 0) continue;
    const rects = here
      .map(({ p, i }) => {
        const x = p.boundsMm.min[0] * scale;
        const y = (machine.buildVolumeMm.y - p.boundsMm.max[1]) * scale;
        const rw = (p.boundsMm.max[0] - p.boundsMm.min[0]) * scale;
        const rh = (p.boundsMm.max[1] - p.boundsMm.min[1]) * scale;
        return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${rw.toFixed(1)}" height="${rh.toFixed(1)}" fill="${colorOf(p.partId)}" fill-opacity="0.55" stroke="#1e293b" stroke-width="0.6"/>
<text x="${(x + rw / 2).toFixed(1)}" y="${(y + rh / 2 + 3).toFixed(1)}" font-size="${Math.max(6, Math.min(11, rw / 3)).toFixed(0)}" text-anchor="middle">${i + 1}</text>`;
      })
      .join("\n");
    const list = here
      .map(({ p, i }) => {
        const part = byId.get(p.partId);
        const order = part?.orderRef ? ` · ${esc(part.orderRef)}` : "";
        return `<li><b>${i + 1}</b> ${esc(part?.name ?? p.partId)} (עותק ${p.instance + 1})${order}</li>`;
      })
      .join("");
    bands.push(`<section class="band"><h3>גובה ${n0(low)}–${n0(top)} מ״מ · ${HE.parts(here.length)}</h3>
<div class="bandrow"><svg viewBox="0 0 ${w.toFixed(0)} ${h.toFixed(0)}" width="${w.toFixed(0)}" height="${h.toFixed(0)}" class="map">
<rect x="0" y="0" width="${w.toFixed(0)}" height="${h.toFixed(0)}" fill="#f8fafc" stroke="#94a3b8"/>${rects}</svg><ol class="plist">${list}</ol></div></section>`);
  }
  return bands.join("\n");
}

/** Self-contained HTML report for one build. */
export function buildReportHtml(build: BuildResult, ctx: ReportContext): string {
  const { machine, material, settings, rates, parts } = ctx;
  const q = buildQuantities(build.fusedVolumeMm3, build.heightMm, machine, material);
  const cost = buildCost(q, rates);
  const chamberArea = machine.buildVolumeMm.x * machine.buildVolumeMm.y;
  const byId = new Map(parts.map((p) => [p.id, p]));
  const id = buildId(ctx.jobName, build.index);

  // Per-part totals and cost share.
  const groups = new Map<string, { count: number; volume: number; box: number }>();
  let totalBox = 0;
  for (const p of build.placements) {
    const b = p.boundsMm;
    const box = (b.max[0] - b.min[0]) * (b.max[1] - b.min[1]) * (b.max[2] - b.min[2]);
    const g = groups.get(p.partId) ?? { count: 0, volume: 0, box: 0 };
    g.count++;
    g.box += box;
    totalBox += box;
    groups.set(p.partId, g);
  }
  for (const [pid, g] of groups) g.volume = (byId.get(pid)?.volumeMm3 ?? 0) * g.count;
  const order = [...groups.keys()].sort();
  const fallbackColor = new Map(order.map((pid, i) => [pid, partColor(i)]));
  const colorOf = (pid: string): string => ctx.colorOf?.(pid) ?? fallbackColor.get(pid) ?? "#64748b";
  const money = (v: number | null): string => (v === null ? "—" : `${n0(v)} ${rates.currencyHe}`);
  const sizeOf = (pid: string): string => {
    const part = byId.get(pid);
    if (!part) return "";
    const b = meshDataBounds(part.mesh);
    return `${n0(b.max.x - b.min.x)}×${n0(b.max.y - b.min.y)}×${n0(b.max.z - b.min.z)}`;
  };
  // Where the rest of an order went: "8 מתוך 10; 2 בעוגה 2".
  const elsewhere = (pid: string, here: number): string => {
    const ordered = ctx.orderedOf?.(pid);
    if (ordered === undefined) return String(here);
    const others: string[] = [];
    let placed = here;
    for (const other of ctx.result?.builds ?? []) {
      if (other.index === build.index) continue;
      const n = other.placements.filter((p) => p.partId === pid).length;
      if (n > 0) {
        others.push(`${n} בעוגה ${other.index + 1}`);
        placed += n;
      }
    }
    if (ordered > placed) others.push(`${ordered - placed} לא שובצו`);
    return `${here} מתוך ${ordered}${others.length ? ` (${others.join(", ")})` : ""}`;
  };
  const share = (pid: string): number => {
    const g = groups.get(pid)!;
    return partShare({ volumeMm3: g.volume, boxVolumeMm3: g.box }, { volumeMm3: build.fusedVolumeMm3, boxVolumeMm3: totalBox });
  };
  const thumb = (pid: string): string => {
    const url = ctx.thumbnailOf?.(pid);
    return url ? `<img src="${url}" width="48" height="48" alt="">` : `<span class="sw" style="background:${colorOf(pid)}"></span>`;
  };
  const rows = order
    .map((pid) => {
      const g = groups.get(pid)!;
      const part = byId.get(pid);
      const sh = share(pid);
      return `<tr><td class="pic">${thumb(pid)}</td><td><span class="sw" style="background:${colorOf(pid)}"></span>${esc(part?.name ?? pid)}</td>
<td dir="ltr">${sizeOf(pid)}</td><td>${esc(part?.orderRef ?? "")}</td><td>${esc(elsewhere(pid, g.count))}</td>
<td>${n1((g.volume / 1000) * material.partDensityGCm3)}</td><td>${n1(sh * 100)}%</td><td>${money(cost.price === null ? null : cost.price * sh)}</td><td class="tick"></td></tr>`;
    })
    .join("\n");

  // Sorting list: one block per order, for the person at the sorting table.
  const byOrder = new Map<string, string[]>();
  for (const pid of order) {
    const key = byId.get(pid)?.orderRef?.trim() || "";
    byOrder.set(key, [...(byOrder.get(key) ?? []), pid]);
  }
  const orderBlocks =
    byOrder.size > 1 || (byOrder.size === 1 && !byOrder.has(""))
      ? `<h2>מיון לפי הזמנה</h2>` +
        [...byOrder.entries()]
          .sort(([a], [b]) => a.localeCompare(b, "he"))
          .map(([key, pids]) => {
            const count = pids.reduce((s, pid) => s + groups.get(pid)!.count, 0);
            const grams = pids.reduce((s, pid) => s + (groups.get(pid)!.volume / 1000) * material.partDensityGCm3, 0);
            const items = pids
              .map((pid) => `<li><span class="box"></span>${thumb(pid)} ${esc(byId.get(pid)?.name ?? pid)} × ${groups.get(pid)!.count}</li>`)
              .join("");
            return `<section class="order"><h3>${key ? esc(key) : "ללא מספר הזמנה"} · ${HE.parts(count)} · ${n0(grams)} ג׳</h3><ul class="olist">${items}</ul></section>`;
          })
          .join("")
      : "";

  const cages = (ctx.result?.cages ?? []).filter((c) => groups.has(c.cageId));
  const cageBlock =
    cages.length > 0
      ? `<h2>תכולת הכלובים</h2><table><tr><th>כלוב</th><th>תכולה</th><th>פתח (מ״מ)</th><th>נפח הכלוב (סמ״ק)</th></tr>${cages
          .map(
            (c) =>
              `<tr><td>${esc(c.name)}</td><td>${c.contents
                .map((x) => `${x.count}× ${esc(byId.get(x.partId)?.name ?? x.partId)}${byId.get(x.partId)?.orderRef ? ` (${esc(byId.get(x.partId)!.orderRef!)})` : ""}`)
                .join(", ")}</td><td>${n1(c.openingMm)}</td><td>${c.cageVolumeMm3 !== undefined ? n1(c.cageVolumeMm3 / 1000) : "—"}</td></tr>`
          )
          .join("")}</table>`
      : "";

  const first = build.index === 0;
  const planSummary =
    first && ctx.result && ctx.result.builds.length > 1
      ? `<h2>סיכום התוכנית</h2><table><tr><th>עוגה</th><th>חלקים</th><th>גובה (מ״מ)</th><th>צפיפות</th><th>הדפסה (ש׳)</th><th>קירור (ש׳)</th></tr>${ctx.result.builds
          .map((b) => {
            const bq = buildQuantities(b.fusedVolumeMm3, b.heightMm, machine, material);
            return `<tr><td>${esc(buildId(ctx.jobName, b.index))}</td><td>${b.placements.length}</td><td>${n0(b.heightMm)}</td><td>${n1(b.densityPct)}%</td><td>${n1(bq.printHours)}</td><td>${n1(bq.coolingHours)}</td></tr>`;
          })
          .join("")}</table>`
      : "";
  const unplaced =
    ctx.result && ctx.result.unplaced.length > 0 && first
      ? `<h2>חלקים שלא שובצו</h2><table><tr><th>חלק</th><th>כמות</th><th>סיבה</th></tr>${ctx.result.unplaced
          .map((u) => `<tr><td>${esc(byId.get(u.partId)?.name ?? u.partId)}</td><td>${u.count}</td><td>${esc(u.reasonHe)}</td></tr>`)
          .join("")}</table>`
      : "";
  const warn: string[] = [];
  if (build.densityPct > settings.warnDensityPct) {
    warn.push(`הצפיפות (${n1(build.densityPct)}%) גבוהה מ-${settings.warnDensityPct}%. בצפיפות כזו איכות החלקים עלולה להיפגע.`);
  }
  if (build.spacingViolations.length > 0) {
    warn.push(`נמצאו ${build.spacingViolations.length} זוגות חלקים קרובים מהמרחק המינימלי.`);
  }
  if (build.interlocked.length > 0) {
    warn.push(`${HE.parts(build.interlocked.length)} לכודים בתוך חלק אחר או שלובים בו, ולא ניתן יהיה להפריד אותם אחרי ההדפסה.`);
  }
  if (build.manuallyEdited) warn.push("העוגה נערכה ידנית אחרי הקינון.");
  if ((build.zoneViolations ?? []).length > 0) warn.push(`${HE.parts(build.zoneViolations!.length)} חודרים לאזור אסור או שמור.`);
  const heat = build.heat;
  const heatLine = heat
    ? `<p class="note">עומס חום (הערכה, לא נתון של HP): שכבה עמוסה ${n0(heat.peakPct)}% בגובה ${n0(heat.peakZMm)} מ״מ${heat.peakPct > settings.heatAreaWarnPct ? " ▲" : ""} · קפיצה מרבית ${n0(heat.jumpPct)}% בגובה ${n0(heat.jumpZMm)} מ״מ${heat.jumpPct > settings.heatJumpWarnPct ? " ▲" : ""} · ריכוז מקומי ${n0(heat.localPct)}% בחלון ${n0(heat.windowMm)} מ״מ, גובה ${n0(heat.localZMm)} מ״מ${settings.heatLocalWarnPct < 100 && heat.localPct > settings.heatLocalWarnPct ? " ▲" : ""}${settings.heatEnforce ? ` · הסף ${settings.heatAreaWarnPct}% נאכף בקינון` : ""}</p>`
    : "";
  const [mx0, mx1, my0, my1] = wallMargins(settings);
  const zones = settings.zones ?? [];
  const zonesBlock =
    zones.length > 0 || settings.marginsPerWall
      ? `<h2>אזורי התא</h2><p class="note">שוליים: שמאל ${mx0} · ימין ${mx1} · קדמית ${my0} · אחורית ${my1} מ״מ</p>${
          zones.length > 0
            ? `<table><tr><th>אזור</th><th>סוג</th><th>פינה X/Y/Z (מ״מ)</th><th>גודל X/Y/Z (מ״מ)</th></tr>${zones
                .map((z) => `<tr><td>${esc(z.name)}</td><td>${z.kind === "samples" ? "שמור לדגימות" : "אסור"}</td><td dir="ltr">${z.minMm.map(n0).join(" / ")}</td><td dir="ltr">${z.sizeMm.map(n0).join(" / ")}</td></tr>`)
                .join("")}</table>`
            : ""
        }`
      : "";
  const costNote =
    cost.cost === null
      ? `<p class="note">לא הוזנו כל המחירים (${cost.missingHe.map(esc).join(", ")}), ולכן מוצגות כמויות בלבד.</p>`
      : `<p>עלות העוגה: ${money(cost.cost)} · מחיר כולל תוספת: ${money(cost.price)}</p>`;
  const blank = (label: string): string => `<div class="blank"><span>${label}</span><i></i></div>`;

  return `<!doctype html><html lang="he" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(id)}</title>
<style>
body{font-family:system-ui,Arial,sans-serif;margin:24px;color:#0f172a;font-size:13px}
h1{font-size:20px;margin:0 0 4px}h2{font-size:15px;margin:22px 0 8px;border-bottom:1px solid #cbd5e1;padding-bottom:4px}h3{font-size:13px;margin:0 0 6px}
table{border-collapse:collapse;width:100%}th,td{border:1px solid #cbd5e1;padding:4px 8px;text-align:right;vertical-align:middle}th{background:#f1f5f9}
.kpi{display:flex;flex-wrap:wrap;gap:10px}.kpi div{border:1px solid #cbd5e1;border-radius:6px;padding:8px 12px;min-width:120px}
.kpi b{display:block;font-size:17px}.note{color:#64748b}.warn{background:#fff7ed;border:1px solid #fdba74;padding:8px 12px;border-radius:6px}
.sw{display:inline-block;width:10px;height:10px;margin-inline-end:6px;border:1px solid #334155}
.pic{width:52px;text-align:center}.tick{width:34px}
.blanks{display:flex;flex-wrap:wrap;gap:8px 24px;margin:10px 0}.blank{display:flex;align-items:flex-end;gap:6px}.blank i{display:inline-block;width:130px;border-bottom:1px solid #475569;height:18px}
.band,.order{break-inside:avoid;margin-bottom:16px}.bandrow{display:flex;gap:16px;align-items:flex-start}.map{flex:none}
.plist{columns:2;margin:0;padding-inline-start:18px;font-size:12px}
.olist{list-style:none;margin:0;padding:0;display:flex;flex-wrap:wrap;gap:6px 22px}.olist li{display:flex;align-items:center;gap:6px}
.box{display:inline-block;width:14px;height:14px;border:1.5px solid #334155}
@media print{body{margin:10mm}.band,.order{page-break-inside:avoid}}
@media screen and (max-width:700px){body{margin:12px}table{display:block;overflow-x:auto;white-space:nowrap}.bandrow{flex-direction:column}.map{max-width:100%}.map svg{max-width:100%;height:auto}.plist{columns:1}.blank i{width:90px}}
</style></head><body>
<h1>${esc(ctx.title)} · <bdi dir="ltr">${esc(id)}</bdi></h1>
<p class="note">${esc(machine.nameHe)} · ${esc(material.nameHe)}${ctx.dateHe ? " · " + esc(ctx.dateHe) : ""}</p>
<div class="blanks">${blank("מפעיל")}${blank("אצוות אבקה / יחס רענון")}${blank("שעת התחלה")}${blank("שעת סיום")}${blank("אושר לפירוק")}</div>
<div class="kpi">
<div>חלקים<b>${build.placements.length}</b></div>
<div>צפיפות (נפח החלקים מתוך התא המלא)<b>${n1(build.densityPct)}%</b></div>
<div>גובה<b>${n0(build.heightMm)} מ״מ</b></div>
<div>זמן הדפסה (הערכה)<b>${n1(q.printHours)} ש׳</b></div>
<div>קירור טבעי מינימלי (הערכה)<b>${n1(q.coolingHours)} ש׳</b></div>
<div>משקל החלקים<b>${n0(q.fusedGrams)} ג׳</b></div>
<div>אבקה להעמסה (סה״כ)<b>${n1(q.loadedPowderGrams / 1000)} ק״ג</b></div>
<div>אבקה טרייה נצרכת<b>${n1(q.freshPowderGrams / 1000)} ק״ג</b></div>
</div>
${warn.map((wn) => `<p class="warn">${esc(wn)}</p>`).join("")}
${costNote}
<p class="note">מרחק מינימלי ${settings.spacingMm} מ״מ · שוליים ${settings.marginSideMm}/${settings.marginBottomMm}/${settings.marginTopMm} מ״מ (צד/תחתית/עליון) · רזולוציית קינון ${settings.voxelMm} מ״מ. זמני ההדפסה והקירור הם הערכות.</p>
${planSummary}
<h2>שטח חתך מותך לפי גובה</h2>
${areaChart(build, chamberArea, settings.heatAreaWarnPct)}
${heatLine}
${zonesBlock}
<h2>חלקים בעוגה</h2>
<table><tr><th></th><th>חלק</th><th>מידות (מ״מ)</th><th>הזמנה</th><th>בעוגה זו</th><th>משקל (ג׳)</th><th>חלק יחסי</th><th>מחיר</th><th>נספר</th></tr>${rows}</table>
${cageBlock}
${orderBlocks}
${unplaced}
<h2>מפת פריקה</h2>
<p class="note">מבט מלמעלה, מהשכבה העליונה כלפי מטה. כל חלק מופיע ברצועה שבה נמצא הקצה העליון שלו. המספרים תואמים לעמודת index בקובץ המיקומים.</p>
${unpackMap(build, ctx, colorOf, 40)}${(ctx.extraReportSections ?? []).map((section) => `\n${section}`).join("")}
</body></html>`;
}
