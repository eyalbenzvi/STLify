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
import type { MjfCostRates, MjfMachineProfile, MjfMaterialProfile, MjfNestSettings } from "@/lib/mjf/profiles";
import type { BuildResult, NestPart, NestResult } from "./types";

const esc = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const n1 = (v: number): string => v.toFixed(1);
const n0 = (v: number): string => Math.round(v).toLocaleString("en-US");

/**
 * Distinct, print-friendly colour for the i-th unique part, as #rrggbb so
 * the same value works in SVG, CSS and three.js. Golden-angle hue steps
 * keep neighbours in the list far apart on the wheel.
 */
export function partColor(i: number): string {
  const h = ((i * 137.508) % 360) / 60;
  const s = 0.62, l = 0.52;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs((h % 2) - 1));
  const m = l - c / 2;
  const [r, g, b] = h < 1 ? [c, x, 0] : h < 2 ? [x, c, 0] : h < 3 ? [0, c, x] : h < 4 ? [0, x, c] : h < 5 ? [x, 0, c] : [c, 0, x];
  const hex = (v: number): string => Math.round((v + m) * 255).toString(16).padStart(2, "0");
  return `#${hex(r)}${hex(g)}${hex(b)}`;
}

function areaChart(build: BuildResult, chamberArea: number): string {
  const w = 560, h = 120;
  const a = build.layerAreaMm2;
  let max = 0;
  for (const v of a) if (v > max) max = v;
  if (max <= 0) return "";
  const pts: string[] = [];
  for (let i = 0; i < a.length; i++) {
    pts.push(`${((i / Math.max(1, a.length - 1)) * w).toFixed(1)},${(h - (a[i] / max) * h).toFixed(1)}`);
  }
  return `<svg viewBox="0 0 ${w} ${h + 18}" width="100%" role="img" aria-label="שטח חתך לפי גובה">
<polygon points="0,${h} ${pts.join(" ")} ${w},${h}" fill="#bfdbfe" stroke="#2563eb" stroke-width="1"/>
<text x="0" y="${h + 14}" font-size="10">תחתית</text><text x="${w}" y="${h + 14}" font-size="10" text-anchor="end">גובה ${n0(build.heightMm)} מ״מ</text>
<text x="${w / 2}" y="${h + 14}" font-size="10" text-anchor="middle">שיא: ${n1((max / chamberArea) * 100)}% משטח התא</text></svg>`;
}

