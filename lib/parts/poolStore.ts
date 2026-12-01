/**
 * Device-local persistence for the MJF modules (IndexedDB).
 *
 * Same posture as the rest of the app: nothing leaves the device, there is
 * no account, and the store can be wiped. Meshes are stored as typed arrays,
 * which IndexedDB clones natively — no base64 round trip.
 */

const DB_NAME = "printcraft-mjf";
const STORE = "kv";

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB unavailable"));
      return;
    }
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function storeGet<T>(key: string): Promise<T | undefined> {
  try {
    const db = await open();
    return await new Promise<T | undefined>((resolve, reject) => {
      const request = db.transaction(STORE, "readonly").objectStore(STORE).get(key);
      request.onsuccess = () => resolve(request.result as T | undefined);
      request.onerror = () => reject(request.error);
    });
  } catch {
    return undefined;
  }
}

/** Returns false when the value could not be saved (quota, private mode). */
export async function storeSet(key: string, value: unknown): Promise<boolean> {
  try {
    const db = await open();
    return await new Promise<boolean>((resolve) => {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).put(value, key);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
      tx.onabort = () => resolve(false);
    });
  } catch {
    return false;
  }
}

export async function storeDelete(key: string): Promise<void> {
  try {
    const db = await open();
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // Nothing to delete.
  }
}

// The keys live in one file per area, so each area adds its own without
// touching this one. Re-exported for existing imports.
export { MJF_PREFS_KEY } from "./keys/shared";
export { NEST_CONFIG_KEY, NEST_POOL_KEY, NEST_RESULT_KEY } from "./keys/nest";
export { PREP_HANDOFF_KEY, PREP_RETURN_KEY, PREP_SESSION_KEY } from "./keys/prep";
