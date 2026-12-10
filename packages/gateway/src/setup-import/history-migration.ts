import { createHash, randomUUID } from "node:crypto";
import { open, realpath, rename, unlink } from "node:fs/promises";
import { dirname, isAbsolute, join, resolve } from "node:path";
import type { Kysely } from "kysely";
import { ImportSourceSchema } from "@matrix-os/contracts/setup-import";
import { MAX_FILE_BYTES, readHistoryFile } from "./history-file.js";
import { redactLegacyImportTranscript } from "./redaction.js";
import type { SetupImportDatabase } from "./store.js";

const PAGE_SIZE = 200;
const DIGEST = /^[a-f0-9]{64}$/;

interface LedgerEntry {
  source: string;
  content_sha256: string;
  target_path: string;
}

type Mode = "dry-run" | "apply";
type SkipReason = "unsafePath" | "missing" | "modified" | "unreadable";
type Candidate = { bytes: Buffer; path: string } | { skip: SkipReason };

function fileError(error: unknown): SkipReason {
  const code = (error as NodeJS.ErrnoException).code;
  if (code === "ELOOP" || code === "ENOTDIR") return "unsafePath";
  return code === "ENOENT" ? "missing" : "unreadable";
}

async function readLegacyCopy(home: string, canonicalHome: string, row: LedgerEntry): Promise<Candidate> {
  const source = ImportSourceSchema.safeParse(row.source);
  if (!source.success || !DIGEST.test(row.content_sha256)) return { skip: "unsafePath" };
  const path = join(home, "history", source.data, `${row.content_sha256}.jsonl`);
  if (row.target_path !== path) return { skip: "unsafePath" };
  try {
    if (await realpath(dirname(path)) !== join(canonicalHome, "history", source.data)) return { skip: "unsafePath" };
    const bytes = await readHistoryFile(path, MAX_FILE_BYTES);
    if (!bytes) return { skip: "unreadable" };
    // A pre-guard import copied the raw source verbatim. Keep newer and owner-edited bytes intact.
    if (createHash("sha256").update(bytes).digest("hex") !== row.content_sha256) return { skip: "modified" };
    return { bytes, path };
  } catch (error: unknown) {
    return { skip: fileError(error) };
  }
}

/** Use only on a quiesced owner runtime. Recheck the target before replacing its directory entry. */
async function replaceLegacyCopy(home: string, canonicalHome: string, row: LedgerEntry, path: string, bytes: Buffer): Promise<SkipReason | null> {
  const pending = `${path}.${randomUUID()}.tmp`;
  let file;
  try {
    file = await open(pending, "wx", 0o600);
  } catch (error: unknown) {
    return fileError(error);
  }
  try {
    try {
      await file.writeFile(bytes);
    } finally {
      await file.close();
    }
    const latest = await readLegacyCopy(home, canonicalHome, row);
    if ("skip" in latest) return latest.skip;
    await rename(pending, path);
    return null;
  } catch (error: unknown) {
    return fileError(error);
  } finally {
    await removeStagingFile(pending);
  }
}

async function removeStagingFile(path: string): Promise<void> {
  try {
    await unlink(path);
  } catch (error: unknown) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") console.warn("[setup-import] migration staging cleanup failed", code ?? "unknown");
  }
}

export async function migrateLegacySetupImport(
  db: Kysely<SetupImportDatabase>,
  { matrixHome, ownerId, mode }: { matrixHome: string; ownerId: string; mode: Mode },
) {
  if (!isAbsolute(matrixHome) || !ownerId || ownerId.length > 256) throw new Error("An absolute Matrix home and owner ID are required");
  const home = resolve(matrixHome);
  const canonicalHome = await realpath(home);
  const report = {
    mode, examined: 0, wouldRewrite: 0, rewritten: 0, unchanged: 0,
    skipped: { unsafePath: 0, missing: 0, modified: 0, unreadable: 0 }, bytesBefore: 0, bytesAfter: 0,
  };
  const query = db.selectFrom("setup_import_files").select(["source", "content_sha256", "target_path"])
    .where("owner_id", "=", ownerId).where("undone_at", "is", null).orderBy("source").orderBy("content_sha256").limit(PAGE_SIZE);
  let after: LedgerEntry | undefined;
  for (;;) {
    const cursor = after;
    const page = await (cursor ? query.where((eb) => eb.or([
      eb("source", ">", cursor.source),
      eb.and([eb("source", "=", cursor.source), eb("content_sha256", ">", cursor.content_sha256)]),
    ])) : query).execute();

    for (const row of page) {
      report.examined += 1;
      const current = await readLegacyCopy(home, canonicalHome, row);
      if ("skip" in current) {
        report.skipped[current.skip] += 1;
        continue;
      }
      let sanitized: Buffer;
      try {
        sanitized = redactLegacyImportTranscript(current.bytes);
      } catch (error: unknown) {
        console.warn("[setup-import] migration could not read transcript", error instanceof Error ? error.name : "unknown");
        report.skipped.unreadable += 1;
        continue;
      }
      if (sanitized.equals(current.bytes)) {
        report.unchanged += 1;
        continue;
      }
      if (sanitized.length > MAX_FILE_BYTES) {
        report.skipped.unreadable += 1;
        continue;
      }
      if (mode === "apply") {
        const skip = await replaceLegacyCopy(home, canonicalHome, row, current.path, sanitized);
        if (skip) {
          report.skipped[skip] += 1;
          continue;
        }
        report.rewritten += 1;
      } else {
        report.wouldRewrite += 1;
      }
      report.bytesBefore += current.bytes.length;
      report.bytesAfter += sanitized.length;
    }
    if (page.length < PAGE_SIZE) return report;
    after = page.at(-1);
  }
}
