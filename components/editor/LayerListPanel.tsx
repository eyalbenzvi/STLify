"use client";

/**
 * Layer list: selection (multi with Ctrl), visibility, lock, reorder,
 * rename, duplicate and delete. RTL-aware.
 */

import { useState } from "react";
import type { BuiltinLayerType, DesignDocument, DesignLayer } from "@/types/design";
import { findLayerKind } from "@/lib/geometry/registry/layerKinds";

const TYPE_ICONS: Record<BuiltinLayerType, string> = {
  base: "▭",
  text: "א",
  svg: "✒",
  imageRelief: "🖼",
  importedMesh: "◆",
  primitive: "⬢",
  sketch: "✐",
  hole: "◎",
};

const TYPE_NAMES_HE: Record<BuiltinLayerType, string> = {
  base: "בסיס",
  text: "טקסט",
  svg: "SVG",
  imageRelief: "תמונה",
  importedMesh: "רשת",
  primitive: "גוף בסיסי",
  sketch: "סקיצה",
  hole: "חור",
};

/** Built-in types from the tables above; extension kinds from the registry. */
function typeIcon(type: DesignLayer["type"]): string {
  return (TYPE_ICONS as Record<string, string | undefined>)[type] ?? findLayerKind(type)?.icon ?? "◇";
}

function typeNameHe(type: DesignLayer["type"]): string {
  return (TYPE_NAMES_HE as Record<string, string | undefined>)[type] ?? findLayerKind(type)?.nameHe ?? type;
}

export interface LayerListPanelProps {
  document: DesignDocument;
  selection: string[];
  onSelect: (ids: string[], additive: boolean) => void;
  onUpdateLayer: (id: string, patch: Partial<DesignLayer>, labelHe: string) => void;
  onDeleteLayer: (id: string) => void;
  onDuplicateLayer: (id: string) => void;
  onMoveLayer: (id: string, direction: -1 | 1) => void;
  /** Re-parent a layer, or detach it with null. */
  onReparent: (childId: string, parentId: string | null) => void;
}

