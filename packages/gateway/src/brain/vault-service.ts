import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readdir, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  BRAIN_NOTE_MAX_BYTES, BRAIN_TREE_PAGE_MAX, BRAIN_UNDO_WINDOW_MS, BRAIN_VAULT_DIR, BRAIN_VAULT_FOLDERS,
  type BrainDeleteNoteResult, type BrainNote, type BrainTreeEntry, type BrainTreePage, type BrainWriteNoteRequest,
  type BrainWriteNoteResult,
} from "@matrix-os/contracts/brain";
import { withOwnerFileMutation, withOwnerFilePublishLock } from "../owner-file-mutations.js";
import { fileDelete, trashList, trashRestore } from "../trash.js";
import { rewriteTrashedBrainNote } from "./trashed-notes.js";
import { BrainNotePathSchema } from "@matrix-os/contracts/brain";
import { BrainError } from "./errors.js";
import {
  assertInsideVault, BRAIN_TEMP_NAME, createVaultTemp, readVaultFile, resolveVaultPath, toVaultPath, vaultRoot,
  type InsideVaultCheck,
} from "./path-policy.js";

export const BRAIN_MAX_VAULT_FILES = 50_000;
const TEMP_MAX_AGE_MS = 10 * 60_000;
const SCAN_BATCH = 200;

export const BRAIN_TEMPLATES: Readonly<Record<string, string>> = {
  "Templates/Daily.md": "# {{date}}\n\n## Notes\n\n## Captured today\n",
  "Templates/Person.md": "# {{name}}\n\n- Relation:\n- Birthday:\n\n## Notes\n",
};

export function noteEtag(content: string | Buffer): string {
  return createHash("sha256").update(content).digest("hex").slice(0, 32);
}

export class BrainNoteConflict extends BrainError {
  constructor(readonly current: BrainNote | null) {
    super("conflict");
  }
}

function errorCode(error: unknown): string | undefined {
  return error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : undefined;
}

export interface VaultChange {
  path: string;
  change: "created" | "updated" | "deleted" | "restored";
  etag: string | null;
}

/** Index hooks, awaited in the write path so an API edit is searchable when the save returns. */
export interface VaultIndexHooks {
  afterWrite(path: string, content: string, etag: string, modifiedAt: Date): Promise<void>;
  afterRemove(path: string): Promise<void>;
}

export interface VaultServiceOptions {
  homePath: string;
  now?: () => Date;
  onChange?: (change: VaultChange) => void;
  hooks?: VaultIndexHooks;
  trackMove?: (from: string, to: string) => Promise<void>;
  /** Tests replace the inside-the-vault check to drive a folder swap between two steps of a save. */
  checkInsideVault?: InsideVaultCheck;
}

/** The `~/brain` vault: Markdown files the owner owns. Saves are atomic and etag-checked. */
export class VaultService {
  private readonly homePath: string;
  private readonly root: string;
  private readonly now: () => Date;
  private readonly onChange: (change: VaultChange) => void;
  private hooks: VaultIndexHooks | null;
  private readonly inside: InsideVaultCheck;
  private readonly trackMove?: VaultServiceOptions["trackMove"];

  constructor(options: VaultServiceOptions) {
    this.inside = options.checkInsideVault ?? assertInsideVault;
    this.homePath = options.homePath;
    this.root = vaultRoot(options.homePath);
    this.now = options.now ?? (() => new Date());
    this.onChange = options.onChange ?? (() => undefined);
    this.trackMove = options.trackMove;
    this.hooks = options.hooks ?? null;
  }

  setHooks(hooks: VaultIndexHooks): void {
    this.hooks = hooks;
  }

  /** A failed index update never fails the save: the watcher and boot reconcile repair the index. */
  private async runHook(operation: () => Promise<void> | undefined): Promise<void> {
    try {
      await operation();
    } catch (error: unknown) {
      console.warn("[brain] index update failed:", error instanceof Error ? error.name : typeof error);
    }
  }

