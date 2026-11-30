/** Numbered versions of factory and role files (spec 2730 "Factory file" rules). */
import { createHash } from "node:crypto";
import type { Selectable } from "kysely";
import { FACTORY_FILE_LIMITS, type FactoryFileKind, type FileVersionSummary } from "@matrix-os/contracts/factory";
import { FactoryStoreBase, storeError } from "./base.js";
import type { FileVersionTable } from "./schema.js";

export type FileVersionRow = Selectable<FileVersionTable> & { id: string };

/** Who saved a version: `user:<id>`, `chat:<chatId>` or `file` (a direct edit on disk). */
export type FileVersionAuthor = `user:${string}` | `chat:${string}` | "file";

export interface AppendFileVersionInput {
  content: string;
  message: string;
  author: FileVersionAuthor;
  /** Optimistic concurrency: the newest version the writer saw (null for "no version yet"). Omit to skip the check. */
  baseVersion?: number | null;
  /** Set by restore: the version whose content this repeats. */
  parentVersion?: number | null;
}

export function contentSha(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

export function toFileVersionSummary(row: FileVersionRow): FileVersionSummary {
  return {
    version: row.version, sha: row.sha, message: row.message, author: row.author,
    parentVersion: row.parent_version, createdAt: new Date(row.created_at).toISOString(),
  };
}

const TABLES = {
  factory: { table: "factory_definition_versions", id: "factory_id", maxBytes: FACTORY_FILE_LIMITS.factoryBytes },
  role: { table: "factory_role_versions", id: "role_id", maxBytes: FACTORY_FILE_LIMITS.roleBytes },
} as const;

export class FactoryFilesStore extends FactoryStoreBase {
  private select(kind: FactoryFileKind) {
    const meta = TABLES[kind];
    // Both tables share columns; the id column is aliased so callers see one row shape.
    return this.db.selectFrom(meta.table as "factory_definition_versions")
      .select(["version", "sha", "content", "message", "author", "parent_version", "created_at"])
      .select((eb) => eb.ref(meta.id as "factory_id").as("id"));
  }

  async latestFileVersion(kind: FactoryFileKind, id: string): Promise<FileVersionRow | undefined> {
    return this.select(kind).where(TABLES[kind].id as "factory_id", "=", id).orderBy("version", "desc").limit(1).executeTakeFirst();
  }

  async getFileVersion(kind: FactoryFileKind, id: string, version: number): Promise<FileVersionRow | undefined> {
    return this.select(kind).where(TABLES[kind].id as "factory_id", "=", id).where("version", "=", version).executeTakeFirst();
  }

  /** Newest first, at most 1000. */
  async listFileVersions(kind: FactoryFileKind, id: string): Promise<FileVersionRow[]> {
    return this.select(kind).where(TABLES[kind].id as "factory_id", "=", id).orderBy("version", "desc").limit(1000).execute();
  }

  /** The newest version of every file of a kind. */
  async listLatestFileVersions(kind: FactoryFileKind): Promise<FileVersionRow[]> {
    const meta = TABLES[kind];
    return this.select(kind)
      .distinctOn(meta.id as "factory_id")
      .orderBy(meta.id as "factory_id").orderBy("version", "desc")
      .limit(500).execute();
  }

  /**
   * Save the next version. Identical content to the newest version is not a new
   * version (returns it with `created: false`), so the file watcher never
   * re-versions a save the registry just wrote. Serialized per file.
   */
  async appendFileVersion(kind: FactoryFileKind, id: string, input: AppendFileVersionInput): Promise<{ row: FileVersionRow; created: boolean }> {
    const meta = TABLES[kind];
    if (Buffer.byteLength(input.content, "utf8") > meta.maxBytes) throw storeError("payload_too_large", 413);
    return this.tx(async (trx) => {
      await this.lockKey(trx, `${kind}:${id}`);
      const scoped = new FactoryFilesStore(trx, this.options);
      const latest = await scoped.latestFileVersion(kind, id);
      if (input.baseVersion !== undefined && (latest?.version ?? null) !== input.baseVersion) throw storeError("revision_conflict");
      const sha = contentSha(input.content);
      if (latest && latest.sha === sha && input.parentVersion === undefined) return { row: latest, created: false };
      const version = (latest?.version ?? 0) + 1;
      const row = {
        version, sha, content: input.content, message: input.message.slice(0, FACTORY_FILE_LIMITS.versionMessage), author: input.author,
        parent_version: input.parentVersion ?? latest?.version ?? null, created_at: this.now(),
      };
      await trx.insertInto(meta.table as "factory_definition_versions").values({ ...row, [meta.id]: id } as never).execute();
      return { row: { ...row, id }, created: true };
    });
  }
}