export function LayerListPanel({
  document,
  selection,
  onSelect,
  onReparent,
  onUpdateLayer,
  onDeleteLayer,
  onDuplicateLayer,
  onMoveLayer,
}: LayerListPanelProps) {
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");

  if (document.layers.length === 0) {
    return (
      <p className="px-1 py-2 text-xs text-slate-400">
        אין שכבות. הוסיפו טקסט, SVG, תמונה או STL.
      </p>
    );
  }

  return (
    <ul className="flex flex-col gap-1" role="listbox" aria-label="שכבות העיצוב">
      {document.layers.map((layer, index) => {
        const selected = selection.includes(layer.id);
        return (
          <li
            key={layer.id}
            role="option"
            aria-selected={selected}
            className={`group flex items-center gap-1.5 rounded-md border px-2 py-1.5 text-sm transition-colors ${
              selected
                ? "border-blue-400 bg-blue-50"
                : "border-transparent hover:bg-slate-50"
            }`}
          >
            <button
              type="button"
              className="flex min-w-0 flex-1 items-center gap-2 text-start"
              onClick={(e) => onSelect([layer.id], e.ctrlKey || e.metaKey || e.shiftKey)}
              title={`בחירת השכבה ${layer.name}`}
            >
              <span
                aria-hidden
                className="w-5 text-center text-xs text-slate-400"
                title={typeNameHe(layer.type)}
                // Indent children so the hierarchy is visible at a glance.
                style={layer.parentId ? { marginInlineStart: 12 } : undefined}
              >
                {layer.parentId ? "└" : typeIcon(layer.type)}
              </span>
              {renaming === layer.id ? (
                <input
                  autoFocus
                  className="w-full rounded border border-blue-300 px-1 text-sm"
                  value={renameValue}
                  onChange={(e) => setRenameValue(e.target.value)}
                  onBlur={() => {
                    if (renameValue.trim()) {
                      onUpdateLayer(layer.id, { name: renameValue.trim() }, "שינוי שם שכבה");
                    }
                    setRenaming(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                    if (e.key === "Escape") setRenaming(null);
                  }}
                  onClick={(e) => e.stopPropagation()}
                />
              ) : (
                <span
                  className={`truncate ${layer.visible ? "text-slate-700" : "text-slate-400 line-through"}`}
                  onDoubleClick={() => {
                    setRenaming(layer.id);
                    setRenameValue(layer.name);
                  }}
                >
                  {layer.name}
                </span>
              )}
            </button>

            <span className="flex shrink-0 items-center gap-0.5 opacity-60 group-hover:opacity-100">
              <IconButton
                label={layer.visible ? "הסתרת השכבה" : "הצגת השכבה"}
                onClick={() =>
                  onUpdateLayer(
                    layer.id,
                    { visible: !layer.visible },
                    layer.visible ? "הסתרת שכבה" : "הצגת שכבה"
                  )
                }
              >
                {layer.visible ? "👁" : "🚫"}
              </IconButton>
              <IconButton
                label={layer.locked ? "שחרור נעילה" : "נעילת השכבה"}
                onClick={() =>
                  onUpdateLayer(
                    layer.id,
                    { locked: !layer.locked },
                    layer.locked ? "שחרור נעילה" : "נעילת שכבה"
                  )
                }
              >
                {layer.locked ? "🔒" : "🔓"}
              </IconButton>
              <IconButton
                label="הזזת השכבה למעלה"
                disabled={index === 0}
                onClick={() => onMoveLayer(layer.id, -1)}
              >
                ↑
              </IconButton>
              <IconButton
                label="הזזת השכבה למטה"
                disabled={index === document.layers.length - 1}
                onClick={() => onMoveLayer(layer.id, 1)}
              >
                ↓
              </IconButton>
              <IconButton label="שכפול השכבה" onClick={() => onDuplicateLayer(layer.id)}>
                ⧉
              </IconButton>
              <select
                aria-label={`שכבת אב עבור ${layer.name}`}
                title="שכבת אב — הזזת האב מזיזה את הבן איתו"
                className="max-w-[70px] rounded border border-slate-200 bg-white px-1 py-0.5 text-[10px] text-slate-500"
                value={layer.parentId ?? ""}
                onChange={(e) => onReparent(layer.id, e.target.value || null)}
              >
                <option value="">ללא אב</option>
                {document.layers
                  .filter((other) => other.id !== layer.id)
                  .map((other) => (
                    <option key={other.id} value={other.id}>
                      {other.name}
                    </option>
                  ))}
              </select>
              <IconButton
                label="מחיקת השכבה"
                // A locked layer cannot be deleted; say so instead of
                // offering a button that silently does nothing.
                disabled={layer.locked}
                titleOverride={layer.locked ? "השכבה נעולה" : undefined}
                onClick={() => onDeleteLayer(layer.id)}
                danger
              >
                🗑
              </IconButton>
            </span>
          </li>
        );
      })}
    </ul>
  );
}

function IconButton({
  label,
  onClick,
  children,
  disabled,
  danger,
  titleOverride,
}: {
  label: string;
  onClick: () => void;
  children: React.ReactNode;
  disabled?: boolean;
  danger?: boolean;
  /** Tooltip when it must say something other than the action's name. */
  titleOverride?: string;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={titleOverride ?? label}
      disabled={disabled}
      // 28 px square: the 16 px targets these used to be were easy to miss
      // and easy to hit by mistake, next to a delete button.
      className={`flex h-7 w-7 items-center justify-center rounded text-xs transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500 disabled:opacity-30 ${
        danger ? "hover:bg-red-100" : "hover:bg-slate-200"
      }`}
      onClick={onClick}
    >
      {children}
    </button>
  );
}
