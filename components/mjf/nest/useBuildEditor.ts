"use client";

/**
 * State of the manual build editor (F-09): a DRAFT of one build that the
 * operator moves parts in, and that replaces the build only on "save".
 *
 * Every candidate position goes through two checks. The live one runs on
 * the collision grid in this thread, on every pointer move or key press.
 * The exact one measures real mesh distances in the worker and runs once,
 * when a position is confirmed; a position that fails either is not kept.
 */

import { useCallback, useMemo, useRef, useState } from "react";
import { runMjfJob } from "@/lib/mjf/client";
import type { MjfMachineProfile } from "@/lib/mjf/profiles";
import { editKey, liveCheck, turned, turnedPosition, type LiveCheck } from "@/lib/nesting/editSession";
import { editRecordPlacement, type EditRecord, type NestFrame } from "@/lib/nesting/engine";
import type { PartMask } from "@/lib/nesting/partMask";
import type { MjfNestSettings } from "@/lib/nesting/settings";
import type { BuildResult, NestPart, Placement } from "@/lib/nesting/types";

export interface EditorNote {
  tone: "info" | "warn" | "error" | "ok";
  text: string;
}

/** A position being tried: shown in the view, not yet part of the draft. */
export interface PendingMove {
  key: string;
  ox: number;
  oy: number;
  oz: number;
  /** Set while the part is also being turned. */
  rotation?: number[];
  mask?: PartMask;
  check: LiveCheck;
}

interface Draft {
  frame: NestFrame;
  records: EditRecord[];
  /** Parts taken out of the build in this draft. */
  removed: { partId: string; instance: number }[];
}

export interface BuildEditor {
  active: boolean;
  /** What the worker is doing, or null. */
  busy: string | null;
  frame: NestFrame | null;
  records: EditRecord[];
  selected: string | null;
  pending: PendingMove | null;
  note: EditorNote | null;
  /** Spoken by the live region: where the part is and whether it fits. */
  status: string;
  dirty: boolean;
  canUndo: boolean;
  canRedo: boolean;
  /** The draft as placements, with the pending move applied (for the view). */
  placements: Placement[];
  start: (build: BuildResult) => Promise<void>;
  select: (key: string | null) => void;
  /** Try a lattice position for the selected part (live check only). */
  tryMove: (ox: number, oy: number, oz: number) => void;
  /** Move by lattice steps from where the part (or its pending move) is. */
  nudge: (dx: number, dy: number, dz: number) => void;
  /** Confirm the pending move: exact check, then keep or return. */
  confirm: () => Promise<void>;
  cancelMove: () => void;
  rotate: (axis: "x" | "y" | "z") => Promise<void>;
  toggleLock: (key?: string) => void;
  lockAll: (locked: boolean) => void;
  remove: (key: string) => void;
  undo: () => void;
  redo: () => void;
  renest: () => Promise<void>;
  /** Apply the draft. Resolves to the new build, or null when it was refused. */
  save: () => Promise<{ build: BuildResult; removed: { partId: string; instance: number }[] } | null>;
  close: () => void;
}

export interface BuildEditorOptions {
  parts: () => NestPart[];
  machine: MjfMachineProfile;
  settings: MjfNestSettings;
  nameOf: (partId: string) => string;
}

const mm = (v: number): string => (Math.round(v * 10) / 10).toString();

