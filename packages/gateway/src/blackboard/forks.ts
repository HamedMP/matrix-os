/**
 * Forks of built-in blocks: rung 4 of the change ladder (spec 2797 → The change
 * ladder; Owner-made blocks → "Forking a built-in"; Concurrency).
 *
 * - **Fork.** A fork is an owner-made block whose manifest keeps
 *   `forkedFrom: { type, version }`. It starts from the built-in's manifest
 *   and a source seeded from it (`fork-seed.ts`); the kernel's
 *   `blocks_create` with `forkedFrom` sends only what it changes.
 * - **Use everywhere / Reset to Matrix default.** Every node of the built-in
 *   in the owner's space (or only the selected ones) switches to the fork in
 *   one transaction, one revision per view (`view-batch.ts`); reset switches
 *   them back. Undo reverts exactly the revisions a switch wrote, all or none.
 * - **Merge offers.** When Matrix ships a newer original, `list` shows an
 *   offer; nothing changes until the owner merges or keeps their version. A
 *   merge is three-way against the manifest the fork started from: fields
 *   only Matrix changed take the update, fields the owner changed stay
 *   theirs, and the owner's source is never replaced.
 */
import { lstat, readFile } from "node:fs/promises";
import type { BlackboardBlockInput, BlackboardToolResult } from "@matrix-os/kernel";
import {
  OWNER_BLOCK_LIMITS,
  OWNER_BLOCK_TYPE,
  ownerBlockAppSlug,
  builtInLabel,
  type BlackboardView,
  type ForkChange,
  type ForkInfo,
  type ForkSwitchRequest,
  type JsonPatchOp,
  type OwnerBlockInfo,
  type OwnerBlockManifest,
  type ViewNode,
} from "@matrix-os/contracts/blackboard";
import { resolveWithinHome } from "../path-security.js";
import type { ForkStore } from "./fork-store.js";
import { seedManifest, seedSource, unforkable } from "./fork-seed.js";
import type { OwnerBlocks } from "./owner-blocks.js";
import { BlackboardNotFoundError, BlackboardValidationError } from "./repository-errors.js";
import type { BlackboardService } from "./service.js";
import type { BlockCatalog } from "./validate.js";
import { revertRevisions, rewriteViews, type BatchChange } from "./view-batch.js";

const MESSAGES = {
  not_forkable: "That block cannot be forked. Blocks that hold other blocks stay as they are.",
  no_update: "Matrix has no newer version of this block to merge.",
  merge_failed: "Matrix could not merge the update. Your fork is unchanged.",
} as const;

/** Manifest fields a merge compares. Type, version, powers and origin stay the fork's. */
const MERGE_FIELDS = ["category", "summary", "props", "binds", "events", "size", "use", "avoid", "empty", "a11y"] as const;
const SLUG_TRIES = 3;

export interface BlockForksOptions {
  service: BlackboardService;
  catalog: BlockCatalog;
  blocks: Pick<OwnerBlocks, "list" | "create">;
  store: ForkStore;
  homePath: string;
  log: { warn(message: string, detail?: Record<string, string>): void };
}

type Fork = OwnerBlockInfo & { manifest: OwnerBlockManifest & { forkedFrom: { type: string; version: number } } };

function refusal(code: keyof typeof MESSAGES): BlackboardToolResult {
  return { ok: false, code, message: MESSAGES[code] };
}

/** JSON with sorted keys: Postgres `jsonb` does not keep key order. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** Three-way merge of the manifest; a field both sides changed keeps the owner's value and is named. */
export function mergeManifest(mine: OwnerBlockManifest, base: OwnerBlockManifest | null, theirs: OwnerBlockManifest): { manifest: OwnerBlockManifest; conflicts: string[] } {
  const merged: Record<string, unknown> = { ...mine };
  const conflicts: string[] = [];
  for (const field of MERGE_FIELDS) {
    const [own, update] = [canonical(mine[field]), canonical(theirs[field])];
    if (own === update) continue;
    const original = base ? canonical(base[field]) : null;
    if (original === own) merged[field] = theirs[field];
    else if (original !== update) conflicts.push(field);
  }
  return { manifest: merged as OwnerBlockManifest, conflicts };
}

