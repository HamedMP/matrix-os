import { mkdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { DEFAULT_LIVE_CONTROL_SETTINGS, LiveControlSettingsSchema, type LiveControlSettings } from "@matrix-os/contracts/live-control";
import { withPinnedSystemDir } from "../get-started/owner-system-dir.js";
import { withOwnerFileMutation } from "../owner-file-mutations.js";

const FILE_NAME = "live-control.json";
const MAX_BYTES = 16 * 1024;

export class LiveControlSettingsConflictError extends Error {
  constructor() { super("Live Control settings changed. Reload and try again."); this.name = "LiveControlSettingsConflictError"; }
}
export class LiveControlSettingsUnavailableError extends Error {
  constructor(options?: ErrorOptions) { super("Live Control settings unavailable", options); this.name = "LiveControlSettingsUnavailableError"; }
}

/**
 * The owner's Live Control settings, in `<home>/system/live-control.json`. Reads
 * and writes share the owner-file mutex and the pinned `system` directory, and a
 * save must name the revision it read, so two windows cannot overwrite each other.
 */
export function createLiveControlSettingsStore(options: { homePath: string }) {
  async function locked<T>(operation: (current: LiveControlSettings, write: (next: LiveControlSettings) => Promise<void>) => Promise<T>): Promise<T> {
    try {
      const homePath = await realpath(options.homePath);
      return await withOwnerFileMutation(homePath, async () => {
        try { await mkdir(join(homePath, "system"), { mode: 0o700 }); }
        catch (error: unknown) {
          if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
        }
        const result = await withPinnedSystemDir(homePath, async (dir) => {
          const raw = await dir.readFile(FILE_NAME, MAX_BYTES);
          const current = raw === null ? DEFAULT_LIVE_CONTROL_SETTINGS : LiveControlSettingsSchema.parse(JSON.parse(raw));
          return { value: await operation(current, (next) => dir.writeAtomic(FILE_NAME, `${JSON.stringify(next, null, 2)}\n`, 0o600)) };
        });
        if (result === null) throw new LiveControlSettingsUnavailableError();
        return result.value;
      });
    } catch (error: unknown) {
      if (error instanceof LiveControlSettingsConflictError) throw error;
      console.warn("[live-control] settings storage failed", error instanceof Error ? error.name : "UnknownError");
      throw new LiveControlSettingsUnavailableError({ cause: error });
    }
  }
  return {
    load: () => locked(async (current) => current),
    save(document: LiveControlSettings) {
      const parsed = LiveControlSettingsSchema.parse(document);
      return locked(async (current, write) => {
        if (parsed.revision !== current.revision || current.revision === Number.MAX_SAFE_INTEGER) throw new LiveControlSettingsConflictError();
        const next = { ...parsed, revision: current.revision + 1 };
        await write(next);
        return next;
      });
    },
  };
}
export type LiveControlSettingsStore = ReturnType<typeof createLiveControlSettingsStore>;
