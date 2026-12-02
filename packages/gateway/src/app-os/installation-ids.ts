import { createHash } from "node:crypto";
import { join } from "node:path";
import { z } from "zod/v4";
import { listUniqueAppManifests } from "../app-runtime/app-index.js";
import { atomicWriteJson } from "../state-ops.js";
import { APP_OS_INSTALLATIONS_FILE, readAuthorityFile } from "./authority.js";
import type { InstallationRef } from "./installations.js";
import { directoryBinding, type AppOsApp } from "./trust.js";

const MAX_ENDED = 256;
const MAX_KNOWN = 1_024;
const MAX_FILE_BYTES = 64 * 1024;

const Generation = z.number().int().nonnegative();
const InstallationsFileSchema = z.strictObject({
  version: z.literal(1),
  /** The generation of every directory without an entry. */
  floor: Generation,
  /** Oldest first. */
  ended: z.array(z.strictObject({ binding: z.string().regex(/^\d{1,32}:\d{1,32}$/), generation: Generation })).max(MAX_ENDED),
});
type InstallationsFile = z.infer<typeof InstallationsFileSchema>;

/**
 * Names installations. An ID is a hash of the app's identity, its directory
 * and that directory's generation. The generation goes up when the app there
 * is confirmed removed, so the next app in a kept directory gets another ID.
 * Edits, rebuilds and a manifest replaced in place leave it alone.
 */
export interface InstallationIds {
  /** The opaque ID of the app installed now. Throws `GrantsUnavailableError` while the record is unreadable. */
  idOf(app: Pick<AppOsApp, "identity" | "binding">): Promise<string>;
  /** Every installation that may have an ID in use. */
  known(): Promise<InstallationRef[]>;
  /**
   * Gives these directories their next generation while an app is being
   * created in one, so that its ID is right from its first moment. The
   * returned function takes that back, unless `end` came first.
   */
  hold(bindings: string[]): () => void;
  isHeld(binding: string): boolean;
  /** The IDs of these directories end now, and on disk when this settles. Never rejects. */
  end(bindings: string[]): Promise<void>;
}

export function createInstallationIds(homePath: string): InstallationIds {
  const path = join(homePath, APP_OS_INSTALLATIONS_FILE);
  /** By binding, least recently used first. */
  const known = new Map<string, InstallationRef>();
  const held = new Map<string, number>();
  /** Ended, and not on disk yet. */
  const pending = new Map<string, number>();
  let pendingFloor = 0;
  let newest = 0;
  let tail: Promise<void> = Promise.resolve();
  let primed: Promise<void> | null = null;

  async function read(): Promise<InstallationsFile> {
    const file = await readAuthorityFile(path, MAX_FILE_BYTES, value => InstallationsFileSchema.safeParse(value).data)
      ?? { version: 1 as const, floor: 0, ended: [] };
    newest = Math.max(newest, file.floor, ...file.ended.map(entry => entry.generation));
    return file;
  }
  /** Follows the clock, so a generation does not repeat even when the record was deleted. */
  const next = () => newest = Math.max(newest + 1, Date.now());

  function note(ref: InstallationRef): void {
    known.delete(ref.binding);
    if (known.size >= MAX_KNOWN) known.delete(known.keys().next().value!);
    known.set(ref.binding, ref);
  }

  /** An ID from before a restart belongs to an app that is installed at the start. */
  function prime(): Promise<void> {
    return primed ??= (async () => {
      try {
        for (const { appDir, relativePath } of await listUniqueAppManifests(join(homePath, "apps"))) {
          const binding = await directoryBinding(appDir);
          if (binding && !known.has(binding)) note({ app: relativePath, binding });
        }
      } catch (error: unknown) {
        primed = null;
        console.warn("[app-os] installed apps unreadable", error instanceof Error ? error.name : "UnknownError");
      }
    })();
  }

  async function flush(): Promise<void> {
    const entries = [...pending];
    const floor = pendingFloor;
    const file = await read();
    if (entries.length === 0 && floor <= file.floor) return;
    const all = [...file.ended.filter(entry => !entries.some(([binding]) => binding === entry.binding)),
      ...entries.map(([binding, generation]) => ({ binding, generation }))];
    // An entry that has to go raises the floor. That renews the IDs of apps without an entry, and revives none.
    const dropped = all.length > MAX_ENDED ? all.splice(0, all.length - MAX_ENDED / 2) : [];
    await atomicWriteJson(path, {
      version: 1, floor: Math.max(file.floor, floor, ...dropped.map(entry => entry.generation)), ended: all,
    } satisfies InstallationsFile);
    for (const [binding, generation] of entries) if (pending.get(binding) === generation) pending.delete(binding);
  }

  return {
    async idOf({ identity, binding }) {
      const file = await read();
      const generation = Math.max(file.floor, pendingFloor, pending.get(binding) ?? 0, held.get(binding) ?? 0,
        file.ended.find(entry => entry.binding === binding)?.generation ?? 0);
      note({ app: identity, binding });
      return createHash("sha256").update(`${identity}\0${binding}${generation === 0 ? "" : `\0${generation}`}`).digest("hex");
    },
    async known() {
      await prime();
      return [...known.values()];
    },
    hold(bindings) {
      const taken = bindings.filter(binding => !held.has(binding));
      for (const binding of taken) held.set(binding, next());
      return () => { for (const binding of taken) held.delete(binding); };
    },
    isHeld: binding => held.has(binding),
    async end(bindings) {
      for (const binding of bindings) {
        // A directory nobody was told an ID for has none to end.
        if (!known.delete(binding)) continue;
        if (pending.size >= MAX_ENDED) { pendingFloor = next(); pending.clear(); }
        pending.set(binding, held.get(binding) ?? next());
      }
      tail = tail.then(flush).catch((error: unknown) => {
        console.warn("[app-os] ended installations not on disk", error instanceof Error ? error.name : "UnknownError");
      });
      await tail;
    },
  };
}
