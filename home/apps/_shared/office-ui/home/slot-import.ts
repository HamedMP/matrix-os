/**
 * The one-time move of an app's JSON recents slot into the office home (spec
 * 2788 §5, migrate phase). It runs on the first flag-on home load and is
 * marked done in the app's key-value store only after the import succeeded;
 * the server inserts each row once, so two windows importing at once are safe.
 */
import type { MatrixOSOfficeHome } from "../../matrix-os";

export const OFFICE_HOME_MIGRATED_KEY = "office_home_migrated";
const IMPORT_BATCH = 100;

export interface SlotImportBridge {
  officeHome?: MatrixOSOfficeHome;
  readData?: (key: string) => Promise<unknown>;
  writeData?: (key: string, value: string) => Promise<unknown>;
}

/** One import at a time per bridge: a second mount (or React StrictMode) joins the running one. */
const running = new WeakMap<MatrixOSOfficeHome, Promise<number | null>>();

/** Returns how many rows were imported, or null when the import was skipped or failed (it retries next load). */
export function importSlotOnce(bridge: SlotImportBridge, list: () => Promise<ReadonlyArray<{ path: string; openedAt: string }>>): Promise<number | null> {
  const { officeHome } = bridge;
  if (!officeHome) return Promise.resolve(null);
  const current = running.get(officeHome);
  // A second caller (or React StrictMode's second effect) gets the same result.
  if (current) return current;
  const run = importSlot(bridge, list).finally(() => running.delete(officeHome));
  running.set(officeHome, run);
  return run;
}

async function importSlot(bridge: SlotImportBridge, list: () => Promise<ReadonlyArray<{ path: string; openedAt: string }>>): Promise<number | null> {
  const { officeHome, readData, writeData } = bridge;
  if (!officeHome || !readData || !writeData) return null;
  try {
    if (await readData(OFFICE_HOME_MIGRATED_KEY)) return null;
    const entries = await list();
    let imported = 0;
    for (let start = 0; start < entries.length; start += IMPORT_BATCH) {
      const batch = entries.slice(start, start + IMPORT_BATCH).map((entry) => ({ path: entry.path, openedAt: entry.openedAt }));
      imported += (await officeHome.import(batch)).imported;
    }
    await writeData(OFFICE_HOME_MIGRATED_KEY, new Date().toISOString());
    return imported;
  } catch (error: unknown) {
    console.warn("[office-home] recents import failed; it retries on the next load", error instanceof Error ? error.name : "UnknownError");
    return null;
  }
}