/** Ops that change every matching node's type, by JSON pointer. */
function typeOps(view: BlackboardView, from: string, to: string, only: ReadonlySet<string> | null, fork: OwnerBlockManifest | null): JsonPatchOp[] {
  const ops: JsonPatchOp[] = [];
  const stack: Array<[ViewNode, string]> = [[view.root, "/root"]];
  while (stack.length > 0) {
    const [node, path] = stack.pop()!;
    if (node.type === from && (!only || only.has(`${view.id}:${node.id}`))) {
      const unknown = fork ? Object.keys(node.bind ?? {}).filter((prop) => !Object.hasOwn(fork.binds, prop)) : [];
      if (unknown.length > 0) throw new BlackboardValidationError([{ rule: "unknown-binding", nodeId: node.id, message: `Your fork has no bindable ${unknown[0]}` }]);
      ops.push({ op: "replace", path: `${path}/type`, value: to });
    }
    (node.children ?? []).forEach((child, index) => stack.push([child, `${path}/children/${index}`]));
  }
  return ops;
}

export class BlockForks {
  constructor(private readonly options: BlockForksOptions) {}

  /** The owner's forks, each with Matrix's current version of its original and any merge offer. */
  async list(ownerId: string): Promise<ForkInfo[]> {
    const [forks, bases] = await Promise.all([this.forks(ownerId), this.options.store.list(ownerId)]);
    return forks.map((fork) => {
      const from = fork.manifest.forkedFrom;
      const latest = this.options.catalog.manifest(from.type)?.version ?? from.version;
      const kept = bases.get(fork.type.slice("owner.".length))?.keptVersion ?? 0;
      const offer = latest > from.version && latest > kept ? { from: from.version, to: latest } : null;
      return { type: fork.type, name: `Your ${this.label(from.type)}`, forkedFrom: { ...from }, latest, offer };
    });
  }

  /** "Fork this block": the owner's fork of a built-in, made once. */
  async fork(ownerId: string, builtIn: string): Promise<BlackboardToolResult> {
    const existing = (await this.forks(ownerId)).find((fork) => fork.manifest.forkedFrom.type === builtIn);
    if (existing) return { ok: true, type: existing.type, existing: true };
    const base = `owner.${builtIn.replace(/\./g, "-")}-mine`;
    let result: BlackboardToolResult = refusal("not_forkable");
    for (let attempt = 1; attempt <= SLUG_TRIES; attempt += 1) {
      const type = attempt === 1 ? base : `${base}-${attempt}`;
      if (!OWNER_BLOCK_TYPE.test(type)) return refusal("not_forkable");
      result = await this.createBlock(ownerId, { manifest: { type }, forkedFrom: { type: builtIn } });
      if (result.code !== "slug_taken") return result;
    }
    return result;
  }

  /**
   * `blocks_create` for a compose turn. With `forkedFrom` it forks the
   * built-in (or changes the owner's existing fork of it), starting from the
   * fork's current manifest and source; without, it is rung 3.
   */
  async createBlock(ownerId: string, input: BlackboardBlockInput): Promise<BlackboardToolResult> {
    if (!input.forkedFrom) return this.options.blocks.create(ownerId, input);
    const builtIn = this.options.catalog.manifest(input.forkedFrom.type);
    if (unforkable(builtIn) || !builtIn) return refusal("not_forkable");
    const type = input.manifest.type ?? `owner.${builtIn.type.replace(/\./g, "-")}-mine`;
    if (!OWNER_BLOCK_TYPE.test(type)) return { ok: false, code: "invalid", message: "Name the fork owner.<slug>." };
    const { forkedFrom: _ignored, ...changes } = input.manifest;
    const existing = (await this.forks(ownerId)).find((fork) => fork.type === type && fork.manifest.forkedFrom.type === builtIn.type);
    const seed = seedManifest(builtIn, type);
    const start = existing?.manifest ?? seed;
    const manifest = { ...start, ...changes, type, forkedFrom: existing?.manifest.forkedFrom ?? seed.forkedFrom };
    const source = input.source ?? (existing ? await this.source(type) : seedSource(builtIn, seed));
    if (source === null) return refusal("merge_failed");
    const result = await this.options.blocks.create(ownerId, { manifest, source });
    if (result.ok === true && !existing) await this.record(ownerId, type, seed, builtIn.version);
    return result;
  }

  /** "Use my fork everywhere": every node of the original (or only `nodes`) becomes the fork, in one change. */
  async use(ownerId: string, type: string, request: ForkSwitchRequest): Promise<{ changes: ForkChange[] }> {
    const fork = await this.owned(ownerId, type);
    const from = fork.manifest.forkedFrom.type;
    const summary = request.nodes ? `Used your ${this.label(from)} here` : `Used your ${this.label(from)} everywhere`;
    return this.switch(ownerId, request, summary, (view, only) => typeOps(view, from, type, only, fork.manifest));
  }

