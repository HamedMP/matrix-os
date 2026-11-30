/**
 * Factory and role files with numbered versions (spec 2730 "Factory file",
 * "Role templates"). Files live at `~/agents/factories/<id>.yaml` and
 * `~/agents/roles/<id>.md`; every valid change (registry save, restore, or a
 * direct edit on disk, recorded with author `file`) becomes the next version in
 * the owner database. An invalid file is reported with issue paths while the
 * last valid version keeps serving. Shipped roles serve until an owner file exists.
 */
import { randomBytes } from "node:crypto";
import { lstat, mkdir, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  FACTORY_FILE_LIMITS, FactorySlugSchema,
  type FactoryDefinition, type FactoryFileKind, type FactoryFileSummary, type FactoryIssue, type FileVersionSummary, type RoleTemplate,
} from "@matrix-os/contracts/factory";
import { resolveWithinHome } from "../../path-security.js";
import { contentSha, toFileVersionSummary, type FileVersionAuthor, type FileVersionRow } from "../store/repository.js";
import type { FactoryRepository } from "../store/repository.js";
import { diffLines } from "./diff.js";
import { parseFactoryFile, parseRoleFile } from "./parse.js";

/** The slice of the store the registry needs. */
export type FactoryFileVersionStore = Pick<FactoryRepository,
  "latestFileVersion" | "getFileVersion" | "listFileVersions" | "listLatestFileVersions" | "appendFileVersion">;

export interface ServedFactory {
  id: string;
  version: number;
  content: string;
  definition: FactoryDefinition;
}

export interface ServedRole {
  id: string;
  version: number;
  content: string;
  role: RoleTemplate;
}

export interface FactoryFileDetailView {
  summary: FactoryFileSummary;
  content: string;
  invalidContent: string | null;
}

export type FactorySaveResult =
  | { ok: true; version: number; created: boolean; summary: FactoryFileSummary }
  | { ok: false; issues: FactoryIssue[]; code?: "revision_conflict" | "version_not_found" };

export interface SaveOptions {
  message: string;
  author: FileVersionAuthor;
  /** The version the editor started from; a newer saved version fails `revision_conflict`. */
  baseVersion?: number | null;
}

export interface FactoryRegistry {
  getFactory(id: string, version?: number): Promise<ServedFactory | null>;
  listFactories(): Promise<FactoryFileSummary[]>;
  getRole(id: string, version?: number): Promise<ServedRole | null>;
  listRoles(): Promise<FactoryFileSummary[]>;
  detail(kind: FactoryFileKind, id: string): Promise<FactoryFileDetailView | null>;
  /** Validate without saving (the designer's `factory_propose`). */
  check(kind: FactoryFileKind, id: string, content: string): Promise<{ ok: boolean; issues: FactoryIssue[] }>;
  saveFactory(id: string, content: string, options: SaveOptions): Promise<FactorySaveResult>;
  saveRole(id: string, content: string, options: SaveOptions): Promise<FactorySaveResult>;
  /** Save an old version's content as the newest version; history is never rewritten. */
  /** `baseVersion` makes the restore fail `revision_conflict`, under the file lock, when a newer version was saved since. */
  restore(kind: FactoryFileKind, id: string, version: number, author: FileVersionAuthor, message?: string, options?: { baseVersion?: number | null }): Promise<FactorySaveResult>;
  history(kind: FactoryFileKind, id: string): Promise<FileVersionSummary[]>;
  diff(kind: FactoryFileKind, id: string, a: number, b: number): Promise<string | null>;
  /** Pick up direct edits on disk (also done lazily by get and list). */
  refresh(): Promise<void>;
}

export interface FactoryRegistryOptions {
  homePath: string;
  store: FactoryFileVersionStore;
  /** Shipped role templates (`home/agents/roles` in the app bundle); omitted means none. */
  shippedRolesDir?: string;
  log?: (message: string) => void;
}

const DIRS: Record<FactoryFileKind, { dir: string; ext: string; max: number }> = {
  factory: { dir: "agents/factories", ext: ".yaml", max: FACTORY_FILE_LIMITS.factoryBytes },
  role: { dir: "agents/roles", ext: ".md", max: FACTORY_FILE_LIMITS.roleBytes },
};
const SHIPPED_MESSAGE = "Shipped role";
const MAX_TRACKED = 1000;

