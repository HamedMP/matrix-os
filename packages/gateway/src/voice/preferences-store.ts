import { mkdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import {
  applyVoicePreferencesPatch, readStoredVoicePreferences,
  type VoicePreferences, type VoicePreferencesPatch,
} from "@matrix-os/contracts/voice-preferences";
import { withPinnedSystemDir } from "../get-started/owner-system-dir.js";
import { withOwnerFileMutation } from "../owner-file-mutations.js";

/** A fixed owner path, never built from input. */
export const VOICE_PREFERENCES_FILE = "voice-preferences.json";
const MAX_BYTES = 16 * 1024;

export class VoicePreferencesConflictError extends Error {
  constructor(readonly current: VoicePreferences) { super("Voice preferences changed on another device"); this.name = "VoicePreferencesConflictError"; }
}
export class VoicePreferencesUnavailableError extends Error {
  constructor(options?: ErrorOptions) { super("Voice preferences unavailable", options); this.name = "VoicePreferencesUnavailableError"; }
}

type StoredExtras = Pick<ReturnType<typeof readStoredVoicePreferences>, "unknown" | "unknownInSections">;

function serialize(preferences: VoicePreferences, extras: StoredExtras): string {
  // Fields a newer client wrote are kept, at the top level and inside each section.
  const document: Record<string, unknown> = { ...extras.unknown, ...preferences };
  for (const [section, extra] of Object.entries(extras.unknownInSections)) {
    document[section] = { ...extra, ...(preferences[section as keyof typeof extras.unknownInSections] as object) };
  }
  return `${JSON.stringify(document, null, 2)}\n`;
}

/**
 * `system/voice-preferences.json`, read and written under the shared owner-file mutex
 * with an atomic rename. Updates are revision-checked inside the lock: a stale
 * revision is a conflict, never a lost update.
 */
export function createVoicePreferencesStore({ homePath }: { homePath: string }) {
  async function locked<T>(operation: (current: VoicePreferences, extras: StoredExtras, write: (next: VoicePreferences) => Promise<void>) => Promise<T>): Promise<T> {
    try {
      const home = await realpath(homePath);
      return await withOwnerFileMutation(home, async () => {
        try { await mkdir(join(home, "system"), { mode: 0o700 }); } catch (error: unknown) {
          if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
        }
        const result = await withPinnedSystemDir(home, async (dir) => {
          const raw = await dir.readFile(VOICE_PREFERENCES_FILE, MAX_BYTES);
          let parsed: unknown = {};
          if (raw !== null) {
            try { parsed = JSON.parse(raw); } catch (error: unknown) {
              console.warn("[voice] preferences file unreadable; using defaults:", error instanceof Error ? error.name : typeof error);
            }
          }
          const { preferences, ...extras } = readStoredVoicePreferences(parsed);
          return { value: await operation(preferences, extras, (next) => dir.writeAtomic(VOICE_PREFERENCES_FILE, serialize(next, extras), 0o600)) };
        });
        if (result === null) throw new VoicePreferencesUnavailableError();
        return result.value;
      });
    } catch (error: unknown) {
      if (error instanceof VoicePreferencesConflictError || error instanceof VoicePreferencesUnavailableError) throw error;
      console.warn("[voice] preferences storage failed:", error instanceof Error ? error.name : typeof error);
      throw new VoicePreferencesUnavailableError({ cause: error });
    }
  }
  return {
    load: () => locked(async (current) => current),
    update(patch: VoicePreferencesPatch, baseRevision: number): Promise<VoicePreferences> {
      return locked(async (current, _extras, write) => {
        if (current.revision !== baseRevision) throw new VoicePreferencesConflictError(current);
        if (current.revision === Number.MAX_SAFE_INTEGER) throw new VoicePreferencesUnavailableError();
        const next = { ...applyVoicePreferencesPatch(current, patch), revision: current.revision + 1 };
        await write(next);
        return next;
      });
    },
  };
}
export type VoicePreferencesStore = ReturnType<typeof createVoicePreferencesStore>;
