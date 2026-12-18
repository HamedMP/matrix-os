/**
 * Owner-made blocks: build, limits and the unused-build sweep (spec 2797 →
 * Owner-made blocks, Resource limits). `blocks_create` reaches `create` through
 * the compose turn's tools; nothing here touches a view, so a failed or
 * timed-out build leaves every view as it was.
 *
 * - One build per owner at a time (an in-memory set, capped), a 120 s build
 *   timeout, a 2 MB bundle cap and 100 blocks per owner.
 * - The block is scaffolded into a fresh staging directory under
 *   `system/blackboard/builds/`, built there with the app build pipeline, and
 *   only a good build is moved to `home/apps/block-<slug>`. A rebuild swaps the
 *   old bundle out and puts it back if recording the revision fails.
 * - Staging directories are removed after every build; the sweep also removes
 *   any left older than an hour (symlink-safe: links are unlinked, never
 *   followed). The daily sweep deletes blocks unreferenced by any view or
 *   revision and unused for 30 days.
 */
import { randomBytes } from "node:crypto";
import { lstat, mkdir, readdir, rename, rm, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { BlackboardBlockInput, BlackboardToolResult, OwnerBlockScaffold } from "@matrix-os/kernel";
import {
  OWNER_BLOCK_LIMITS,
  OwnerBlockManifestSchema,
  ownerBlockAppSlug,
  type OwnerBlockInfo,
} from "@matrix-os/contracts/blackboard";
import { resolveWithinHome } from "../path-security.js";
import type { OwnerBlockStore } from "./owner-block-store.js";

export type OwnerBlockBuildOutcome = { ok: true } | { ok: false; code: "timeout" | "build_failed"; detail: string };

/** The app build pipeline as owner-made blocks use it (`orchestratorBuilder` adapts `BuildOrchestrator`). */
export interface OwnerBlockBuilder {
  build(appSlug: string, dir: string, options: { timeoutMs: number; deadlineAt: number }): Promise<OwnerBlockBuildOutcome>;
}

export function orchestratorBuilder(orchestrator: {
  build(slug: string, dir: string, options: { timeoutMs: number; deadlineAt: number }): Promise<{ ok: true } | { ok: false; error: { code: string; stderrTail: string } }>;
}): OwnerBlockBuilder {
  return {
    async build(appSlug, dir, options) {
      const result = await orchestrator.build(appSlug, dir, options);
      if (result.ok) return { ok: true };
      return { ok: false, code: result.error.code === "timeout" ? "timeout" : "build_failed", detail: result.error.stderrTail };
    },
  };
}

interface OwnerBlockLog {
  warn(message: string, detail?: Record<string, string>): void;
}

export interface OwnerBlocksOptions {
  homePath: string;
  store: OwnerBlockStore;
  builder: OwnerBlockBuilder;
  scaffold(dir: string, block: OwnerBlockScaffold): Promise<void>;
  /** A block was built or its grants changed: the owner's shells redraw it. */
  onChanged?(ownerId: string): void;
  log: OwnerBlockLog;
  now?: () => number;
  limits?: Partial<typeof OWNER_BLOCK_LIMITS>;
}

const MAX_BUILDING = 64;
const STAGING_MAX_AGE_MS = 60 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
const BUILDS_DIR = "system/blackboard/builds";
const DETAIL_MAX = 600;

const MESSAGES = {
  busy: "Another block is being made. Wait for it to finish, then try again.",
  slug_taken: "That block name is taken. Pick another owner.<slug>.",
  limit: "This space already has 100 owner-made blocks. Build from existing blocks instead.",
  timeout: "The block took longer than 120 seconds to build. Your view is unchanged.",
  build_failed: "The block could not be built. Your view is unchanged.",
  too_large: "The built block is larger than 2 MB. Make it smaller. Your view is unchanged.",
  invalid: "The block manifest is not valid.",
} as const;
type RefusalCode = keyof typeof MESSAGES;

function refusal(code: RefusalCode, detail?: string): BlackboardToolResult {
  return { ok: false, code, message: MESSAGES[code], ...(detail ? { detail } : {}) };
}

function errorName(error: unknown): string {
  return error instanceof Error ? error.name : "unknown";
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

/** Removes a path without following a link: a link is unlinked, a directory removed. */
async function removeSafely(path: string): Promise<void> {
  let info;
  try {
    info = await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  if (info.isSymbolicLink()) await unlink(path);
  else await rm(path, { recursive: true, force: true });
}

/** Bytes under `dir`, or null past `cap` or when it holds a link. */
async function bundleBytes(dir: string, cap: number): Promise<number | null> {
  let total = 0;
  const stack = [dir];
  while (stack.length > 0) {
    const current = stack.pop()!;
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isSymbolicLink()) return null;
      if (entry.isDirectory()) stack.push(path);
      else if (entry.isFile()) total += (await lstat(path)).size;
      if (total > cap) return null;
    }
  }
  return total;
}

export class OwnerBlocks {
  private readonly building = new Set<string>();
  private readonly limits: typeof OWNER_BLOCK_LIMITS;
  private readonly now: () => number;

  constructor(private readonly options: OwnerBlocksOptions) {
    this.limits = { ...OWNER_BLOCK_LIMITS, ...options.limits };
    this.now = options.now ?? Date.now;
  }

  /** The owner's blocks, as the shell and the kernel's catalog read them. */
  async list(ownerId: string): Promise<OwnerBlockInfo[]> {
    const rows = await this.options.store.list(ownerId);
    return rows.map((row) => ({
      type: row.manifest.type, appSlug: ownerBlockAppSlug(row.slug), revision: row.revision,
      manifest: row.manifest, origin: row.origin, grants: row.grants,
    }));
  }

  /** Builds a block and adds it to the owner's catalog, or says why not. Never throws. */
  async create(ownerId: string, input: BlackboardBlockInput, origin: "owner" | "gallery" = "owner"): Promise<BlackboardToolResult> {
    const parsed = OwnerBlockManifestSchema.safeParse({ ...input.manifest, ...(input.forkedFrom ? { forkedFrom: input.forkedFrom } : {}) });
    if (!parsed.success || !input.source) return refusal("invalid");
    if (Buffer.byteLength(input.source) > this.limits.sourceBytes) return refusal("too_large");
    if (this.building.has(ownerId) || this.building.size >= MAX_BUILDING) return refusal("busy");
    this.building.add(ownerId);
    let staging: string | null = null;
    let settled: Promise<unknown> = Promise.resolve();
    try {
      const manifest = parsed.data;
      const slug = manifest.type.slice("owner.".length);
      const appSlug = ownerBlockAppSlug(slug);
      const existing = await this.options.store.get(slug);
      if (existing && existing.ownerId !== ownerId) return refusal("slug_taken");
      if (!existing && (await this.options.store.count(ownerId)) >= this.limits.perOwner) return refusal("limit");
      const target = resolveWithinHome(this.options.homePath, `apps/${appSlug}`);
      staging = resolveWithinHome(this.options.homePath, `${BUILDS_DIR}/${appSlug}-${randomBytes(6).toString("hex")}`);
      if (!target || !staging) return refusal("invalid");
      if (!existing && (await exists(target))) return refusal("slug_taken");

      await mkdir(dirname(staging), { recursive: true });
      await this.options.scaffold(staging, { appSlug, manifest, source: input.source });
      const build = this.options.builder.build(appSlug, staging, { timeoutMs: this.limits.buildTimeoutMs, deadlineAt: this.now() + this.limits.buildTimeoutMs });
      settled = build.then(undefined, (error: unknown) => this.options.log.warn("[blackboard/blocks] build rejected", { error: errorName(error) }));
      const outcome = await this.withinTimeout(build);
      if (!outcome.ok) return refusal(outcome.code, this.clean(outcome.detail, staging));

      const bytes = await bundleBytes(join(staging, "dist"), this.limits.bundleBytes);
      if (bytes === null) return refusal("too_large");
      await mkdir(dirname(target), { recursive: true });
      const swap = await this.promote(staging, target, existing !== null);
      staging = null;
      let revision: number | null = null;
      try {
        revision = await this.options.store.record(ownerId, { manifest, origin, bytes });
      } finally {
        await (revision === null ? swap.undo() : swap.commit());
      }
      if (revision === null) return refusal("limit");
      this.notify(ownerId);
      return { ok: true, type: manifest.type, revision, message: `Use it as a node of type ${manifest.type}.` };
    } catch (error) {
      this.options.log.warn("[blackboard/blocks] build failed", { error: errorName(error) });
      return refusal("build_failed");
    } finally {
      this.building.delete(ownerId);
      const leftover = staging;
      // A build still running after a timeout keeps its directory until it stops.
      if (leftover) void settled.finally(() => removeSafely(leftover).catch((error: unknown) => this.options.log.warn("[blackboard/blocks] staging cleanup failed", { error: errorName(error) })));
    }
  }

  /** Records approvals the owner gave in a grant prompt, at the revision they saw. */
  async grant(ownerId: string, type: string, revision: number, capabilities: readonly string[]): Promise<boolean> {
    const slug = type.slice("owner.".length);
    const row = await this.options.store.get(slug);
    if (!row || row.ownerId !== ownerId || row.revision !== revision) return false;
    const next = row.manifest.capabilities.filter((capability) => row.grants.includes(capability) || capabilities.includes(capability));
    const ok = await this.options.store.grant(ownerId, slug, revision, next);
    if (ok) this.notify(ownerId);
    return ok;
  }

  touch(ownerId: string, type: string): Promise<void> {
    return this.options.store.touch(ownerId, type.slice("owner.".length));
  }

  /** The daily sweep: unreferenced blocks unused for 30 days, then stale staging directories. */
  async sweep(): Promise<number> {
    let removed = 0;
    const cutoff = new Date(this.now() - this.limits.unusedDays * DAY_MS);
    for (const { ownerId, slug } of await this.options.store.unused(cutoff)) {
      const dir = resolveWithinHome(this.options.homePath, `apps/${ownerBlockAppSlug(slug)}`);
      if (!dir) continue;
      try {
        await removeSafely(dir);
        await this.options.store.remove(ownerId, slug);
        removed += 1;
      } catch (error) {
        this.options.log.warn("[blackboard/blocks] sweep could not remove a block", { error: errorName(error) });
      }
    }
    await this.sweepStaging();
    return removed;
  }

  private async sweepStaging(): Promise<void> {
    const root = resolveWithinHome(this.options.homePath, BUILDS_DIR);
    if (!root) return;
    let entries: string[];
    try {
      entries = await readdir(root);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
    for (const name of entries) {
      const path = join(root, name);
      try {
        const info = await lstat(path);
        if (info.isSymbolicLink() || this.now() - info.mtimeMs > STAGING_MAX_AGE_MS) await removeSafely(path);
      } catch (error) {
        this.options.log.warn("[blackboard/blocks] staging sweep failed", { error: errorName(error) });
      }
    }
  }

  /** Moves a good build into place. `commit` drops the old bundle once the revision is recorded; `undo` puts it back. */
  private async promote(staging: string, target: string, replacing: boolean): Promise<{ commit(): Promise<void>; undo(): Promise<void> }> {
    if (!replacing || !(await exists(target))) {
      await rename(staging, target);
      return { commit: async () => undefined, undo: () => removeSafely(target) };
    }
    const old = `${staging}.old`;
    await rename(target, old);
    try {
      await rename(staging, target);
    } catch (error) {
      await rename(old, target);
      throw error;
    }
    return {
      commit: () => removeSafely(old).catch((error: unknown) => this.options.log.warn("[blackboard/blocks] old bundle cleanup failed", { error: errorName(error) })),
      undo: async () => {
        await removeSafely(target);
        await rename(old, target);
      },
    };
  }

  private async withinTimeout(build: Promise<OwnerBlockBuildOutcome>): Promise<OwnerBlockBuildOutcome> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<OwnerBlockBuildOutcome>((resolve) => {
      timer = setTimeout(() => resolve({ ok: false, code: "timeout", detail: "" }), this.limits.buildTimeoutMs);
    });
    try {
      return await Promise.race([build, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** The build log the kernel may retry with, without paths on this machine. */
  private clean(detail: string, staging: string | null): string {
    let text = detail;
    for (const path of [staging, this.options.homePath]) if (path) text = text.split(path).join("<block>");
    return text.replace(/\/(?:[\w.-]+\/)+/g, "").slice(-DETAIL_MAX);
  }

  private notify(ownerId: string): void {
    try {
      this.options.onChanged?.(ownerId);
    } catch (error) {
      this.options.log.warn("[blackboard/blocks] change notice failed", { error: errorName(error) });
    }
  }
}