function unpackMap(
  build: BuildResult,
  parts: NestPart[],
  machine: MjfMachineProfile,
  bandMm: number
): string {
  const order = [...new Set(build.placements.map((p) => p.partId))].sort();
  const colorOf = new Map(order.map((id, i) => [id, partColor(i)]));
  const nameOf = new Map(parts.map((p) => [p.id, p.name]));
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
        return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${rw.toFixed(1)}" height="${rh.toFixed(1)}" fill="${colorOf.get(p.partId)}" fill-opacity="0.55" stroke="#1e293b" stroke-width="0.6"/>
<text x="${(x + rw / 2).toFixed(1)}" y="${(y + rh / 2 + 3).toFixed(1)}" font-size="${Math.max(6, Math.min(11, rw / 3)).toFixed(0)}" text-anchor="middle">${i + 1}</text>`;
      })
      .join("\n");
    const list = here
      .map(({ p, i }) => `<li><b>${i + 1}</b> ${esc(nameOf.get(p.partId) ?? p.partId)} (עותק ${p.instance + 1})</li>`)
      .join("");
    bands.push(`<section class="band"><h3>גובה ${n0(low)}–${n0(top)} מ״מ · ${here.length} חלקים</h3>
<div class="bandrow"><svg viewBox="0 0 ${w.toFixed(0)} ${h.toFixed(0)}" width="${w.toFixed(0)}" height="${h.toFixed(0)}" class="map">
<rect x="0" y="0" width="${w.toFixed(0)}" height="${h.toFixed(0)}" fill="#f8fafc" stroke="#94a3b8"/>${rects}</svg><ol class="plist">${list}</ol></div></section>`);
  }
  return bands.join("\n");
}

export interface ReportContext {
  title: string;
  parts: NestPart[];
  machine: MjfMachineProfile;
  material: MjfMaterialProfile;
  settings: MjfNestSettings;
  rates: MjfCostRates;
  /** Unplaced parts of the whole run, shown on the first build's sheet. */
  result?: NestResult;
  dateHe?: string;
}

/** Self-contained HTML report for one build. */
export function buildReportHtml(build: BuildResult, ctx: ReportContext): string {
  const { machine, material, settings, rates, parts } = ctx;
  const q = buildQuantities(build.fusedVolumeMm3, build.heightMm, machine, material);
  const cost = buildCost(q, rates);
  const chamberArea = machine.buildVolumeMm.x * machine.buildVolumeMm.y;
  const byId = new Map(parts.map((p) => [p.id, p]));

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
  const volumeOf = (id: string): number => byId.get(id)?.volumeMm3 ?? 0;
  for (const [id, g] of groups) g.volume = volumeOf(id) * g.count;
  const order = [...groups.keys()].sort();
  const money = (v: number | null): string => (v === null ? "—" : `${n0(v)} ${rates.currencyHe}`);
  const rows = order
    .map((id, i) => {
      const g = groups.get(id)!;
      const part = byId.get(id);
      const share = partShare({ volumeMm3: g.volume, boxVolumeMm3: g.box }, { volumeMm3: build.fusedVolumeMm3, boxVolumeMm3: totalBox });
      return `<tr><td><span class="sw" style="background:${partColor(i)}"></span>${esc(part?.name ?? id)}</td><td>${esc(part?.orderRef ?? "")}</td><td>${g.count}</td>
<td>${n1((g.volume / 1000) * material.partDensityGCm3)}</td><td>${n1(share * 100)}%</td><td>${money(cost.price === null ? null : cost.price * share)}</td></tr>`;
    })
    .join("\n");

  const unplaced =
    ctx.result && ctx.result.unplaced.length > 0 && build.index === 0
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
    warn.push(`${build.interlocked.length} חלקים לכודים בתוך חלק אחר או שלובים בו, ולא ניתן יהיה להפריד אותם אחרי ההדפסה.`);
  }
  const costNote =
    cost.cost === null
      ? `<p class="note">לא הוזנו כל המחירים (${cost.missingHe.map(esc).join(", ")}), ולכן מוצגות כמויות בלבד.</p>`
      : `<p>עלות: ${money(cost.cost)} · מחיר כולל מרווח: ${money(cost.price)}</p>`;

  return `<!doctype html><html lang="he" dir="rtl"><head><meta charset="utf-8"><title>${esc(ctx.title)} · עוגה ${build.index + 1}</title>
<style>
body{font-family:system-ui,Arial,sans-serif;margin:24px;color:#0f172a;font-size:13px}
h1{font-size:20px;margin:0 0 4px}h2{font-size:15px;margin:22px 0 8px;border-bottom:1px solid #cbd5e1;padding-bottom:4px}h3{font-size:13px;margin:0 0 6px}
table{border-collapse:collapse;width:100%}th,td{border:1px solid #cbd5e1;padding:4px 8px;text-align:right}th{background:#f1f5f9}
.kpi{display:flex;flex-wrap:wrap;gap:10px}.kpi div{border:1px solid #cbd5e1;border-radius:6px;padding:8px 12px;min-width:120px}
.kpi b{display:block;font-size:17px}.note{color:#64748b}.warn{background:#fff7ed;border:1px solid #fdba74;padding:8px 12px;border-radius:6px}
.sw{display:inline-block;width:10px;height:10px;margin-inline-end:6px;border:1px solid #334155}
.band{break-inside:avoid;margin-bottom:16px}.bandrow{display:flex;gap:16px;align-items:flex-start}.map{flex:none}
.plist{columns:2;margin:0;padding-inline-start:18px;font-size:12px}
@media print{body{margin:10mm}.band{page-break-inside:avoid}}
</style></head><body>
<h1>${esc(ctx.title)} · עוגה ${build.index + 1}</h1>
<p class="note">${esc(machine.nameHe)} · ${esc(material.nameHe)}${ctx.dateHe ? " · " + esc(ctx.dateHe) : ""}</p>
<div class="kpi">
<div>חלקים<b>${build.placements.length}</b></div>
<div>צפיפות<b>${n1(build.densityPct)}%</b></div>
<div>צפיפות בגובה המנוצל<b>${n1(build.densityOfUsedHeightPct)}%</b></div>
<div>גובה<b>${n0(build.heightMm)} מ״מ</b></div>
<div>זמן הדפסה (הערכה)<b>${n1(q.printHours)} ש׳</b></div>
<div>קירור (הערכה)<b>${n1(q.coolingHours)} ש׳</b></div>
<div>חומר מותך<b>${n0(q.fusedGrams)} ג׳</b></div>
<div>אבקה טרייה נדרשת<b>${n0(q.freshPowderGrams)} ג׳</b></div>
</div>
${warn.map((wn) => `<p class="warn">${esc(wn)}</p>`).join("")}
${costNote}
<p class="note">מרחק מינימלי ${settings.spacingMm} מ״מ · שוליים ${settings.marginSideMm}/${settings.marginBottomMm}/${settings.marginTopMm} מ״מ (צד/תחתית/עליון) · רשת חיפוש ${settings.voxelMm} מ״מ. זמני ההדפסה והקירור הם הערכות.</p>
<h2>שטח חתך מותך לפי גובה</h2>
${areaChart(build, chamberArea)}
<h2>חלקים בעוגה</h2>
<table><tr><th>חלק</th><th>הזמנה</th><th>כמות</th><th>משקל (ג׳)</th><th>חלק יחסי בעוגה</th><th>מחיר</th></tr>${rows}</table>
${unplaced}
<h2>מפת פירוק</h2>
<p class="note">מבט מלמעלה, מהשכבה העליונה כלפי מטה. כל חלק מופיע ברצועה שבה נמצא הקצה העליון שלו. המספרים תואמים לעמודת index בקובץ המיקומים.</p>
${unpackMap(build, parts, machine, 40)}
</body></html>`;
}