interface InvalidState { sha: string; content: string; issues: FactoryIssue[] }

function isMissing(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && (error as { code?: unknown }).code === "ENOENT");
}

export function createFactoryRegistry(options: FactoryRegistryOptions): FactoryRegistry {
  const { store } = options;
  const log = options.log ?? ((message: string) => console.warn(`[factory-files] ${message}`));
  const invalid = new Map<string, InvalidState>();
  const stats = new Map<string, { mtimeMs: number; size: number }>();
  const locks = new Map<string, Promise<unknown>>();

  function remember<V>(map: Map<string, V>, key: string, value: V): void {
    map.delete(key);
    map.set(key, value);
    while (map.size > MAX_TRACKED) map.delete(map.keys().next().value!);
  }

  /** Serialize work on one file so a save and a disk refresh never interleave. */
  function withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const previous = locks.get(key) ?? Promise.resolve();
    const next = previous.then(fn, fn);
    const tail = next.then(() => undefined, () => undefined);
    locks.set(key, tail);
    void tail.then(() => { if (locks.get(key) === tail) locks.delete(key); });
    return next;
  }

  function ownerPath(kind: FactoryFileKind, id: string): string {
    const path = resolveWithinHome(options.homePath, `${DIRS[kind].dir}/${FactorySlugSchema.parse(id)}${DIRS[kind].ext}`);
    if (!path) throw new Error("Factory file path escaped the home directory");
    return path;
  }

  /**
   * Read a regular file (never a symlink) within the size limit; null when absent.
   * `unchanged` compares against stats cached by `markSynced`, which callers run only after the content is recorded.
   */
  async function readBounded(path: string, max: number, cacheKey?: string): Promise<{ content: string; unchanged: boolean; markSynced: () => void } | { tooLarge: true } | null> {
    let info;
    try {
      info = await lstat(path);
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
    if (!info.isFile()) return null;
    if (info.size > max) return { tooLarge: true };
    const previous = cacheKey ? stats.get(cacheKey) : undefined;
    const unchanged = Boolean(previous && previous.mtimeMs === info.mtimeMs && previous.size === info.size);
    const markSynced = () => { if (cacheKey) remember(stats, cacheKey, { mtimeMs: info.mtimeMs, size: info.size }); };
    return { content: await readFile(path, "utf8"), unchanged, markSynced };
  }

  async function listIds(dir: string, ext: string): Promise<string[]> {
    let names: string[];
    try {
      names = await readdir(dir);
    } catch (error) {
      if (isMissing(error)) return [];
      throw error;
    }
    return names.filter((name) => name.endsWith(ext)).map((name) => name.slice(0, -ext.length))
      .filter((id) => FactorySlugSchema.safeParse(id).success).slice(0, 500);
  }

  /** Latest valid roles, after picking up shipped roles and role edits on disk. */
  async function validRoles(): Promise<Map<string, RoleTemplate>> {
    await refreshKind("role");
    const roles = new Map<string, RoleTemplate>();
    for (const row of await store.listLatestFileVersions("role")) {
      const parsed = parseRoleFile(row.content, { expectedId: row.id });
      if (parsed.ok) roles.set(row.id, parsed.value);
    }
    return roles;
  }

  async function validate(kind: FactoryFileKind, id: string, content: string): Promise<{ ok: boolean; issues: FactoryIssue[] }> {
    const result = kind === "factory"
      ? parseFactoryFile(content, { expectedId: id, roles: await validRoles() })
      : parseRoleFile(content, { expectedId: id });
    return result.ok ? { ok: true, issues: [] } : { ok: false, issues: result.issues };
  }

  /** Record a disk edit as a version, or remember why it is invalid. Caller holds the file lock. */
  async function syncContent(kind: FactoryFileKind, id: string, content: string, message: string): Promise<void> {
    const key = `${kind}:${id}`;
    const latest = await store.latestFileVersion(kind, id);
    const sha = contentSha(content);
    if (latest?.sha === sha) {
      invalid.delete(key);
      return;
    }
    const known = invalid.get(key)?.sha === sha;
    // A factory's check depends on the roles, so a known-invalid factory is checked again.
    if (known && kind === "role") return;
    const checked = await validate(kind, id, content);
    if (!checked.ok) {
      remember(invalid, key, { sha, content, issues: checked.issues });
      if (!known) log(`${kind} ${id} on disk is invalid; serving the last valid version`);
      return;
    }
    invalid.delete(key);
    await store.appendFileVersion(kind, id, { content, message, author: "file" });
  }

  async function refreshOne(kind: FactoryFileKind, id: string): Promise<void> {
    await withLock(`${kind}:${id}`, async () => {
      const key = `${kind}:${id}`;
      const read = await readBounded(ownerPath(kind, id), DIRS[kind].max, key);
      if (read && "tooLarge" in read) {
        remember(invalid, key, { sha: "", content: "", issues: [{ code: "invalid_schema", path: [], message: "The file is too large" }] });
        return;
      }
      if (read) {
        if (!read.unchanged || invalid.has(key) || !(await store.latestFileVersion(kind, id))) await syncContent(kind, id, read.content, "Edited on disk");
        read.markSynced();
        return;
      }
      invalid.delete(key);
      if (kind === "role" && options.shippedRolesDir) {
        const shipped = await readBounded(join(options.shippedRolesDir, `${id}.md`), DIRS.role.max);
        if (!shipped || "tooLarge" in shipped) return;
        const latest = await store.latestFileVersion("role", id);
        // Shipped content tracks releases only while the owner never saved their own version.
        if (!latest || (latest.author === "file" && latest.message.startsWith(SHIPPED_MESSAGE))) {
          await syncContent("role", id, shipped.content, latest ? `${SHIPPED_MESSAGE} updated` : SHIPPED_MESSAGE);
        }
      }
    });
  }

  async function knownIds(kind: FactoryFileKind): Promise<string[]> {
    const ids = new Set(await listIds(join(options.homePath, DIRS[kind].dir), DIRS[kind].ext));
    if (kind === "role" && options.shippedRolesDir) for (const id of await listIds(options.shippedRolesDir, ".md")) ids.add(id);
    for (const row of await store.listLatestFileVersions(kind)) ids.add(row.id);
    return [...ids].sort();
  }

  async function refreshKind(kind: FactoryFileKind): Promise<string[]> {
    const ids = await knownIds(kind);
    for (const id of ids) await refreshOne(kind, id);
    return ids;
  }

  async function hasOwnerFile(kind: FactoryFileKind, id: string): Promise<boolean> {
    try {
      return (await lstat(ownerPath(kind, id))).isFile();
    } catch (error) {
      if (isMissing(error)) return false;
      throw error;
    }
  }

  async function summary(kind: FactoryFileKind, id: string, latest?: FileVersionRow): Promise<FactoryFileSummary> {
    const row = latest ?? (await store.latestFileVersion(kind, id));
    const bad = invalid.get(`${kind}:${id}`);
    let name = id;
    if (row) {
      const parsed = kind === "factory" ? parseFactoryFile(row.content) : parseRoleFile(row.content);
      if (parsed.ok) name = "name" in parsed.value ? parsed.value.name : id;
    }
    return {
      kind, id, name, version: row?.version ?? null, valid: !bad, issues: bad?.issues ?? [],
      origin: kind === "role" && !(await hasOwnerFile(kind, id)) ? "shipped" : "owner",
      updatedAt: row ? new Date(row.created_at).toISOString() : null,
    };
  }

  async function writeOwnerFile(kind: FactoryFileKind, id: string, content: string): Promise<void> {
    const path = ownerPath(kind, id);
    await mkdir(join(options.homePath, DIRS[kind].dir), { recursive: true });
    const temp = `${path}.tmp-${randomBytes(6).toString("hex")}`;
    try {
      await writeFile(temp, content, { encoding: "utf8", flag: "wx" });
      await rename(temp, path);
    } catch (error) {
      await rm(temp, { force: true });
      throw error;
    }
  }

  /**
   * Save: validate, write the file (atomic rename), then record the version.
   * If recording fails after the write, the next refresh records the content as a disk edit.
   */
  async function save(kind: FactoryFileKind, id: string, content: string, opts: SaveOptions, parentVersion?: number): Promise<FactorySaveResult> {
    if (!FactorySlugSchema.safeParse(id).success) return { ok: false, issues: [{ code: "invalid_schema", path: ["id"], message: "Invalid id" }] };
    return withLock(`${kind}:${id}`, async () => {
      const checked = await validate(kind, id, content);
      if (!checked.ok) return { ok: false, issues: checked.issues };
      // A disk edit made after the editor opened becomes its own version first, so the base check sees it.
      const disk = await readBounded(ownerPath(kind, id), DIRS[kind].max, `${kind}:${id}`);
      if (disk && "content" in disk) {
        await syncContent(kind, id, disk.content, "Edited on disk");
        disk.markSynced();
      }
      const latest = await store.latestFileVersion(kind, id);
      if (opts.baseVersion !== undefined && (latest?.version ?? null) !== opts.baseVersion) {
        return { ok: false, issues: [], code: "revision_conflict" };
      }
      await writeOwnerFile(kind, id, content);
      const { row, created } = await store.appendFileVersion(kind, id, {
        content, message: opts.message, author: opts.author, ...(parentVersion !== undefined ? { parentVersion } : {}),
      });
      invalid.delete(`${kind}:${id}`);
      return { ok: true, version: row.version, created, summary: await summary(kind, id, row) };
    });
  }

  async function served(kind: FactoryFileKind, id: string, version?: number): Promise<FileVersionRow | undefined> {
    if (!FactorySlugSchema.safeParse(id).success) return undefined;
    if (version === undefined) await refreshOne(kind, id);
    return version === undefined ? store.latestFileVersion(kind, id) : store.getFileVersion(kind, id, version);
  }

  return {
    async getFactory(id, version) {
      const row = await served("factory", id, version);
      if (!row) return null;
      const parsed = parseFactoryFile(row.content, { expectedId: id });
      return parsed.ok ? { id, version: row.version, content: row.content, definition: parsed.value } : null;
    },
    async getRole(id, version) {
      const row = await served("role", id, version);
      if (!row) return null;
      const parsed = parseRoleFile(row.content, { expectedId: id });
      return parsed.ok ? { id, version: row.version, content: row.content, role: parsed.value } : null;
    },
    async listFactories() {
      return Promise.all((await refreshKind("factory")).map((id) => summary("factory", id)));
    },
    async listRoles() {
      return Promise.all((await refreshKind("role")).map((id) => summary("role", id)));
    },
    async detail(kind, id) {
      if (!FactorySlugSchema.safeParse(id).success) return null;
      await refreshOne(kind, id);
      const row = await store.latestFileVersion(kind, id);
      const bad = invalid.get(`${kind}:${id}`);
      if (!row && !bad) return null;
      return { summary: await summary(kind, id, row), content: row?.content ?? "", invalidContent: bad?.content || null };
    },
    check: validate,
    saveFactory: (id, content, opts) => save("factory", id, content, opts),
    saveRole: (id, content, opts) => save("role", id, content, opts),
    async restore(kind, id, version, author, message, options) {
      const row = FactorySlugSchema.safeParse(id).success ? await store.getFileVersion(kind, id, version) : undefined;
      if (!row) return { ok: false, issues: [], code: "version_not_found" };
      const base = options?.baseVersion !== undefined ? { baseVersion: options.baseVersion } : {};
      return save(kind, id, row.content, { message: message ?? `Restore v${version}`, author, ...base }, version);
    },
    async history(kind, id) {
      if (!FactorySlugSchema.safeParse(id).success) return [];
      return (await store.listFileVersions(kind, id)).map(toFileVersionSummary);
    },
    async diff(kind, id, a, b) {
      if (!FactorySlugSchema.safeParse(id).success) return null;
      const [left, right] = await Promise.all([store.getFileVersion(kind, id, a), store.getFileVersion(kind, id, b)]);
      if (!left || !right) return null;
      return diffLines(left.content, right.content, { a: `${id} v${a}`, b: `${id} v${b}` });
    },
    async refresh() {
      await refreshKind("role");
      await refreshKind("factory");
    },
  };
}