  /** True when `~/brain` exists as a real directory. */
  async isInitialized(): Promise<boolean> {
    try {
      const info = await lstat(this.root);
      return info.isDirectory() && !info.isSymbolicLink();
    } catch (error: unknown) {
      if (errorCode(error) === "ENOENT") return false;
      throw error;
    }
  }

  /** Creates the vault lazily. Folders are created if missing; templates never overwrite (`wx`). */
  async ensureVault(): Promise<void> {
    try {
      const info = await lstat(this.root);
      if (info.isSymbolicLink() || !info.isDirectory()) throw new BrainError("unavailable");
    } catch (error: unknown) {
      if (errorCode(error) !== "ENOENT") throw error;
      await mkdir(this.root, { recursive: true, mode: 0o700 });
    }
    for (const folder of BRAIN_VAULT_FOLDERS) {
      await mkdir(await resolveVaultPath(this.homePath, folder, "folder"), { recursive: true });
    }
    for (const [path, content] of Object.entries(BRAIN_TEMPLATES)) {
      try {
        await writeFile(await resolveVaultPath(this.homePath, path, "note"), content, { flag: "wx" });
        await this.runHook(() => this.hooks?.afterWrite(path, content, noteEtag(content), this.now()));
      } catch (error: unknown) {
        if (errorCode(error) !== "EEXIST") throw error;
      }
    }
  }

  async read(path: string): Promise<BrainNote> {
    const absolute = await resolveVaultPath(this.homePath, path, "note");
    const note = await this.readAbsolute(path, absolute);
    if (!note) throw new BrainError("not_found");
    return note;
  }

  private async readAbsolute(path: string, absolute: string): Promise<BrainNote | null> {
    // One no-follow handle for the type check, the size check and a read bounded by the note cap.
    const file = await readVaultFile(this.homePath, absolute, BRAIN_NOTE_MAX_BYTES, this.inside);
    if (!file) return null;
    if (!file.bytes) throw new BrainError("too_large");
    return { path, content: file.bytes.toString("utf8"), etag: noteEtag(file.bytes), updatedAt: file.info.mtime.toISOString() };
  }

  /**
   * Optimistic save. The new bytes go to a temp file in the same folder and are fsynced first; the
   * owner lock then covers only the etag check and the rename, so a crash never leaves a half note.
   */
  async write(input: BrainWriteNoteRequest, targetStillCurrent?: () => Promise<boolean>): Promise<BrainWriteNoteResult> {
    return this.writeNote(input, false, targetStillCurrent);
  }

