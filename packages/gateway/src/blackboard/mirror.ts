/**
 * Write-behind mirror of the owner's space and views to `home/shell/`, so the
 * OS stays inspectable and exportable (spec 2797 → Mirror on disk). Postgres is
 * canonical: a failed mirror write is logged and retried on the next sync, and
 * never rolls back a commit. The mirror is never read on the hot path; it is
 * imported only when Postgres has nothing for the owner (a restore or a move).
 */
import { randomBytes } from "node:crypto";
import { lstat, mkdir, readdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { BLACKBOARD_LIMITS, SpaceSchema, ViewIdSchema, parseView, type BlackboardView, type Space } from "@matrix-os/contracts/blackboard";
import { resolveWithinHome } from "../path-security.js";
import type { BlackboardRepository } from "./repository.js";

const VIEW_FILE = /^(view_[0-9A-HJKMNP-TV-Z]{8,26})\.json$/;
const MAX_FILE_BYTES = BLACKBOARD_LIMITS.maxViewBytes + 4096;

interface MirrorLog {
  warn(message: string, detail?: Record<string, string>): void;
}

function code(error: unknown): string {
  return typeof error === "object" && error !== null && "code" in error ? String((error as { code: unknown }).code) : "unknown";
}

export class BlackboardMirror {
  private readonly root: string;
  private readonly repository: BlackboardRepository;
  private readonly log: MirrorLog;
  private dirty = false;
  private running: Promise<boolean> | null = null;
  private rerun = false;

  constructor(options: { homePath: string; repository: BlackboardRepository; log: MirrorLog }) {
    const root = resolveWithinHome(options.homePath, "shell");
    if (!root) throw new Error("Blackboard mirror path is outside the home");
    this.root = root;
    this.repository = options.repository;
    this.log = options.log;
  }

  /** True when the last sync failed and the next one must rewrite everything. */
  pending(): boolean {
    return this.dirty;
  }

  /** Writes the current space and views. Concurrent calls coalesce into one follow-up run. */
  async sync(ownerId: string): Promise<boolean> {
    if (this.running) {
      this.rerun = true;
      return this.running;
    }
    this.running = this.runSync(ownerId);
    try {
      let ok = await this.running;
      while (this.rerun) {
        this.rerun = false;
        ok = await this.runSync(ownerId);
      }
      return ok;
    } finally {
      this.running = null;
    }
  }

  private async runSync(ownerId: string): Promise<boolean> {
    try {
      const { space } = await this.repository.getOrCreateSpace(ownerId);
      const views = await this.repository.listLiveViews(ownerId);
      const viewsDir = join(this.root, "views");
      await mkdir(viewsDir, { recursive: true });
      await this.writeAtomic(join(this.root, "space.json"), space);
      const live = new Set<string>();
      for (const view of views) {
        if (!ViewIdSchema.safeParse(view.id).success) continue;
        live.add(`${view.id}.json`);
        await this.writeAtomic(join(viewsDir, `${view.id}.json`), view);
      }
      for (const name of await readdir(viewsDir)) {
        if (VIEW_FILE.test(name) && !live.has(name)) await this.removeFile(join(viewsDir, name));
      }
      this.dirty = false;
      return true;
    } catch (error) {
      this.dirty = true;
      this.log.warn("[blackboard] home mirror write failed; will retry on the next commit", { code: code(error) });
      return false;
    }
  }

  /** Imports the mirror into Postgres when the owner has no views there. Returns how many views were imported. */
  async importIfEmpty(ownerId: string): Promise<number> {
    const space = await this.readSpace();
    if (!space || space.views.length === 0) return 0;
    const views: BlackboardView[] = [];
    for (const id of space.views) {
      const view = await this.readView(id);
      if (view) views.push(view);
    }
    if (views.length === 0) return 0;
    return this.repository.importIfEmpty(ownerId, { space, views });
  }

  private async readSpace(): Promise<Space | null> {
    const raw = await this.readJson(join(this.root, "space.json"));
    const parsed = SpaceSchema.safeParse(raw);
    return parsed.success ? parsed.data : null;
  }

  private async readView(id: string): Promise<BlackboardView | null> {
    if (!ViewIdSchema.safeParse(id).success) return null;
    const raw = await this.readJson(join(this.root, "views", `${id}.json`));
    if (!raw || typeof raw !== "object" || (raw as { id?: unknown }).id !== id) return null;
    const parsed = parseView(raw);
    return parsed.ok ? (parsed.view as BlackboardView) : null;
  }

  /** Reads a regular file (never a symlink) under the mirror root; anything unreadable or invalid is null. */
  private async readJson(path: string): Promise<unknown> {
    try {
      const info = await lstat(path);
      if (!info.isFile() || info.size > MAX_FILE_BYTES) return null;
      return JSON.parse(await readFile(path, "utf8"));
    } catch (error) {
      if (code(error) === "ENOENT" || error instanceof SyntaxError) return null;
      throw error;
    }
  }

  private async writeAtomic(path: string, value: unknown): Promise<void> {
    const temp = `${path}.${randomBytes(6).toString("hex")}.tmp`;
    try {
      await writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, { flag: "wx", mode: 0o600 });
      await rename(temp, path);
    } catch (error) {
      await this.removeFile(temp);
      throw error;
    }
  }

  private async removeFile(path: string): Promise<void> {
    try {
      await unlink(path);
    } catch (error) {
      if (code(error) !== "ENOENT") throw error;
    }
  }
}
