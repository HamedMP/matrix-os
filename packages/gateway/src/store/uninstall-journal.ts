import { randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod/v4";
import { StoreSlugSchema } from "@matrix-os/contracts/store";
import { withOwnerFileMutation } from "../owner-file-mutations.js";
import { findTrashedApp, pathExists, restoreCapabilityGrant, retireCapabilityGrant } from "./community-installer.js";

/**
 * An uninstall is two changes: the app folder moves to Trash, and its grant entry leaves the
 * capability policy (retireCapabilityGrant). This journal is written before the first and removed
 * after the second, so a gateway that stops in between, or a retirement that fails, is finished
 * later instead of leaving a grant that holds one of the policy's 100 places for an app nobody
 * can uninstall again. One file per app: data/store-staging/uninstalls/<slug>.json.
 */
const JournalSchema = z.strictObject({
  slug: StoreSlugSchema,
  /** Before the move: the Trash entry of this uninstall was deleted at or after it. */
  startedAt: z.iso.datetime(),
  /** The uninstall wrote the app's install record itself (an app from before the Store kept records). */
  createdRecord: z.boolean(),
});
export type UninstallJournal = z.infer<typeof JournalSchema>;

const MAX_JOURNAL_BYTES = 1024;
const MAX_JOURNALS = 50;
const JOURNAL_FILE = /^([a-z][a-z0-9-]{0,47})\.json$/;
const JOURNAL_TMP = /^[a-z][a-z0-9-]{0,47}\.json\.[0-9a-f-]{36}\.tmp$/;
const journalDir = (homePath: string) => join(homePath, "data/store-staging/uninstalls");

/** Callers hold withOwnerFileMutation(homePath). */
export async function writeUninstallJournal(homePath: string, journal: UninstallJournal): Promise<void> {
  const dir = journalDir(homePath);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const path = join(dir, `${journal.slug}.json`);
  const tmp = `${path}.${randomUUID()}.tmp`;
  let renamed = false;
  try {
    await writeFile(tmp, JSON.stringify(JournalSchema.parse(journal)), { mode: 0o600, flag: "wx" });
    await rename(tmp, path);
    renamed = true;
  } finally {
    if (!renamed) await rm(tmp, { force: true });
  }
}

export async function removeUninstallJournal(homePath: string, slug: string): Promise<void> {
  await rm(join(journalDir(homePath), `${slug}.json`), { force: true });
}

/** At most 50. A file that is not a readable journal is `journal: null`; crash leftovers are removed. */
async function readUninstallJournals(homePath: string): Promise<{ slug: string; journal: UninstallJournal | null }[]> {
  const dir = journalDir(homePath);
  let names: string[];
  try { names = await readdir(dir); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
  const found: { slug: string; journal: UninstallJournal | null }[] = [];
  for (const name of names.sort()) {
    if (JOURNAL_TMP.test(name)) { await rm(join(dir, name), { force: true }); continue; }
    const slug = JOURNAL_FILE.exec(name)?.[1];
    if (!slug || found.length >= MAX_JOURNALS) continue;
    let journal: UninstallJournal | null = null;
    try {
      const info = await lstat(join(dir, name));
      if (info.isFile() && info.size <= MAX_JOURNAL_BYTES) {
        const parsed = JournalSchema.safeParse(JSON.parse(await readFile(join(dir, name), "utf8")));
        if (parsed.success && parsed.data.slug === slug) journal = parsed.data;
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      if (!(error instanceof SyntaxError)) throw error;
    }
    found.push({ slug, journal });
  }
  return found;
}

/**
 * Finishes the uninstalls a stop or a failed retirement left half done. For every journal, under
 * the owner-file lock:
 * - The app folder is there: the move never happened, or the owner has put the app back since.
 *   The app is installed and keeps its grant.
 * - The app is in Trash (the entry for apps/<slug> deleted since the journal was written): its
 *   grant is retired into the install record, bound to that entry, as the uninstall would have.
 * - Neither: the Trash was emptied. The app is gone for good, so its grant entry is removed and
 *   nothing is kept for an Undo that cannot happen.
 * A journal is removed once its app is consistent. A step that fails leaves it for the next
 * replay (`pending`): the next start, uninstall or Undo.
 */
export async function replayInterruptedUninstalls(homePath: string): Promise<{ retired: string[]; cleared: string[]; pending: string[] }> {
  const result = { retired: [] as string[], cleared: [] as string[], pending: [] as string[] };
  for (const { slug } of await readUninstallJournals(homePath)) {
    try {
      const outcome = await withOwnerFileMutation(homePath, async (): Promise<"retired" | "cleared"> => {
        // Read again under the lock: an uninstall that was running has finished or not started.
        const journal = (await readUninstallJournals(homePath)).find(entry => entry.slug === slug)?.journal;
        if (!journal || await pathExists(join(homePath, "apps", slug))) {
          await removeUninstallJournal(homePath, slug);
          return "cleared";
        }
        const trash = await findTrashedApp(homePath, slug, journal.startedAt);
        if (trash?.entryId) {
          if (!await retireCapabilityGrant(homePath, slug, { entryId: trash.entryId, createdRecord: journal.createdRecord })) console.warn("[store] grant not retired: no install record");
        } else {
          await restoreCapabilityGrant(homePath, slug, null);
        }
        await removeUninstallJournal(homePath, slug);
        return "retired";
      });
      result[outcome].push(slug);
    } catch (error) {
      console.warn("[store] interrupted uninstall not finished", error instanceof Error ? error.name : "UnknownError");
      result.pending.push(slug);
    }
  }
  return result;
}
