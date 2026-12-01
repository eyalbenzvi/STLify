"use client";

/**
 * Properties of a sweep or loft body: it has nothing to edit, and that is
 * what the user has to be told. The body holds a copy of the outlines it
 * was made from; changing the sketches afterwards does not change it.
 */

import type { LayerKindPanelProps } from "@/components/editor/kinds/registry";

export function SnapshotLayerProps({ layer }: LayerKindPanelProps) {
  const type = (layer as { type: string }).type;
  return (
    <p className="rounded-md border border-amber-200 bg-amber-50 p-2 text-xs leading-relaxed text-amber-900" data-testid="editor-snapshot-note">
      {type === "loft" ? "המעבר בין הפרופילים" : "הגוף לאורך המסלול"} הוא צילום של הסקיצות ברגע שנוצר: הוא אינו מקושר אליהן ואינו מתעדכן כשהן
      משתנות. כדי לעדכן, מחקו את הגוף, הציגו את הסקיצות (הן הוסתרו ברשימת השכבות) וצרו אותו מחדש בכלי.
    </p>
  );
}
