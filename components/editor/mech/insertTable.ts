"use client";

/**
 * The editable heat-set insert table, by vendor.
 *
 * Insert dimensions are the vendor's, not a standard, so the defaults can be
 * corrected and vendors added. The table is kept in this browser; a hole
 * stores the two numbers it was made with, so a design file never depends on
 * what the table says later.
 */

import { useSyncExternalStore } from "react";
import { DEFAULT_INSERT_VENDORS, HOLE_SIZES, type InsertVendor } from "@/lib/geometry/operations/holeWizard";

const STORAGE_KEY = "stlify.editor.insert-vendors.v1";

let cached: InsertVendor[] | null = null;
const listeners = new Set<() => void>();

function sanitize(value: unknown): InsertVendor[] | null {
  if (!Array.isArray(value)) return null;
  const out: InsertVendor[] = [];
  for (const raw of value.slice(0, 12)) {
    if (!raw || typeof raw !== "object") continue;
    const vendor = raw as Partial<InsertVendor>;
    if (typeof vendor.id !== "string" || typeof vendor.nameHe !== "string" || !vendor.rows) continue;
    const rows = {} as InsertVendor["rows"];
    for (const size of HOLE_SIZES) {
      const row = vendor.rows[size];
      const fallback = DEFAULT_INSERT_VENDORS[0].rows[size];
      const ok = (n: unknown, min: number, max: number): n is number => typeof n === "number" && n >= min && n <= max;
      rows[size] = {
        holeDiameterMm: ok(row?.holeDiameterMm, 0.5, 30) ? row.holeDiameterMm : fallback.holeDiameterMm,
        lengthMm: ok(row?.lengthMm, 0.5, 60) ? row.lengthMm : fallback.lengthMm,
      };
    }
    out.push({ id: vendor.id.slice(0, 32), nameHe: vendor.nameHe.slice(0, 40), rows });
  }
  return out.length > 0 ? out : null;
}

function read(): InsertVendor[] {
  if (cached) return cached;
  let stored: InsertVendor[] | null;
  try {
    const text = window.localStorage.getItem(STORAGE_KEY);
    stored = text ? sanitize(JSON.parse(text)) : null;
  } catch {
    stored = null;
  }
  cached = stored ?? DEFAULT_INSERT_VENDORS;
  return cached;
}

export function saveInsertVendors(vendors: InsertVendor[]): void {
  cached = vendors;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(vendors));
  } catch {
    // Storage blocked: the edit still holds for this session.
  }
  for (const listener of listeners) listener();
}

export function resetInsertVendors(): void {
  saveInsertVendors(DEFAULT_INSERT_VENDORS);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useInsertVendors(): InsertVendor[] {
  return useSyncExternalStore(subscribe, read, () => DEFAULT_INSERT_VENDORS);
}