  /** "Reset to Matrix default": every node of the fork (or only `nodes`) goes back to the built-in. */
  async reset(ownerId: string, type: string, request: ForkSwitchRequest): Promise<{ changes: ForkChange[] }> {
    const fork = await this.owned(ownerId, type);
    const to = fork.manifest.forkedFrom.type;
    return this.switch(ownerId, request, `Reset ${this.label(to)} to the Matrix default`, (view, only) => typeOps(view, type, to, only, null));
  }

  /** Undoes exactly the revisions a switch wrote: every view, or none when one changed since. */
  async undo(ownerId: string, request: { mutationId: string; changes: ForkChange[] }): Promise<{ changes: ForkChange[] }> {
    const changes = await revertRevisions(this.options.service.repository, ownerId, { ...request, summary: "Undid the block switch", author: "owner" });
    return this.settle(ownerId, changes);
  }

  /** Merges Matrix's newer original into the fork, keeping the owner's own changes and source. */
  async merge(ownerId: string, type: string): Promise<BlackboardToolResult> {
    const fork = await this.owned(ownerId, type);
    const from = fork.manifest.forkedFrom;
    const builtIn = this.options.catalog.manifest(from.type);
    if (!builtIn || unforkable(builtIn) || builtIn.version <= from.version) return refusal("no_update");
    const theirs = seedManifest(builtIn, type);
    const base = (await this.options.store.list(ownerId)).get(type.slice("owner.".length))?.base ?? null;
    const { manifest, conflicts } = mergeManifest(fork.manifest, base, theirs);
    const source = await this.source(type);
    if (source === null) return refusal("merge_failed");
    const built = await this.options.blocks.create(ownerId, { manifest: { ...manifest, forkedFrom: { type: from.type, version: builtIn.version } }, source });
    if (built.ok !== true) return built;
    await this.record(ownerId, type, theirs, builtIn.version);
    return { ok: true, type, conflicts };
  }

  /** "Keep my version": no offer until Matrix ships a version newer than this one. */
  async keep(ownerId: string, type: string, version: number): Promise<boolean> {
    await this.owned(ownerId, type);
    return this.options.store.keep(ownerId, type.slice("owner.".length), version);
  }

  private async switch(
    ownerId: string,
    request: ForkSwitchRequest,
    summary: string,
    rewrite: (view: BlackboardView, only: ReadonlySet<string> | null) => JsonPatchOp[],
  ): Promise<{ changes: ForkChange[] }> {
    const only = request.nodes ? new Set(request.nodes.map((node) => `${node.viewId}:${node.nodeId}`)) : null;
    const changes = await rewriteViews(this.options.service.repository, ownerId, {
      mutationId: request.mutationId, summary, author: "owner",
      ...(request.baseRevisions ? { baseRevisions: request.baseRevisions } : {}),
      rewrite: (view) => rewrite(view, only),
    });
    return this.settle(ownerId, changes);
  }

  private settle(ownerId: string, changes: BatchChange[]): { changes: ForkChange[] } {
    this.options.service.viewsChanged(ownerId, changes);
    return { changes: changes.map(({ viewId, revision }) => ({ viewId, revision })) };
  }

  private async forks(ownerId: string): Promise<Fork[]> {
    return (await this.options.blocks.list(ownerId)).filter((block): block is Fork => block.manifest.forkedFrom !== undefined);
  }

  private async owned(ownerId: string, type: string): Promise<Fork> {
    const fork = (await this.forks(ownerId)).find((block) => block.type === type);
    if (!fork) throw new BlackboardNotFoundError();
    return fork;
  }

  private label(builtIn: string): string {
    return this.options.catalog.manifest(builtIn)?.a11y.label ?? builtInLabel(builtIn);
  }

  /** The fork's current `Block.jsx`, or null when it cannot be read safely. */
  private async source(type: string): Promise<string | null> {
    const path = resolveWithinHome(this.options.homePath, `apps/${ownerBlockAppSlug(type.slice("owner.".length))}/src/Block.jsx`);
    if (!path) return null;
    try {
      const info = await lstat(path);
      if (!info.isFile() || info.size > OWNER_BLOCK_LIMITS.sourceBytes) return null;
      return await readFile(path, "utf8");
    } catch (error) {
      this.options.log.warn("[blackboard/forks] fork source unreadable", { error: error instanceof Error ? error.name : "unknown" });
      return null;
    }
  }

  /** A failed base write leaves a fork without a merge base: a later merge then keeps every field the owner has. */
  private async record(ownerId: string, type: string, base: OwnerBlockManifest, version: number): Promise<void> {
    try {
      await this.options.store.record(ownerId, type.slice("owner.".length), base, version);
    } catch (error) {
      this.options.log.warn("[blackboard/forks] fork base not recorded", { error: error instanceof Error ? error.name : "unknown" });
    }
  }
}
