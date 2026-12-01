"use client";

/**
 * Measurement and live section for the part viewer (F-16).
 *
 * Lives outside MjfViewer: the hook returns a DOM overlay (toolbar, hint,
 * result list), scene nodes in the part's coordinates (dimension lines, the
 * section's filled face) and a pick handler, and the caller hands them to the
 * viewer's `overlay` / `partChildren` / `onPick` props.
 *
 * On a phone only the section and the two-tap free distance are offered; the
 * tools that need precise picking say so in one line instead of appearing.
 */

import { useThree } from "@react-three/fiber";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import * as THREE from "three";
import type { MeshData } from "@/lib/geometry/meshData";
import type { CircularRim } from "@/lib/mjf/features";
import { MeasureContext, angleBetweenFacesDeg, centerToCenter, faceToFace, freeDistance, pointToPlane, type PickedFace, type Vec3 } from "@/lib/mjf/measure";
import { sectionFrame, sliceMesh, type Axis, type Section } from "@/lib/mjf/section";
import { DesktopOnlyLine } from "./useDesktop";

type ToolId = "wall" | "hole" | "face-face" | "point-plane" | "center-center" | "angle" | "free";

const TOOLS: { id: ToolId; labelHe: string; hints: string[]; mobile: boolean }[] = [
  { id: "wall", labelHe: "עובי דופן", hints: ["הקישו על נקודה בחלק"], mobile: false },
  { id: "hole", labelHe: "קוטר חור", hints: ["הקישו על שפת החור או על הדופן שלו"], mobile: false },
  { id: "face-face", labelHe: "פאה לפאה", hints: ["הקישו על פאה ראשונה", "הקישו על פאה שנייה"], mobile: false },
  { id: "point-plane", labelHe: "נקודה למישור", hints: ["הקישו על נקודה", "הקישו על הפאה שממנה מודדים"], mobile: false },
  { id: "center-center", labelHe: "מרכז למרכז", hints: ["הקישו על חור ראשון", "הקישו על חור שני"], mobile: false },
  { id: "angle", labelHe: "זווית בין פאות", hints: ["הקישו על פאה ראשונה", "הקישו על פאה שנייה"], mobile: false },
  { id: "free", labelHe: "מרחק חופשי", hints: ["הקישו על נקודה ראשונה", "הקישו על נקודה שנייה"], mobile: true },
];

interface Result {
  id: number;
  text: string;
  from?: Vec3;
  to?: Vec3;
}

type Pending = { point: Vec3; face?: PickedFace | null; hole?: CircularRim | null };

const mm2 = (v: number): string => v.toFixed(2);