export function useBuildEditor(options: BuildEditorOptions): BuildEditor {
  const { parts, machine, settings, nameOf } = options;
  const [draft, setDraft] = useState<Draft | null>(null);
  const [base, setBase] = useState<BuildResult | null>(null);
  const [past, setPast] = useState<Draft[]>([]);
  const [future, setFuture] = useState<Draft[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [pending, setPendingState] = useState<PendingMove | null>(null);
  /**
   * The newest candidate, readable at once: a pointer released right after
   * its last move must confirm THAT position, not the one of the last render.
   */
  const pendingNow = useRef<PendingMove | null>(null);
  const setPending = useCallback((move: PendingMove | null): void => {
    pendingNow.current = move;
    setPendingState(move);
  }, []);
  const [note, setNote] = useState<EditorNote | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  /** Confirmations must not overlap: a second Enter waits for the first. */
  const confirming = useRef(false);

  const label = useCallback((key: string): string => {
    const [partId, instance] = [key.slice(0, key.lastIndexOf("#")), Number(key.slice(key.lastIndexOf("#") + 1))];
    return `${nameOf(partId)} #${instance + 1}`;
  }, [nameOf]);

  const commit = useCallback(
    (next: Draft): void => {
      if (draft) setPast([...past.slice(-49), draft]);
      setDraft(next);
      setFuture([]);
    },
    [draft, past]
  );

  const describe = useCallback(
    (frame: NestFrame, key: string, ox: number, oy: number, oz: number, check: LiveCheck, spacingMm: number): string => {
      const at = `X ${mm(frame.originMm[0] + ox * frame.h)}, Y ${mm(frame.originMm[1] + oy * frame.h)}, Z ${mm(frame.originMm[2] + oz * frame.h)}.`;
      if (check.ok) return `${at} המרווח תקין.`;
      if (check.reason === "bounds") return `${at} מחוץ לתא.`;
      if (check.reason === "zone") return `${at} בתוך אזור אסור.`;
      return `${at} קרוב מדי ל-${check.nearest ? label(check.nearest.key) : "חלק אחר"}: כ-${mm(check.nearest?.gapMm ?? 0)} מ״מ, נדרש ${mm(spacingMm)}.`;
    },
    [label]
  );

  const start = useCallback(
    async (build: BuildResult): Promise<void> => {
      setBusy("מכין את העוגה לעריכה");
      setNote(null);
      try {
        const data = await runMjfJob("nestEditSession", { parts: parts(), machine, settings, build }).promise;
        setBase(build);
        setDraft({ frame: data.frame, records: data.records, removed: [] });
        setPast([]);
        setFuture([]);
        setSelected(null);
        setPending(null);
        setStatus("מצב עריכה. בחרו חלק מהרשימה או בתצוגה.");
      } catch (err) {
        setNote({ tone: "error", text: `העריכה לא נפתחה: ${err instanceof Error ? err.message : "שגיאה לא צפויה"}` });
      } finally {
        setBusy(null);
      }
    },
    [parts, machine, settings, setPending]
  );

  const select = useCallback((key: string | null): void => {
    setSelected(key);
    setPending(null);
  }, [setPending]);

  const tryMove = useCallback(
    (ox: number, oy: number, oz: number): void => {
      if (!draft || !selected) return;
      const record = draft.records.find((r) => editKey(r) === selected);
      if (!record) return;
      if (record.locked) {
        setNote({ tone: "warn", text: "החלק נעול. שחררו את הנעילה כדי להזיז אותו." });
        return;
      }
      const check = liveCheck(draft.frame, draft.records, selected, ox, oy, oz);
      setPending({ key: selected, ox, oy, oz, check });
      setStatus(describe(draft.frame, selected, ox, oy, oz, check, record.spacingMm));
    },
    [draft, selected, describe, setPending]
  );

  const nudge = useCallback(
    (dx: number, dy: number, dz: number): void => {
      if (!draft || !selected) return;
      const record = draft.records.find((r) => editKey(r) === selected);
      if (!record) return;
      const from = pending && pending.key === selected && !pending.mask ? pending : record;
      tryMove(from.ox + dx, from.oy + dy, from.oz + dz);
    },
    [draft, selected, pending, tryMove]
  );

  const cancelMove = useCallback((): void => {
    setPending(null);
    setStatus("ההזזה בוטלה.");
  }, [setPending]);

  /** Exact check of one candidate, then keep it or explain why not. */
  const settle = useCallback(
    async (current: Draft, move: PendingMove): Promise<void> => {
      const record = current.records.find((r) => editKey(r) === move.key);
      if (!record) return;
      const back = (why: string): void => {
        setPending(null);
        setNote({ tone: "warn", text: `החלק חזר למקומו: ${why}` });
        setStatus(`החלק חזר למקומו. ${why}`);
      };
      if (!move.check.ok) {
        back(
          move.check.reason === "bounds"
            ? "במקום ששחררתם הוא יוצא מהתא או מהשוליים."
            : move.check.reason === "zone"
              ? "במקום ששחררתם הוא נכנס לאזור אסור."
              : `במקום ששחררתם הוא כ-${mm(move.check.nearest?.gapMm ?? 0)} מ״מ מ-'${move.check.nearest ? label(move.check.nearest.key) : "חלק אחר"}', והמרחק המינימלי ${mm(record.spacingMm)} מ״מ.`
        );
        return;
      }
      const moved: EditRecord = { ...record, ox: move.ox, oy: move.oy, oz: move.oz, ...(move.mask && move.rotation ? { mask: move.mask, rotation: move.rotation } : {}) };
      const records = current.records.map((r) => (r === record ? moved : r));
      setBusy("בודק מרחקים מדויקים");
      try {
        const exact = await runMjfJob("nestEditCheck", {
          parts: parts(),
          machine,
          settings,
          placements: records.map((r) => editRecordPlacement(r, current.frame)),
          moved: { partId: moved.partId, instance: moved.instance },
        }).promise;
        if (!exact.ok) {
          const v = exact.violations[0];
          const other = v ? (editKey(v.a) === move.key ? editKey(v.b) : editKey(v.a)) : null;
          back(
            v && other
              ? `במקום ששחררתם הוא ${mm(v.distanceMm)} מ״מ מ-'${label(other)}', והמרחק המינימלי ${mm(record.spacingMm)} מ״מ.`
              : exact.outOfBounds
                ? "במקום ששחררתם הוא יוצא מהתא או מהשוליים."
                : "במקום ששחררתם הוא נכנס לאזור אסור."
          );
          return;
        }
        commit({ ...current, records });
        setPending(null);
        setNote(null);
        setStatus(`${describe(current.frame, move.key, move.ox, move.oy, move.oz, move.check, record.spacingMm)} המיקום נשמר בטיוטה.`);
      } catch (err) {
        back(`הבדיקה המדויקת נכשלה (${err instanceof Error ? err.message : "שגיאה לא צפויה"}).`);
      } finally {
        setBusy(null);
      }
    },
    [parts, machine, settings, label, describe, commit, setPending]
  );

  const confirm = useCallback(async (): Promise<void> => {
    const pending = pendingNow.current;
    if (!draft || !pending || confirming.current) return;
    const record = draft.records.find((r) => editKey(r) === pending.key);
    // Dropped where it already was: nothing to check.
    if (record && !pending.mask && record.ox === pending.ox && record.oy === pending.oy && record.oz === pending.oz) {
      setPending(null);
      return;
    }
    confirming.current = true;
    try {
      await settle(draft, pending);
    } finally {
      confirming.current = false;
    }
  }, [draft, settle, setPending]);

  const rotate = useCallback(
    async (axis: "x" | "y" | "z"): Promise<void> => {
      if (!draft || !selected || confirming.current) return;
      const record = draft.records.find((r) => editKey(r) === selected);
      const part = parts().find((p) => p.id === record?.partId);
      if (!record || !part) return;
      if (record.locked) {
        setNote({ tone: "warn", text: "החלק נעול. שחררו את הנעילה כדי לסובב אותו." });
        return;
      }
      confirming.current = true;
      setBusy("מסובב את החלק");
      try {
        const rotation = turned(record.rotation, axis);
        const mask = await runMjfJob("nestEditMask", { part, machine, settings, rotation }).promise;
        const at = turnedPosition(draft.frame, record, mask);
        const check = liveCheck(draft.frame, draft.records, selected, at.ox, at.oy, at.oz, mask);
        if (!check.ok) {
          setNote({ tone: "warn", text: `החלק לא סובב: אחרי סיבוב סביב ${axis.toUpperCase()} אין לו כאן מקום במרחק הנדרש. הזיזו אותו למקום פנוי וסובבו שוב.` });
          setStatus("החלק לא סובב: אין מקום.");
          return;
        }
        await settle(draft, { key: selected, ...at, rotation, mask, check });
      } catch (err) {
        setNote({ tone: "error", text: `הסיבוב נכשל: ${err instanceof Error ? err.message : "שגיאה לא צפויה"}` });
      } finally {
        confirming.current = false;
        setBusy(null);
      }
    },
    [draft, selected, parts, machine, settings, settle]
  );

  const toggleLock = useCallback(
    (key?: string): void => {
      const target = key ?? selected;
      if (!draft || !target) return;
      commit({ ...draft, records: draft.records.map((r) => (editKey(r) === target ? { ...r, locked: !r.locked } : r)) });
      setPending(null);
    },
    [draft, selected, commit, setPending]
  );

  const lockAll = useCallback(
    (locked: boolean): void => {
      if (!draft) return;
      commit({ ...draft, records: draft.records.map((r) => ({ ...r, locked })) });
    },
    [draft, commit]
  );

  const remove = useCallback(
    (key: string): void => {
      if (!draft) return;
      const record = draft.records.find((r) => editKey(r) === key);
      if (!record) return;
      commit({ ...draft, records: draft.records.filter((r) => r !== record), removed: [...draft.removed, { partId: record.partId, instance: record.instance }] });
      setSelected(null);
      setPending(null);
      setNote({ tone: "info", text: `'${label(key)}' הוסר מהעוגה ויחזור לתור בשמירה.` });
    },
    [draft, commit, label, setPending]
  );

  const undo = useCallback((): void => {
    if (!draft || past.length === 0) return;
    setFuture((list) => [draft, ...list]);
    setDraft(past[past.length - 1]);
    setPast((list) => list.slice(0, -1));
    setPending(null);
    setStatus("הצעד בוטל.");
  }, [draft, past, setPending]);

  const redo = useCallback((): void => {
    if (!draft || future.length === 0) return;
    setPast((list) => [...list, draft]);
    setDraft(future[0]);
    setFuture((list) => list.slice(1));
    setPending(null);
    setStatus("הצעד בוצע שוב.");
  }, [draft, future, setPending]);

  const renest = useCallback(async (): Promise<void> => {
    if (!draft || !base) return;
    const locked = draft.records.filter((r) => r.locked).length;
    const loose = draft.records.length - locked;
    setBusy(`מקנן ${loose} חלקים סביב ${locked} נעולים`);
    try {
      const input = { parts: parts(), machine, settings };
      const edited = await runMjfJob("nestEdit", {
        ...input,
        build: { ...base, placements: draft.records.map((r) => editRecordPlacement(r, draft.frame)) },
        edit: { mode: "renest" },
      }).promise;
      const data = await runMjfJob("nestEditSession", { ...input, build: edited.build }).promise;
      commit({ frame: data.frame, records: data.records, removed: [...draft.removed, ...edited.removed] });
      setSelected(null);
      setPending(null);
      const back = edited.removed.length;
      setNote(
        back === 0
          ? { tone: "ok", text: `${loose} חלקים שובצו מחדש סביב ${locked === 1 ? "חלק נעול אחד" : `${locked} נעולים`}.` }
          : { tone: "warn", text: `${loose - back} מתוך ${loose} שובצו מחדש. ${back} חזרו לתור: אין להם מקום סביב החלקים הנעולים.` }
      );
    } catch (err) {
      setNote({ tone: "error", text: `הקינון מחדש נכשל: ${err instanceof Error ? err.message : "שגיאה לא צפויה"}` });
    } finally {
      setBusy(null);
    }
  }, [draft, base, parts, machine, settings, commit, setPending]);

  const close = useCallback((): void => {
    setDraft(null);
    setBase(null);
    setPast([]);
    setFuture([]);
    setSelected(null);
    setPending(null);
    setNote(null);
    setStatus("");
  }, [setPending]);

  const save = useCallback(async (): Promise<{ build: BuildResult; removed: { partId: string; instance: number }[] } | null> => {
    if (!draft || !base) return null;
    setBusy("שומר את השינויים");
    try {
      const edited = await runMjfJob("nestEdit", {
        parts: parts(),
        machine,
        settings,
        build: base,
        edit: { mode: "apply", placements: draft.records.map((r) => editRecordPlacement(r, draft.frame)) },
      }).promise;
      const bad = edited.build.spacingViolations[0];
      const inZone = edited.build.zoneViolations?.[0];
      if (bad || inZone) {
        const key = bad ? editKey(bad.a) : editKey(inZone as { partId: string; instance: number });
        setSelected(key);
        setNote({ tone: "error", text: `אי אפשר לשמור: לחלק '${label(key)}' אין מקום תקין. הזיזו אותו או הסירו אותו.` });
        return null;
      }
      return { build: edited.build, removed: draft.removed };
    } catch (err) {
      setNote({ tone: "error", text: `השמירה נכשלה: ${err instanceof Error ? err.message : "שגיאה לא צפויה"}` });
      return null;
    } finally {
      setBusy(null);
    }
  }, [draft, base, parts, machine, settings, label]);

  const placements = useMemo<Placement[]>(() => {
    if (!draft) return [];
    return draft.records.map((r) =>
      pending && pending.key === editKey(r)
        ? editRecordPlacement({ ...r, ox: pending.ox, oy: pending.oy, oz: pending.oz, ...(pending.mask && pending.rotation ? { mask: pending.mask, rotation: pending.rotation } : {}) }, draft.frame)
        : editRecordPlacement(r, draft.frame)
    );
  }, [draft, pending]);

  return {
    active: draft !== null,
    busy,
    frame: draft?.frame ?? null,
    records: draft?.records ?? [],
    selected,
    pending,
    note,
    status,
    dirty: past.length > 0,
    canUndo: past.length > 0,
    canRedo: future.length > 0,
    placements,
    start,
    select,
    tryMove,
    nudge,
    confirm,
    cancelMove,
    rotate,
    toggleLock,
    lockAll,
    remove,
    undo,
    redo,
    renest,
    save,
    close,
  };
}