  private async writeNote(input: BrainWriteNoteRequest, holdsMutationLock: boolean, targetStillCurrent?: () => Promise<boolean>): Promise<BrainWriteNoteResult> {
    await this.ensureVault();
    const absolute = await resolveVaultPath(this.homePath, input.path, "note");
    if (Buffer.byteLength(input.content) > BRAIN_NOTE_MAX_BYTES) throw new BrainError("too_large");
    await mkdir(dirname(absolute), { recursive: true });
    // Parents may have been created just now; re-check no component became a link.
    await resolveVaultPath(this.homePath, input.path, "note");
    await this.inside(this.homePath, absolute);
    // A short, name-independent temp, so a 255-byte note name never overflows the file-name limit.
    const temp = join(dirname(absolute), `.${randomUUID()}.tmp`);
    // Exclusive, no-follow create; the folder and the new file are both checked to be in the vault.
    const handle = await createVaultTemp(this.homePath, temp, this.inside);
    try {
      await handle.writeFile(input.content, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    let renamed = false;
    try {
      // The same boundaries as every other owner-file writer: the home mutation queue (Files, office)
      // and the cross-process publish lock (sync daemon), held only for the etag check and the rename.
      const publish = () => withOwnerFilePublishLock(this.homePath, absolute, async (lock) => {
        const current = await this.readAbsolute(input.path, absolute);
        if (input.baseEtag === null ? current !== null : current?.etag !== input.baseEtag) {
          throw new BrainNoteConflict(current);
        }
        // A move remaps capture targets under this same owner lock, including pending appends.
        if (targetStillCurrent && !await targetStillCurrent()) throw new BrainNoteConflict(current);
        await this.inside(this.homePath, absolute);
        await lock.assertHeld();
        await rename(temp, absolute);
        renamed = true;
        // A queued move may rename this path as soon as the owner lock is released.
        return { created: current === null, mtime: (await lstat(absolute)).mtime };
      });
      const result = await (holdsMutationLock ? publish() : withOwnerFileMutation(this.homePath, publish));
      const etag = noteEtag(input.content);
      await this.runHook(() => this.hooks?.afterWrite(input.path, input.content, etag, result.mtime));
      this.onChange({ path: input.path, change: result.created ? "created" : "updated", etag });
      return { path: input.path, etag, updatedAt: result.mtime.toISOString(), created: result.created };
    } finally {
      if (!renamed) await unlink(temp).catch((error: unknown) => {
        if (errorCode(error) !== "ENOENT") console.warn("[brain] temp cleanup failed:", errorCode(error) ?? "unknown");
      });
    }
  }

  /** Apply source cleanup to both the live note and any restorable copies at this path. */
  async rewriteStoredNote(path: string, rewrite: (content: string) => string): Promise<boolean> {
    return withOwnerFileMutation(this.homePath, async () => {
      const absolute = await resolveVaultPath(this.homePath, path, "note");
      const trashed = await rewriteTrashedBrainNote(this.homePath, path, rewrite);
      const note = await this.readAbsolute(path, absolute);
      if (!note) return trashed;
      const content = rewrite(note.content);
      if (content !== note.content) await this.writeNote({ path, content, baseEtag: note.etag }, true);
      return true;
    });
  }

  /** Moves a note to `~/.trash` with an undo token valid for 5 s in the UI. */
  async remove(path: string): Promise<BrainDeleteNoteResult> {
    await resolveVaultPath(this.homePath, path, "note");
    // Under the home mutation queue, so a delete never interleaves with a save's check and rename.
    const result = await withOwnerFileMutation(this.homePath, () => fileDelete(this.homePath, `${BRAIN_VAULT_DIR}/${path}`, { withUndo: true }));
    if (!result.ok || !result.trashPath || !result.entryId) {
      throw new BrainError(result.status === 404 ? "not_found" : result.status === 409 ? "conflict" : "unavailable");
    }
    await this.runHook(() => this.hooks?.afterRemove(path));
    this.onChange({ path, change: "deleted", etag: null });
    return {
      path, trashPath: result.trashPath, entryId: result.entryId,
      undoUntil: new Date(this.now().getTime() + BRAIN_UNDO_WINDOW_MS).toISOString(),
    };
  }

  async restore(input: { trashPath: string; entryId: string }): Promise<{ path: string }> {
    // Only a Brain note's own undo token restores anything: checked before the trash is touched.
    const entry = (await trashList(this.homePath)).entries.find((item) => item.trashPath === input.trashPath && item.entryId === input.entryId);
    if (!entry) throw new BrainError("not_found");
    const original = entry.originalPath.replace(/^\/+/, "");
    if (!original.startsWith(`${BRAIN_VAULT_DIR}/`) || !BrainNotePathSchema.safeParse(original.slice(BRAIN_VAULT_DIR.length + 1)).success) {
      throw new BrainError("invalid");
    }
    const result = await withOwnerFileMutation(this.homePath, () => trashRestore(this.homePath, input.trashPath, input.entryId));
    if (!result.ok || !result.restoredTo) {
      throw new BrainError(result.status === 404 ? "not_found" : result.status === 409 ? "conflict" : "invalid");
    }
    const restored = result.restoredTo.replace(/^\/+/, "");
    if (!restored.startsWith(`${BRAIN_VAULT_DIR}/`)) throw new BrainError("invalid");
    const path = restored.slice(BRAIN_VAULT_DIR.length + 1);
    const note = await this.read(path);
    await this.runHook(() => this.hooks?.afterWrite(path, note.content, note.etag, new Date(note.updatedAt)));
    this.onChange({ path, change: "restored", etag: note.etag });
    return { path };
  }

  /** Renames a note under the owner lock after checking its etag; the destination must not exist. */
  async move(from: string, to: string, baseEtag: string): Promise<void> {
    await this.ensureVault();
    const source = await resolveVaultPath(this.homePath, from, "note");
    const target = await resolveVaultPath(this.homePath, to, "note");
    await mkdir(dirname(target), { recursive: true });
    await resolveVaultPath(this.homePath, to, "note");
    // Both files are locked, in path order, so the sync daemon cannot create the destination between
    // the existence check and the rename (and two renames can never deadlock on each other).
    const [first, second] = source < target ? [source, target] : [target, source];
    const note = await withOwnerFileMutation(this.homePath, () => withOwnerFilePublishLock(this.homePath, first, (firstLock) => withOwnerFilePublishLock(this.homePath, second, async (secondLock) => {
      const current = await this.readAbsolute(from, source);
      if (!current) throw new BrainError("not_found");
      if (current.etag !== baseEtag) throw new BrainNoteConflict(current);
      try {
        await lstat(target);
        throw new BrainError("conflict");
      } catch (error: unknown) {
        if (errorCode(error) !== "ENOENT") throw error;
      }
      await this.inside(this.homePath, source);
      await this.inside(this.homePath, target);
      await firstLock.assertHeld();
      await secondLock.assertHeld();
      await rename(source, target);
      try {
        await this.trackMove?.(from, to);
      } catch (error: unknown) {
        // Keep the file and capture paths together when the database write fails.
        await rename(target, source);
        throw error;
      }
      return current;
    })));
    await this.runHook(() => this.hooks?.afterRemove(from));
    await this.runHook(() => this.hooks?.afterWrite(to, note.content, note.etag, new Date()));
    this.onChange({ path: from, change: "deleted", etag: null });
    this.onChange({ path: to, change: "created", etag: note.etag });
  }

  /** One page of a folder: folders first, then notes, by name. Cursors are opaque and bounded. */
  async tree(dir: string, cursor: string | undefined, limit = BRAIN_TREE_PAGE_MAX): Promise<BrainTreePage> {
    const absolute = await resolveVaultPath(this.homePath, dir, "folder");
    const entries = await this.listFolder(absolute);
    if (!entries) return { dir, entries: [], nextCursor: null };
    const after = cursor ? decodeCursor(cursor) : null;
    const start = after === null ? 0 : entries.findIndex((entry) => sortKey(entry) > after);
    const slice = start === -1 ? [] : entries.slice(start, start + Math.min(limit, BRAIN_TREE_PAGE_MAX));
    const page: BrainTreeEntry[] = [];
    for (const entry of slice) {
      const entryPath = dir === "" ? entry.name : `${dir}/${entry.name}`;
      if (entry.kind === "folder") {
        const children = await this.listFolder(join(absolute, entry.name));
        page.push({ path: entryPath, name: entry.name, kind: "folder", noteCount: children?.filter((child) => child.kind === "note").length ?? 0 });
      } else {
        page.push({ path: entryPath, name: entry.name, kind: "note", updatedAt: entry.mtime });
      }
    }
    const last = slice.at(-1);
    const hasMore = start !== -1 && start + slice.length < entries.length;
    return { dir, entries: page, nextCursor: hasMore && last ? encodeCursor(sortKey(last)) : null };
  }

  private async listFolder(absolute: string): Promise<FolderEntry[] | null> {
    let dirents;
    try {
      dirents = await readdir(absolute, { withFileTypes: true });
    } catch (error: unknown) {
      if (errorCode(error) === "ENOENT") return null;
      throw error;
    }
    const entries: FolderEntry[] = [];
    for (const dirent of dirents) {
      if (dirent.name.startsWith(".") || dirent.isSymbolicLink()) continue;
      if (dirent.isDirectory()) entries.push({ name: dirent.name, kind: "folder" });
      else if (dirent.isFile() && dirent.name.toLowerCase().endsWith(".md")) {
        const info = await lstat(join(absolute, dirent.name));
        entries.push({ name: dirent.name, kind: "note", mtime: info.mtime.toISOString() });
      }
    }
    return entries.sort((a, b) => (sortKey(a) < sortKey(b) ? -1 : sortKey(a) > sortKey(b) ? 1 : 0));
  }

  /** Every note path in the vault, bounded by the vault file cap. */
  async walkNotes(limit = BRAIN_MAX_VAULT_FILES): Promise<{ paths: string[]; truncated: boolean }> {
    const paths: string[] = [];
    let truncated = false;
    const stack = [this.root];
    let visited = 0;
    while (stack.length > 0) {
      const folder = stack.pop()!;
      let dirents;
      try {
        dirents = await readdir(folder, { withFileTypes: true });
      } catch (error: unknown) {
        if (errorCode(error) === "ENOENT") continue;
        throw error;
      }
      for (const dirent of dirents) {
        if (dirent.name.startsWith(".") || dirent.isSymbolicLink()) continue;
        const absolute = join(folder, dirent.name);
        if (dirent.isDirectory()) stack.push(absolute);
        else if (dirent.isFile() && dirent.name.toLowerCase().endsWith(".md")) {
          if (paths.length >= limit) { truncated = true; return { paths, truncated }; }
          paths.push(toVaultPath(this.homePath, absolute));
        }
        if (++visited % SCAN_BATCH === 0) await new Promise((done) => setImmediate(done));
      }
    }
    return { paths, truncated };
  }

  /** Boot sweep: removes stray save temps older than 10 min. Symlinks are never followed or removed. */
  async sweepTemps(): Promise<number> {
    let removed = 0;
    const cutoff = this.now().getTime() - TEMP_MAX_AGE_MS;
    // A linked ~/brain is never walked: the sweep must not delete files somewhere else.
    try {
      const root = await lstat(this.root);
      if (root.isSymbolicLink() || !root.isDirectory()) return 0;
    } catch (error: unknown) {
      if (errorCode(error) === "ENOENT") return 0;
      throw error;
    }
    const stack = [this.root];
    while (stack.length > 0) {
      const folder = stack.pop()!;
      let dirents;
      try {
        dirents = await readdir(folder, { withFileTypes: true });
      } catch (error: unknown) {
        if (errorCode(error) === "ENOENT") continue;
        throw error;
      }
      for (const dirent of dirents) {
        const absolute = join(folder, dirent.name);
        if (dirent.isSymbolicLink()) continue;
        if (dirent.isDirectory() && !dirent.name.startsWith(".")) { stack.push(absolute); continue; }
        if (!BRAIN_TEMP_NAME.test(dirent.name)) continue;
        const info = await lstat(absolute);
        if (!info.isFile() || info.isSymbolicLink() || info.mtimeMs > cutoff) continue;
        await unlink(absolute);
        removed++;
      }
    }
    return removed;
  }
}

interface FolderEntry { name: string; kind: "folder" | "note"; mtime?: string }

function sortKey(entry: { name: string; kind: "folder" | "note" }): string {
  return `${entry.kind === "folder" ? "0" : "1"}:${entry.name.toLowerCase()}:${entry.name}`;
}
function encodeCursor(key: string): string {
  return Buffer.from(key, "utf8").toString("base64url");
}
function decodeCursor(cursor: string): string {
  const key = Buffer.from(cursor, "base64url").toString("utf8");
  if (!/^[01]:/.test(key)) throw new BrainError("invalid");
  return key;
}