/** Clips the whole view at the section plane and draws the filled section face. */
function SectionView({ axis, positionMm, flip, section }: { axis: Axis; positionMm: number; flip: boolean; section: Section }) {
  const anchor = useRef<THREE.Group>(null);
  const get = useThree((s) => s.get);
  useEffect(() => {
    const node = anchor.current;
    if (!node) return;
    const { gl, invalidate } = get();
    node.updateWorldMatrix(true, false);
    const s = flip ? -1 : 1;
    const e = new THREE.Vector3(axis === "x" ? 1 : 0, axis === "y" ? 1 : 0, axis === "z" ? 1 : 0);
    // Keeps the side where s·(p − position) ≤ 0.
    const plane = new THREE.Plane(e.multiplyScalar(-s), s * positionMm).applyMatrix4(node.matrixWorld);
    gl.clippingPlanes = [plane];
    invalidate();
    return () => {
      gl.clippingPlanes = [];
      invalidate();
    };
  }, [get, axis, positionMm, flip]);

  const geometry = useMemo(() => {
    const { u, v, w } = sectionFrame(axis);
    const positions: number[] = [];
    const at = positionMm - (flip ? -1 : 1) * 0.03;
    for (const outer of section.loops) {
      if (outer.depth % 2 !== 0) continue;
      const shape = new THREE.Shape(outer.points.map(([x, y]) => new THREE.Vector2(x, y)));
      for (const inner of section.loops) {
        if (inner.depth !== outer.depth + 1) continue;
        const [px, py] = inner.points[0];
        // Inside this outline? (ray test against the outer loop)
        let inside = false;
        const o = outer.points;
        for (let i = 0, j = o.length - 1; i < o.length; j = i++) {
          if (o[i][1] > py !== o[j][1] > py && px < ((o[j][0] - o[i][0]) * (py - o[i][1])) / (o[j][1] - o[i][1]) + o[i][0]) inside = !inside;
        }
        if (inside) shape.holes.push(new THREE.Path(inner.points.map(([x, y]) => new THREE.Vector2(x, y))));
      }
      const flat = new THREE.ShapeGeometry(shape);
      const src = flat.toNonIndexed().getAttribute("position");
      for (let i = 0; i < src.count; i++) {
        const out = [0, 0, 0];
        out[u] = src.getX(i);
        out[v] = src.getY(i);
        out[w] = at;
        positions.push(out[0], out[1], out[2]);
      }
      flat.dispose();
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    return g;
  }, [axis, positionMm, flip, section]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  return (
    <group ref={anchor}>
      <mesh geometry={geometry} renderOrder={4}>
        <meshBasicMaterial color="#f97316" side={THREE.DoubleSide} />
      </mesh>
    </group>
  );
}

/** A dimension line with a ball at each end, always visible. */
function DimensionLine({ from, to, radius }: { from: Vec3; to: Vec3; radius: number }) {
  const geometry = useMemo(() => {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute([from.x, from.y, from.z, to.x, to.y, to.z], 3));
    return g;
  }, [from, to]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  return (
    <>
      <lineSegments geometry={geometry} renderOrder={20}>
        <lineBasicMaterial color="#1d4ed8" depthTest={false} transparent />
      </lineSegments>
      {[from, to].map((p, i) => (
        <mesh key={i} position={[p.x, p.y, p.z]} renderOrder={21}>
          <sphereGeometry args={[radius, 12, 8]} />
          <meshBasicMaterial color="#1d4ed8" depthTest={false} transparent />
        </mesh>
      ))}
    </>
  );
}

export interface ViewerTools {
  overlay: ReactNode;
  partChildren: ReactNode;
  /** Set while a measuring tool waits for a click on the part. */
  onPick: ((point: Vec3, normal: Vec3) => void) | undefined;
}

let resultId = 1;

export function useViewerTools({ mesh, desktop, enabled, scope }: {
  mesh: MeshData | null;
  desktop: boolean;
  enabled: boolean;
  /** Where the tools were opened (the step). Leaving it closes them. */
  scope: string;
}): ViewerTools {
  const [mode, setMode] = useState<"measure" | "section" | null>(null);
  // The section clips the whole renderer, and a measurement waits for a
  // click: neither may follow the user into another step, where a drain hole
  // or a label face would be picked on geometry that is not drawn.
  const [openedIn, setOpenedIn] = useState(scope);
  if (openedIn !== scope) {
    setOpenedIn(scope);
    if (mode !== null) setMode(null);
  }
  const [tool, setTool] = useState<ToolId>("wall");
  const [pending, setPending] = useState<Pending | null>(null);
  const [results, setResults] = useState<Result[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [axis, setAxis] = useState<Axis>("z");
  const [fraction, setFraction] = useState(0.5);
  const [flip, setFlip] = useState(false);

  const context = useMemo(() => (mesh && mode === "measure" ? new MeasureContext(mesh) : null), [mesh, mode]);
  const bounds = useMemo(() => {
    const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
    if (mesh) {
      for (let i = 0; i < mesh.positions.length; i += 3) {
        for (let a = 0; a < 3; a++) {
          if (mesh.positions[i + a] < lo[a]) lo[a] = mesh.positions[i + a];
          if (mesh.positions[i + a] > hi[a]) hi[a] = mesh.positions[i + a];
        }
      }
    }
    return Number.isFinite(lo[0]) ? { lo, hi } : { lo: [0, 0, 0], hi: [1, 1, 1] };
  }, [mesh]);
  const a = axis === "x" ? 0 : axis === "y" ? 1 : 2;
  const span = Math.max(1e-6, bounds.hi[a] - bounds.lo[a]);
  const positionMm = bounds.lo[a] + span * fraction;
  const section = useMemo(() => (mesh && mode === "section" ? sliceMesh(mesh, axis, positionMm) : null), [mesh, mode, axis, positionMm]);
  const ballRadius = Math.max(0.15, Math.max(bounds.hi[0] - bounds.lo[0], bounds.hi[1] - bounds.lo[1], bounds.hi[2] - bounds.lo[2]) * 0.006);

  // Esc drops a half-made measurement.
  useEffect(() => {
    if (mode !== "measure") return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === "Escape") setPending(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mode]);

  const activeTool: ToolId = desktop ? tool : "free";
  const add = (text: string, from?: Vec3, to?: Vec3): void => {
    setResults((list) => [...list, { id: resultId++, text, from, to }]);
    setPending(null);
    setProblem(null);
  };

  const pick = (point: Vec3, normal: Vec3): void => {
    if (!context) return;
    setProblem(null);
    const needHole = activeTool === "hole" || activeTool === "center-center";
    const hole = needHole ? context.holeAt(point) : null;
    if (needHole && !hole) return setProblem("לא נמצאה שפה עגולה כאן. הקישו על שפת החור עצמה.");
    if (activeTool === "wall") {
      const w = context.wallAt(point, normal);
      return w === null ? setProblem("אין חומר מאחורי הנקודה הזאת (רשת פתוחה?).") : add(`עובי: ${mm2(w)} מ״מ`, point, { x: point.x - normal.x * w, y: point.y - normal.y * w, z: point.z - normal.z * w });
    }
    if (activeTool === "hole" && hole) {
      if (hole.residualMm > Math.max(0.05, hole.radiusMm * 0.02)) return setProblem(`השפה אינה עגולה מספיק למדידה (סטייה ${mm2(hole.residualMm)} מ״מ).`);
      const c = { x: hole.center[0], y: hole.center[1], z: hole.center[2] };
      return add(`קוטר מותאם: ${mm2(hole.radiusMm * 2)} מ״מ · פין מרבי שעובר: ${mm2(hole.inscribedRadiusMm * 2)} מ״מ`, c, point);
    }
    const needFace = activeTool === "face-face" || activeTool === "angle" || (activeTool === "point-plane" && pending !== null);
    const face = needFace ? context.faceAt(point) : null;
    if (needFace && !face) return setProblem("לא נמצאה פאה כאן.");
    if (!pending) return setPending({ point, face, hole });
    if (activeTool === "free") {
      const f = freeDistance(pending.point, point);
      return add(`מרחק: ${mm2(f.distanceMm)} מ״מ · ΔX ${mm2(f.dx)} · ΔY ${mm2(f.dy)} · ΔZ ${mm2(f.dz)}`, pending.point, point);
    }
    if (activeTool === "point-plane" && face) {
      const r = pointToPlane(pending.point, face);
      return add(`מרחק: ${mm2(r.distanceMm)} מ״מ`, pending.point, r.foot);
    }
    if (activeTool === "center-center" && hole && pending.hole) {
      const r = centerToCenter(pending.hole, hole);
      const p0 = pending.hole.center, p1 = hole.center;
      return add(`${r.parallelAxes ? "מרחק בין צירים" : "מרחק בין מרכזים (הצירים אינם מקבילים)"}: ${mm2(r.distanceMm)} מ״מ`, { x: p0[0], y: p0[1], z: p0[2] }, { x: p1[0], y: p1[1], z: p1[2] });
    }
    if (activeTool === "angle" && face && pending.face) return add(`זווית: ${angleBetweenFacesDeg(pending.face, face).toFixed(1)}°`, pending.point, point);
    if (activeTool === "face-face" && face && pending.face) {
      const r = faceToFace(pending.face, face);
      return add(r.parallel ? `מרחק: ${mm2(r.distanceMm)} מ״מ · הפאות מקבילות` : `מרחק: ${mm2(r.distanceMm)} מ״מ · הפאות אינן מקבילות (${r.angleDeg.toFixed(1)}°); נמדד המרחק הקצר`, r.from, r.to);
    }
  };

  if (!mesh || !enabled) return { overlay: null, partChildren: null, onPick: undefined };

  const def = TOOLS.find((t) => t.id === activeTool) as (typeof TOOLS)[number];
  const button = (on: boolean): string =>
    `rounded-md px-2.5 py-1.5 text-sm shadow max-lg:min-h-11 ${on ? "bg-slate-800 text-white" : "bg-white/95 text-slate-700 hover:bg-white"}`;
  const overlay = (
    <div className="absolute inset-0 flex flex-col justify-between p-2 text-sm" dir="rtl">
      <div className="flex flex-col items-start gap-1.5">
        <div className="pointer-events-auto flex gap-1" data-testid="prep-viewer-toolbar">
          <button type="button" className={button(mode === "measure")} aria-pressed={mode === "measure"} data-testid="prep-measure-toggle" onClick={() => { setMode(mode === "measure" ? null : "measure"); setPending(null); setProblem(null); }}>
            מדידה
          </button>
          <button type="button" className={button(mode === "section")} aria-pressed={mode === "section"} data-testid="prep-section-toggle" onClick={() => setMode(mode === "section" ? null : "section")}>
            חתך
          </button>
        </div>
        {mode === "measure" && (
          <div className="pointer-events-auto flex max-w-full flex-col gap-1 rounded-md bg-white/95 p-2 shadow">
            {desktop ? (
              <div className="flex flex-wrap gap-1" role="radiogroup" aria-label="כלי מדידה">
                {TOOLS.map((t) => (
                  <button key={t.id} type="button" role="radio" aria-checked={tool === t.id} data-testid={`prep-measure-${t.id}`} className={`rounded px-2 py-1 text-xs ${tool === t.id ? "bg-blue-600 text-white" : "bg-slate-100 text-slate-700"}`} onClick={() => { setTool(t.id); setPending(null); setProblem(null); }}>
                    {t.labelHe}
                  </button>
                ))}
              </div>
            ) : (
              <>
                <span className="text-xs font-bold text-slate-700" data-testid="prep-measure-free">מרחק חופשי בין שתי נקודות</span>
                <DesktopOnlyLine testId="prep-measure-desktop-only" whatHe="מדידות בין פאות, קוטר חור, מרכז למרכז, זווית ועובי דופן." />
              </>
            )}
            <p className="text-xs text-slate-600" data-testid="prep-measure-hint" aria-live="polite">
              {problem ?? def.hints[pending ? Math.min(1, def.hints.length - 1) : 0]}
              {pending && " · Esc מבטל"}
            </p>
          </div>
        )}
        {mode === "section" && (
          <div className="pointer-events-auto flex flex-col gap-1.5 rounded-md bg-white/95 p-2 shadow" data-testid="prep-section">
            <div className="flex items-center gap-2">
              <label className="flex items-center gap-1 text-xs">
                ציר
                <select className="rounded border border-slate-300 px-1 py-0.5 max-lg:min-h-11" value={axis} data-testid="prep-section-axis" onChange={(e) => setAxis(e.target.value as Axis)}>
                  <option value="x">X</option>
                  <option value="y">Y</option>
                  <option value="z">Z</option>
                </select>
              </label>
              <label className="flex items-center gap-1 text-xs">
                מיקום
                <input
                  type="number"
                  dir="ltr"
                  className="w-20 rounded border border-slate-300 px-1 py-0.5 max-lg:min-h-11"
                  step={0.5}
                  value={Number((positionMm - bounds.lo[a]).toFixed(2))}
                  data-testid="prep-section-pos-input"
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    if (Number.isFinite(v)) setFraction(Math.min(1, Math.max(0, v / span)));
                  }}
                />
                מ״מ
              </label>
              <button type="button" className="rounded bg-slate-100 px-2 py-1 text-xs max-lg:min-h-11" data-testid="prep-section-flip" aria-pressed={flip} onClick={() => setFlip((f) => !f)}>
                הפוך צד
              </button>
            </div>
            <input
              type="range"
              dir="ltr"
              min={0}
              max={span}
              step={0.5}
              value={positionMm - bounds.lo[a]}
              aria-label="מיקום החתך לאורך הציר, במילימטרים"
              data-testid="prep-section-pos"
              className="w-56 max-w-full max-lg:min-h-11"
              onChange={(e) => setFraction(Math.min(1, Math.max(0, Number(e.target.value) / span)))}
              onKeyDown={(e) => {
                // Shift + arrow moves 5 mm instead of 0.5.
                if (!e.shiftKey || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
                e.preventDefault();
                setFraction((f) => Math.min(1, Math.max(0, f + ((e.key === "ArrowRight" ? 5 : -5) / span))));
              }}
            />
            <p className="text-xs text-slate-600" data-testid="prep-section-area" aria-live="polite">
              שטח החתך: <span dir="ltr">{section ? section.areaMm2.toFixed(1) : "—"} mm²</span>
              {section && section.openSegments > 0 && " · הרשת פתוחה כאן, והחתך אינו שלם"}
              {" · "}כתום: חומר, חללים פנימיים נראים כחורים
            </p>
          </div>
        )}
      </div>
      {mode === "measure" && results.length > 0 && (
        <div className="pointer-events-auto max-h-40 self-end overflow-y-auto rounded-md bg-white/95 p-2 shadow max-lg:w-full" data-testid={desktop ? "prep-measure-list" : "prep-measure-sheet"} aria-live="polite">
          <div className="mb-1 flex items-center justify-between gap-3">
            <span className="text-xs font-bold text-slate-700">מדידות (אינן נשמרות עם החלק)</span>
            <button type="button" className="text-xs text-blue-700 underline max-lg:min-h-11" data-testid="prep-measure-clear" onClick={() => setResults([])}>
              נקה הכול
            </button>
          </div>
          <ul className="flex flex-col gap-1">
            {results.map((r, i) => (
              <li key={r.id} className="flex items-center gap-2 text-xs" data-testid={`prep-measure-result-${i}`}>
                <span className="flex-1">{r.text}</span>
                <button type="button" className="text-blue-700 underline" data-testid={`prep-measure-copy-${i}`} onClick={() => void navigator.clipboard?.writeText(r.text).catch(() => undefined)}>
                  העתק
                </button>
                <button type="button" aria-label="מחק מדידה" className="text-slate-500" onClick={() => setResults((list) => list.filter((x) => x.id !== r.id))}>
                  ✕
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );

  const partChildren = (
    <>
      {mode === "section" && section && <SectionView axis={axis} positionMm={positionMm} flip={flip} section={section} />}
      {mode === "measure" && results.map((r) => (r.from && r.to ? <DimensionLine key={r.id} from={r.from} to={r.to} radius={ballRadius} /> : null))}
      {mode === "measure" && pending && (
        <mesh position={[pending.point.x, pending.point.y, pending.point.z]} renderOrder={21}>
          <sphereGeometry args={[ballRadius, 12, 8]} />
          <meshBasicMaterial color="#eab308" depthTest={false} transparent />
        </mesh>
      )}
    </>
  );
  return { overlay, partChildren, onPick: mode === "measure" ? pick : undefined };
}
