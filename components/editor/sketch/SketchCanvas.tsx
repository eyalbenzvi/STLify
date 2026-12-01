"use client";

/**
 * The 2D drawing surface of sketch mode: a plain SVG looking straight at the
 * sketch plane (u to the right, v up).
 *
 * The viewBox is in millimetres, centred on the view, so pointer positions
 * convert through the SVG's own screen matrix and no element size has to be
 * measured. Sizes that should look constant on screen (handles, labels) are
 * expressed as fractions of the visible span.
 */

import { useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { tessellateArc, type ProfileResult, type ProfileSettings } from "@/lib/sketch/profile";
import type { SketchAnalysis } from "@/lib/sketch/solver";
import {
  ORIGIN_POINT_ID,
  formatNumber,
  isDimensionKind,
  type SkConstraint,
  type SkEntity,
  type SketchData,
} from "@/lib/sketch/types";

export type SketchTool = "select" | "line" | "arc" | "circle" | "rect" | "point" | "dim";

export interface SketchView {
  cx: number;
  cy: number;
  /** Millimetres across the smaller side of the canvas. */
  span: number;
}

export interface SketchCanvasProps {
  sketch: SketchData;
  analysis: SketchAnalysis;
  profile: ProfileResult;
  selection: string[];
  /** Entities / points shown as conflicting (red, dashed). */
  highlight: string[];
  tool: SketchTool;
  /** Positions already clicked for the entity being drawn. */
  pending: [number, number][];
  /** False on small screens: view only. */
  interactive: boolean;
  view: SketchView;
  /** Dimension ids whose value comes from an expression. */
  boundDimensionIds: ReadonlySet<string>;
  onViewChange: (view: SketchView) => void;
  onCanvasPoint: (position: [number, number], snappedPointId: string | null) => void;
  onPick: (id: string, additive: boolean) => void;
  onClearSelection: () => void;
  onDragStart: () => void;
  onDrag: (pointId: string, x: number, y: number) => void;
  onEditDimension: (constraintId: string) => void;
  onEntityDoubleClick: (entityId: string) => void;
  onHoverConstraint: (constraintId: string | null) => void;
}

const COLOR_DEFINED = "#0f172a";
const COLOR_FREE = "#2563eb";
const COLOR_CONFLICT = "#dc2626";
const COLOR_SELECTED = "#f59e0b";
const COLOR_CONSTRUCTION = "#94a3b8";

const GLYPHS: Partial<Record<SkConstraint["kind"], string>> = {
  coincident: "◉",
  horizontal: "━",
  vertical: "┃",
  parallel: "∥",
  perpendicular: "⊥",
  tangent: "○",
  equal: "=",
  pointOn: "⊙",
  concentric: "◎",
  midpoint: "M",
  symmetric: "⇋",
  collinear: "⋯",
  fix: "⚓",
};

/** Coarse tessellation for drawing only. */
function drawSettings(span: number): ProfileSettings {
  return { sagittaMm: span / 3000, minCircleSegments: 48, maxCircleSegments: 360, weldToleranceMm: 1e-6 };
}

function gridStep(span: number): number {
  const raw = span / 10;
  const power = Math.pow(10, Math.floor(Math.log10(raw)));
  const scaled = raw / power;
  return (scaled < 2 ? 1 : scaled < 5 ? 2 : 5) * power;
}

export function SketchCanvas(props: SketchCanvasProps) {
  const { sketch, view, analysis } = props;
  const svgRef = useRef<SVGSVGElement>(null);
  const dragRef = useRef<
    | { kind: "pan"; startX: number; startY: number; view: SketchView; moved: boolean }
    | { kind: "point"; pointId: string; startX: number; startY: number; moved: boolean; additive: boolean }
    | null
  >(null);
  const [hover, setHover] = useState<[number, number] | null>(null);

  const unit = view.span / 100;
  const position = new Map<string, [number, number]>(sketch.points.map((p) => [p.id, [p.x, p.y]]));
  position.set(ORIGIN_POINT_ID, [0, 0]);
  const pos = (id: string): [number, number] => position.get(id) ?? [0, 0];
  const selected = new Set(props.selection);
  const conflicting = new Set(props.highlight);

  const toSketch = (clientX: number, clientY: number): [number, number] | null => {
    const svg = svgRef.current;
    const ctm = svg?.getScreenCTM();
    if (!svg || !ctm) return null;
    const p = new DOMPoint(clientX, clientY).matrixTransform(ctm.inverse());
    return [p.x, -p.y];
  };

  const snap = (at: [number, number]): string | null => {
    let best: string | null = null;
    let bestDistance = 1.6 * unit;
    for (const [id, p] of position) {
      const d = Math.hypot(p[0] - at[0], p[1] - at[1]);
      if (d < bestDistance) {
        bestDistance = d;
        best = id;
      }
    }
    return best;
  };

  const colorOf = (id: string, free: boolean, construction?: boolean): string => {
    if (conflicting.has(id)) return COLOR_CONFLICT;
    if (construction) return COLOR_CONSTRUCTION;
    return free ? COLOR_FREE : COLOR_DEFINED;
  };

  const picking = props.interactive && (props.tool === "select" || props.tool === "dim");

  // ---- pointer handling ------------------------------------------------------

  const handleBackgroundDown = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (event.button === 1 || (event.button === 0 && (!props.interactive || props.tool === "select" || props.tool === "dim"))) {
      dragRef.current = { kind: "pan", startX: event.clientX, startY: event.clientY, view, moved: false };
      event.currentTarget.setPointerCapture(event.pointerId);
      return;
    }
    if (event.button !== 0 || !props.interactive) return;
    const at = toSketch(event.clientX, event.clientY);
    if (!at) return;
    const snapped = snap(at);
    props.onCanvasPoint(snapped ? pos(snapped) : at, snapped);
  };

  const handleMove = (event: ReactPointerEvent<SVGSVGElement>) => {
    const at = toSketch(event.clientX, event.clientY);
    const drag = dragRef.current;
    if (!drag) {
      if (at && props.interactive) setHover(at);
      return;
    }
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (!drag.moved && Math.hypot(dx, dy) < 4) return;
    if (drag.kind === "pan") {
      drag.moved = true;
      const svg = svgRef.current;
      const size = svg ? Math.min(svg.clientWidth, svg.clientHeight) : 1;
      const mmPerPx = drag.view.span / Math.max(1, size);
      props.onViewChange({ ...drag.view, cx: drag.view.cx - dx * mmPerPx, cy: drag.view.cy + dy * mmPerPx });
      return;
    }
    if (!at) return;
    if (!drag.moved) {
      drag.moved = true;
      props.onDragStart();
    }
    props.onDrag(drag.pointId, at[0], at[1]);
  };

  const handleUp = (event: ReactPointerEvent<SVGSVGElement>) => {
    const drag = dragRef.current;
    dragRef.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    if (!drag || drag.moved) return;
    if (drag.kind === "pan") props.onClearSelection();
    else props.onPick(drag.pointId, drag.additive);
  };

  const pickHandlers = (id: string) =>
    picking
      ? {
          onPointerDown: (event: ReactPointerEvent<SVGElement>) => {
            if (event.button !== 0) return;
            event.stopPropagation();
            props.onPick(id, event.shiftKey || event.ctrlKey || event.metaKey);
          },
          onDoubleClick: () => props.onEntityDoubleClick(id),
          style: { cursor: "pointer" as const },
        }
      : {};

  // ---- geometry → SVG ---------------------------------------------------------

  const settings = drawSettings(view.span);
  const pathOf = (points: [number, number][], closed: boolean): string =>
    points.map((p, i) => `${i === 0 ? "M" : "L"}${p[0]} ${-p[1]}`).join(" ") + (closed ? " Z" : "");

  const entityPath = (entity: SkEntity): string | null => {
    if (entity.kind === "line") return pathOf([pos(entity.a), pos(entity.b)], false);
    if (entity.kind === "arc") return pathOf(tessellateArc(pos(entity.c), pos(entity.a), pos(entity.b), settings), false);
    return null;
  };

  const anchorOf = (ref: string): [number, number] => {
    const entity = sketch.entities.find((e) => e.id === ref);
    if (!entity) return pos(ref);
    if (entity.kind === "point") return pos(entity.p);
    if (entity.kind === "line") {
      const a = pos(entity.a);
      const b = pos(entity.b);
      return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    }
    if (entity.kind === "circle") {
      const c = pos(entity.c);
      return [c[0] + entity.r * Math.SQRT1_2, c[1] + entity.r * Math.SQRT1_2];
    }
    const mid = tessellateArc(pos(entity.c), pos(entity.a), pos(entity.b), settings);
    return mid[Math.floor(mid.length / 2)];
  };

  const dimensionLabel = (constraint: SkConstraint): { at: [number, number]; text: string } => {
    const anchors = constraint.refs.map(anchorOf);
    let at: [number, number] = [
      anchors.reduce((s, p) => s + p[0], 0) / anchors.length,
      anchors.reduce((s, p) => s + p[1], 0) / anchors.length,
    ];
    const entity = sketch.entities.find((e) => e.id === constraint.refs[0]);
    if (constraint.refs.length === 1 && entity?.kind === "line") {
      // Offset a length label off its line, along the normal.
      const a = pos(entity.a);
      const b = pos(entity.b);
      const length = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      at = [at[0] + ((b[1] - a[1]) / length) * 3 * unit, at[1] - ((b[0] - a[0]) / length) * 3 * unit];
    } else if (constraint.refs.length === 1) {
      at = [at[0] + 2.5 * unit, at[1] + 2.5 * unit];
    }
    const prefix = constraint.kind === "radius" ? "R" : constraint.kind === "diameter" ? "⌀" : "";
    const suffix = constraint.kind === "angle" ? "°" : "";
    const fx = props.boundDimensionIds.has(constraint.id) ? "ƒ " : "";
    return { at, text: `${fx}${prefix}${formatNumber(constraint.value ?? 0)}${suffix}` };
  };

  const step = gridStep(view.span);
  const extent = view.span * 1.6;
  const gridLines: number[] = [];
  for (let g = Math.ceil((view.cx - extent) / step) * step; g <= view.cx + extent; g += step) gridLines.push(g);
  const gridRows: number[] = [];
  for (let g = Math.ceil((view.cy - extent) / step) * step; g <= view.cy + extent; g += step) gridRows.push(g);

  const glyphCount = new Map<string, number>();
  const half = view.span / 2;
  const fontSize = 2.3 * unit;

  // Rubber band for the entity being drawn.
  let preview: string | null = null;
  if (props.interactive && hover && props.pending.length > 0) {
    const first = props.pending[0];
    if (props.tool === "line") preview = pathOf([first, hover], false);
    else if (props.tool === "rect") {
      preview = pathOf([first, [hover[0], first[1]], hover, [first[0], hover[1]]], true);
    } else if (props.tool === "circle") {
      const r = Math.hypot(hover[0] - first[0], hover[1] - first[1]);
      const points: [number, number][] = [];
      for (let i = 0; i < 64; i++) points.push([first[0] + r * Math.cos((i * Math.PI) / 32), first[1] + r * Math.sin((i * Math.PI) / 32)]);
      preview = pathOf(points, true);
    } else if (props.tool === "arc") {
      preview =
        props.pending.length === 1
          ? pathOf([first, hover], false)
          : pathOf(tessellateArc(first, props.pending[1], hover, settings), false);
    }
  }

  return (
    <svg
      ref={svgRef}
      data-testid="editor-sketch-canvas"
      role="img"
      aria-label="משטח הסקיצה"
      className="h-full w-full touch-none select-none bg-white"
      viewBox={`${view.cx - half} ${-view.cy - half} ${view.span} ${view.span}`}
      preserveAspectRatio="xMidYMid meet"
      onPointerDown={handleBackgroundDown}
      onPointerMove={handleMove}
      onPointerUp={handleUp}
      onPointerLeave={() => setHover(null)}
      onWheel={(event) => {
        const factor = event.deltaY > 0 ? 1.15 : 1 / 1.15;
        const at = toSketch(event.clientX, event.clientY) ?? [view.cx, view.cy];
        const span = Math.max(0.5, Math.min(view.span * factor, 20000));
        const ratio = span / view.span;
        // Zoom about the pointer.
        props.onViewChange({ cx: at[0] + (view.cx - at[0]) * ratio, cy: at[1] + (view.cy - at[1]) * ratio, span });
      }}
      style={{ cursor: props.interactive && !picking ? "crosshair" : "default" }}
    >
      {/* grid */}
      <g stroke="#e2e8f0" strokeWidth={1} vectorEffect="non-scaling-stroke">
        {gridLines.map((x) => (
          <line key={`gx${x}`} x1={x} x2={x} y1={-view.cy - extent} y2={-view.cy + extent} vectorEffect="non-scaling-stroke" />
        ))}
        {gridRows.map((y) => (
          <line key={`gy${y}`} y1={-y} y2={-y} x1={view.cx - extent} x2={view.cx + extent} vectorEffect="non-scaling-stroke" />
        ))}
      </g>
      {/* axes through the origin */}
      <line x1={view.cx - extent} x2={view.cx + extent} y1={0} y2={0} stroke="#f87171" strokeWidth={1} vectorEffect="non-scaling-stroke" />
      <line y1={-view.cy - extent} y2={-view.cy + extent} x1={0} x2={0} stroke="#4ade80" strokeWidth={1} vectorEffect="non-scaling-stroke" />

      {/* closed profile */}
      {props.profile.ok && (
        <path
          data-testid="editor-sketch-profile-fill"
          d={props.profile.contours.map((c) => pathOf(c, true)).join(" ")}
          fill="#3b82f6"
          fillOpacity={0.1}
          fillRule="evenodd"
          stroke="none"
          pointerEvents="none"
        />
      )}

      {/* entities */}
      {sketch.entities.map((entity) => {
        const free = analysis.freeEntityIds.has(entity.id);
        const color = colorOf(entity.id, free, entity.construction);
        const isSelected = selected.has(entity.id);
        const dash = conflicting.has(entity.id) || entity.construction ? `${1.2 * unit} ${0.9 * unit}` : undefined;
        const common = {
          "data-entity-id": entity.id,
          "data-state": conflicting.has(entity.id) ? "conflict" : free ? "free" : "defined",
        };
        if (entity.kind === "point") {
          return null; // drawn with the point handles below
        }
        if (entity.kind === "circle") {
          const c = pos(entity.c);
          return (
            <g key={entity.id} {...common} {...pickHandlers(entity.id)}>
              {isSelected && <circle cx={c[0]} cy={-c[1]} r={entity.r} fill="none" stroke={COLOR_SELECTED} strokeWidth={6} strokeOpacity={0.5} vectorEffect="non-scaling-stroke" />}
              <circle cx={c[0]} cy={-c[1]} r={entity.r} fill="none" stroke={color} strokeWidth={2} strokeDasharray={dash} vectorEffect="non-scaling-stroke" />
              <circle cx={c[0]} cy={-c[1]} r={entity.r} fill="none" stroke="transparent" strokeWidth={2.4 * unit} pointerEvents={picking ? "stroke" : "none"} />
            </g>
          );
        }
        const d = entityPath(entity);
        if (!d) return null;
        return (
          <g key={entity.id} {...common} {...pickHandlers(entity.id)}>
            {isSelected && <path d={d} fill="none" stroke={COLOR_SELECTED} strokeWidth={6} strokeOpacity={0.5} vectorEffect="non-scaling-stroke" />}
            <path d={d} fill="none" stroke={color} strokeWidth={2} strokeDasharray={dash} vectorEffect="non-scaling-stroke" />
            <path d={d} fill="none" stroke="transparent" strokeWidth={2.4 * unit} pointerEvents={picking ? "stroke" : "none"} />
          </g>
        );
      })}

      {/* constraint glyphs */}
      {sketch.constraints.map((constraint) => {
        const glyph = GLYPHS[constraint.kind];
        if (!glyph) return null;
        const anchor = anchorOf(constraint.refs[0]);
        const key = constraint.refs[0];
        const slot = glyphCount.get(key) ?? 0;
        glyphCount.set(key, slot + 1);
        return (
          <text
            key={constraint.id}
            x={anchor[0] + (1.6 + slot * 2.4) * unit}
            y={-anchor[1] - 1.4 * unit}
            fontSize={fontSize * 0.9}
            fill="#059669"
            textAnchor="middle"
            onMouseEnter={() => props.onHoverConstraint(constraint.id)}
            onMouseLeave={() => props.onHoverConstraint(null)}
          >
            {glyph}
          </text>
        );
      })}

      {/* dimensions */}
      {sketch.constraints.filter((c) => isDimensionKind(c.kind)).map((constraint) => {
        const label = dimensionLabel(constraint);
        const width = Math.max(3, label.text.length * 0.62) * fontSize;
        return (
          <g
            key={constraint.id}
            data-dimension-id={constraint.id}
            onPointerDown={
              props.interactive
                ? (event) => {
                    event.stopPropagation();
                    props.onEditDimension(constraint.id);
                  }
                : undefined
            }
            style={{ cursor: props.interactive ? "text" : "default" }}
          >
            <rect x={label.at[0] - width / 2} y={-label.at[1] - fontSize * 0.75} width={width} height={fontSize * 1.3} rx={fontSize * 0.25} fill="#fff" stroke="#7c3aed" strokeWidth={1} vectorEffect="non-scaling-stroke" />
            <text x={label.at[0]} y={-label.at[1] + fontSize * 0.25} fontSize={fontSize} fill="#6d28d9" textAnchor="middle" direction="ltr">
              {label.text}
            </text>
          </g>
        );
      })}

      {/* origin + points */}
      <circle
        data-point-id={ORIGIN_POINT_ID}
        cx={0}
        cy={0}
        r={0.9 * unit}
        fill={selected.has(ORIGIN_POINT_ID) ? COLOR_SELECTED : "#fff"}
        stroke="#0f172a"
        strokeWidth={1.5}
        vectorEffect="non-scaling-stroke"
        {...pickHandlers(ORIGIN_POINT_ID)}
      />
      {sketch.points.map((point) => {
        const free = analysis.freePointIds.has(point.id);
        const isSelected = selected.has(point.id);
        return (
          <circle
            key={point.id}
            data-point-id={point.id}
            data-state={free ? "free" : "defined"}
            cx={point.x}
            cy={-point.y}
            r={(isSelected ? 1.0 : 0.7) * unit}
            fill={isSelected ? COLOR_SELECTED : colorOf(point.id, free)}
            stroke="#fff"
            strokeWidth={1}
            vectorEffect="non-scaling-stroke"
            style={{ cursor: picking ? (free ? "move" : "pointer") : undefined }}
            pointerEvents={picking ? "all" : "none"}
            onPointerDown={
              picking
                ? (event) => {
                    if (event.button !== 0) return;
                    event.stopPropagation();
                    dragRef.current = {
                      kind: "point",
                      pointId: point.id,
                      startX: event.clientX,
                      startY: event.clientY,
                      moved: false,
                      additive: event.shiftKey || event.ctrlKey || event.metaKey,
                    };
                    svgRef.current?.setPointerCapture(event.pointerId);
                  }
                : undefined
            }
          />
        );
      })}

      {/* entity being drawn */}
      {props.pending.map((p, i) => (
        <circle key={`pending${i}`} cx={p[0]} cy={-p[1]} r={0.8 * unit} fill="#f97316" pointerEvents="none" />
      ))}
      {preview && <path d={preview} fill="none" stroke="#f97316" strokeWidth={1.5} strokeDasharray={`${unit} ${unit}`} vectorEffect="non-scaling-stroke" pointerEvents="none" />}

      {hover && props.interactive && (
        <text x={view.cx - half + 2 * unit} y={-view.cy + half - 2 * unit} fontSize={fontSize} fill="#64748b" direction="ltr" pointerEvents="none">
          {formatNumber(Math.round(hover[0] * 10) / 10)}, {formatNumber(Math.round(hover[1] * 10) / 10)}
        </text>
      )}
    </svg>
  );
}

/** A view that shows the whole sketch with a margin. */
export function fitSketchView(sketch: SketchData): SketchView {
  let minX = -10;
  let maxX = 10;
  let minY = -10;
  let maxY = 10;
  const include = (x: number, y: number, r = 0) => {
    minX = Math.min(minX, x - r);
    maxX = Math.max(maxX, x + r);
    minY = Math.min(minY, y - r);
    maxY = Math.max(maxY, y + r);
  };
  const byId = new Map(sketch.points.map((p) => [p.id, p]));
  for (const point of sketch.points) include(point.x, point.y);
  for (const entity of sketch.entities) {
    if (entity.kind === "circle") {
      const c = byId.get(entity.c);
      if (c) include(c.x, c.y, entity.r);
    } else if (entity.kind === "arc") {
      const c = byId.get(entity.c);
      const a = byId.get(entity.a);
      if (c && a) include(c.x, c.y, Math.hypot(a.x - c.x, a.y - c.y));
    }
  }
  const span = Math.max(maxX - minX, maxY - minY) * 1.35;
  return { cx: (minX + maxX) / 2, cy: (minY + maxY) / 2, span: Math.max(span, 40) };
}
