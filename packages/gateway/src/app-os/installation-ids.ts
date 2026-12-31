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
  /** Approvals from before this do not count in any directory. It rises when an ending that one may need cannot be kept. */
  approvalFloor: Generation.optional(),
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
  /** The last ending in this directory, or of every approval, or 0. An approval from before it does not count, also after a restart. */
  endedAt(binding: string): Promise<number>;
  /** Every installation that may have an ID in use. */
  known(): Promise<InstallationRef[]>;
  /**
   * Makes questions about these directories wait while an app is being put in
   * place in one, so that no answer is about an outcome that is still open. Take
   * it only for the moment of the change, and call `end` before the returned release.
   */
  hold(bindings: string[]): () => void;
  isHeld(binding: string): boolean;
  /** Settles once nothing holds the directory. */
  settled(binding: string): Promise<void>;
  /** The IDs of these directories end now, and on disk when this settles, after the approvals queued in the same turn. Never rejects. */
  end(bindings: string[]): Promise<void>;
}

/**
 * `approvalsWritten` settles once the changes to approvals that are queued now are on disk, or failed.
 * `approved` tells whether the approvals file may name a directory. Those endings go last when there are too
 * many, since they refuse approvals that are still in the file. One that has to go ends every earlier approval.
 */
export function createInstallationIds(
  homePath: string, approvalsWritten: () => Promise<void> = async () => {}, approved: (binding: string) => boolean = () => false,
): InstallationIds {
  const path = join(homePath, APP_OS_INSTALLATIONS_FILE);
  /** By binding, least recently used first. */
  const known = new Map<string, InstallationRef>();
  /** One for each app being put in place: home sync does that one at a time. */
  const holds = new Set<{ bindings: string[]; done: Promise<void> }>();
  /** Ended, and not on disk yet. Null until a read of the record has shown which generation is new. */
  const pending = new Map<string, number | null>();
  let pendingFloor: number | null = 0;
  let pendingApprovalFloor: number | null = 0;
  let newest = 0;
  /** Counts completed writes, each of which moves entries from `pending` to the file. */
  let flushes = 0;
  let tail: Promise<void> = Promise.resolve();
  let primed: Promise<void> | null = null;

  async function read(): Promise<InstallationsFile> {
    const file = await readAuthorityFile(path, MAX_FILE_BYTES, value => InstallationsFileSchema.safeParse(value).data)
      ?? { version: 1 as const, floor: 0, ended: [] };
    newest = Math.max(newest, file.floor, file.approvalFloor ?? 0, ...file.ended.map(entry => entry.generation));
    pendingFloor ??= next();
    pendingApprovalFloor ??= next();
    for (const [binding, generation] of pending) if (generation === null) pending.set(binding, next());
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
    const file = await read();
    const entries = [...pending].flatMap(([binding, generation]) => generation === null ? [] : [{ binding, generation }]);
    const floor = pendingFloor ?? 0;
    const lost = pendingApprovalFloor ?? 0;
    // After a restart only the files count, and a new ID must not find the old approvals there.
    await approvalsWritten();
    if (entries.length === 0 && floor <= file.floor && lost <= (file.approvalFloor ?? 0)) return;
    const all = [...file.ended.filter(entry => !entries.some(({ binding }) => binding === entry.binding)), ...entries];
    // An entry that has to go raises the floor. That renews the IDs of apps without an entry, and revives none.
    const dropped = all.length > MAX_ENDED ? all.filter(entry => !approved(entry.binding)).slice(0, all.length - MAX_ENDED / 2) : [];
    const needed = all.filter(entry => !dropped.includes(entry)).slice(0, Math.max(0, all.length - dropped.length - MAX_ENDED));
    const approvalFloor = Math.max(file.approvalFloor ?? 0, lost, ...needed.map(entry => entry.generation));
    dropped.push(...needed);
    await atomicWriteJson(path, {
      version: 1, floor: Math.max(file.floor, floor, ...dropped.map(entry => entry.generation)),
      ...(approvalFloor > 0 ? { approvalFloor } : {}), ended: all.filter(entry => !dropped.includes(entry)),
    } satisfies InstallationsFile);
    flushes++;
    for (const { binding, generation } of entries) if (pending.get(binding) === generation) pending.delete(binding);
  }

  const isHeld = (binding: string) => [...holds].some(hold => hold.bindings.includes(binding));
  async function settled(binding: string): Promise<void> {
    while (isHeld(binding)) await Promise.all([...holds].map(hold => hold.done));
  }

  async function generations(binding: string): Promise<{ own: number; floor: number }> {
    let file: InstallationsFile;
    let seen: number;
    // A write that completed during the read moved entries out of `pending` and into a newer file than this one.
    // An ending that came after the read has no generation yet.
    do {
      await settled(binding);
      seen = flushes;
      file = await read();
    } while (seen !== flushes || isHeld(binding) || pendingFloor === null || pendingApprovalFloor === null || pending.get(binding) === null);
    return {
      own: Math.max(pending.get(binding) ?? 0, file.approvalFloor ?? 0, pendingApprovalFloor, file.ended.find(entry => entry.binding === binding)?.generation ?? 0),
      floor: Math.max(file.floor, pendingFloor),
    };
  }

  return {
    async idOf({ identity, binding }) {
      const { own, floor } = await generations(binding);
      const generation = Math.max(own, floor);
      note({ app: identity, binding });
      return createHash("sha256").update(`${identity}\0${binding}${generation === 0 ? "" : `\0${generation}`}`).digest("hex");
    },
    endedAt: async binding => (await generations(binding)).own,
    async known() {
      await prime();
      return [...known.values()];
    },
    hold(bindings) {
      let release = () => {};
      const hold = { bindings, done: new Promise<void>(resolve => { release = resolve; }) };
      holds.add(hold);
      return () => { holds.delete(hold); release(); };
    },
    isHeld,
    settled,
    async end(bindings) {
      for (const binding of bindings) {
        // Also one this process never named: an ID from before its start may still be in use.
        known.delete(binding);
        if (pending.size >= MAX_ENDED) {
          pendingFloor = null;
          for (const other of [...pending.keys()]) if (!approved(other)) pending.delete(other);
          if (pending.size >= MAX_ENDED) {
            // The floor alone renews this directory's ID.
            if (!approved(binding)) continue;
            pendingApprovalFloor = null;
            pending.clear();
          }
        }
        pending.set(binding, null);
      }
      tail = tail.then(flush).catch((error: unknown) => {
        console.warn("[app-os] ended installations not on disk", error instanceof Error ? error.name : "UnknownError");
      });
      await tail;
    },
  };
}
