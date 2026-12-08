import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod/v4";
import { StoreError, type StoreSignedArtifact } from "@matrix-os/contracts/store";
import { fileDelete, trashRestore } from "../trash.js";
import { verifySignedArtifact, type StoreKeyring } from "./artifact-verify.js";
import { installCommunityApp, installRecordPath, type InstallRecord } from "./community-installer.js";
import { listCommunityInstalls } from "./community-installs.js";
import type { StorePlatformClient } from "./platform-client.js";

const RecordSchema = z.object({ listingId: z.string(), versionId: z.string(), version: z.string(), capabilities: z.array(z.object({ id: z.string(), name: z.string(), optional: z.boolean(), actions: z.array(z.string()) })), files: z.record(z.string(), z.string()) });

export interface StoreUpdateInfo { slug: string; name: string; fromVersion: string; toVersion: string; edited: boolean; newAccess: string[] }

async function readRecord(homePath: string, slug: string): Promise<InstallRecord | null> {
  try { return RecordSchema.parse(JSON.parse(await readFile(installRecordPath(homePath, slug), "utf8"))); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    console.warn("[store] install record unreadable", error instanceof Error ? error.name : "UnknownError");
    return null;
  }
}

async function listFiles(dir: string, prefix = "", depth = 0, out: string[] = []): Promise<string[]> {
  if (depth > 16 || out.length > 2000) return out;
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) await listFiles(join(dir, entry.name), rel, depth + 1, out);
    else out.push(rel);
  }
  return out;
}

/**
 * R-MY-5: an app is "edited" when any recorded file (including matrix.json) changed or is missing,
 * or when the owner added a file. Edited apps are never overwritten.
 */
export async function isEdited(homePath: string, slug: string, record: InstallRecord): Promise<boolean> {
  const present = await listFiles(join(homePath, "apps", slug));
  if (present.some(path => !(path in record.files))) return true;
  for (const [path, sha] of Object.entries(record.files)) {
    try {
      const bytes = await readFile(join(homePath, "apps", slug, path));
      if (createHash("sha256").update(bytes).digest("hex") !== sha) return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return true;
      throw error;
    }
  }
  return false;
}

function newAccess(previous: InstallRecord["capabilities"], next: StoreSignedArtifact["capabilities"] | { id: string; actions: string[] }[]): string[] {
  const had = new Set(previous.flatMap(c => c.actions.map(a => `${c.id}.${a}`)));
  return next.flatMap(c => c.actions.map(a => `${c.id}.${a}`)).filter(x => !had.has(x));
}

/** Updates (R-MY-1, R-MY-5): compares each Store-installed community app with its live version. */
export function createStoreUpdates(options: { homePath: string; platform: StorePlatformClient | null; keyring: () => Promise<StoreKeyring> }) {
  return {
    async list(): Promise<StoreUpdateInfo[]> {
      if (!options.platform) return [];
      const updates: StoreUpdateInfo[] = [];
      for (const app of (await listCommunityInstalls(options.homePath)).slice(0, 50)) {
        const record = await readRecord(options.homePath, app.slug);
        if (!record) continue;
        let listing;
        try { listing = await options.platform.listing(app.listingId); }
        catch (error) { if (error instanceof StoreError) continue; throw error; }
        if (!listing || listing.version === record.version) continue;
        updates.push({
          slug: app.slug, name: app.name, fromVersion: record.version, toVersion: listing.version,
          edited: await isEdited(options.homePath, app.slug, record),
          newAccess: newAccess(record.capabilities, listing.worksWith.map(w => ({ id: w.id, actions: w.actions }))),
        });
      }
      return updates;
    },
    /** Installs the live version. Permission growth needs `allowNewAccess`; an edited app is refused. */
    async update(slug: string, allowNewAccess: boolean, expectedVersion?: string): Promise<{ version: string }> {
      if (!options.platform?.artifact) throw new StoreError("unavailable");
      const record = await readRecord(options.homePath, slug);
      if (!record) throw new StoreError("not_found");
      if (await isEdited(options.homePath, slug, record)) throw new StoreError("conflict");
      const signed = await options.platform.artifact(record.listingId);
      if (signed.versionId === record.versionId) return { version: record.version };
      const added = newAccess(record.capabilities, signed.capabilities);
      // A release other than the one the owner reviewed asks again (the page refreshes what it shows).
      if (expectedVersion && signed.version !== expectedVersion) throw new StoreError("approval_required");
      if (added.length > 0 && !allowNewAccess) throw new StoreError("approval_required");
      const { files, manifest } = verifySignedArtifact(signed, await options.keyring());
      await installCommunityApp({
        homePath: options.homePath, signed: { ...signed, slug }, files, manifest, skipped: [], jobId: `update-${slug}-${Date.now()}`,
        replaceExisting: async () => {
          // Re-checked under the write lock: an edit saved while the download ran is never replaced.
          if (await isEdited(options.homePath, slug, record)) throw new StoreError("conflict");
          const moved = await fileDelete(options.homePath, `apps/${slug}`, { withUndo: true });
          if (!moved.ok || !moved.trashPath || !moved.entryId) throw new StoreError("conflict");
          const { trashPath, entryId } = moved;
          return async () => {
            const restored = await trashRestore(options.homePath, trashPath, entryId);
            if (!restored.ok) console.warn("[store] previous app could not be restored from Trash");
          };
        },
      });
      return { version: signed.version };
    },
  };
}
