import { ROUTINE_DIRECT_CHAT_RECIPE } from "../bots/recipe-catalog.js";
import { isRoutineDirectBotId, ROUTINE_DIRECT_CHAT_RECIPE_REF } from "../bots/routine-direct-chat-identity.js";
import { createHash, randomUUID } from "node:crypto";
import { constants, type Dir } from "node:fs";
import { link, lstat, mkdir, open, opendir, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sql, type Kysely, type Transaction } from "kysely";
import { z } from "zod/v4";
import {
  CanonicalOwnerScopeSchema, ChatAgentIdSchema, ChatAgentSchema,
  MANAGED_CUSTOM_BOT_RECIPE_REF, BotSlackReviewPolicySchema, isAutomaticBotSelection, isManagedCustomBot,
  CreateChatAgentRequestSchema, UpdateChatAgentRequestSchema,
  type BotRecipeRef, type ChatAgent, type CreateChatAgentRequest, type UpdateChatAgentRequest, type StoredChatAgentRecipe,
} from "@matrix-os/contracts";
import { fenceArchivedAgentRoute } from "./archive-agent-route.js";
import { fenceSlackPilotReviewPolicyChange } from "../slack/pilot-review-policy-authority.js";
import { lockChatAgentOwner } from "./agent-owner-lock.js";
import { resolveWithinHome } from "../path-security.js";
import type { ChatDatabase } from "./database.js";
import type { ChatOwner } from "./records.js";

const MAX_AGENTS = 100;
const MAX_ROUTINE_BOTS = 64;
// Each ordinary Agent can add one private policy sidecar. Routine definitions do not.
const MAX_DEFINITION_DIRECTORY_ENTRIES = 2 * MAX_AGENTS + MAX_ROUTINE_BOTS + 128;
const MAX_FILE_BYTES = 40 * 1024;
const MAX_REVIEW_POLICY_BYTES = 26 * 1024;
const TEMP_TTL_MS = 15 * 60_000;
const AgentMetadataSchema = ChatAgentSchema.omit({ instructions: true, slackReviewPolicy: true }).extend({
  createHash: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();
const SlackReviewPolicyFileSchema = z.strictObject({
  createHash: AgentMetadataSchema.shape.createHash,
  createdAt: ChatAgentSchema.shape.createdAt,
  committed: BotSlackReviewPolicySchema.optional(),
  prepared: z.strictObject({
    revision: ChatAgentSchema.shape.revision,
    updatedAt: ChatAgentSchema.shape.updatedAt,
    policy: BotSlackReviewPolicySchema,
  }).optional(),
});
type StoredAgent = { agent: ChatAgent; createHash: string; preparedReviewPolicy?: true };
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
function isCode(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

export class ChatAgentStoreError extends Error {
  constructor(readonly code: "agent_not_found" | "agent_conflict" | "agent_capacity" | "agent_unavailable") {
    super(code);
    this.name = "ChatAgentStoreError";
  }
}

/** Reserved definitions must match the shipped procedure even after out-of-band file edits. */
function assertRoutineDefinition(agent: ChatAgent): void {
  const reserved = isRoutineDirectBotId(agent.id);
  const recipe = ROUTINE_DIRECT_CHAT_RECIPE;
  if (reserved !== (agent.recipeRef?.recipeId === recipe.recipeId) || reserved && (
    agent.recipeRef?.version !== recipe.version || agent.recipe || agent.archived || agent.revision !== 1
    || !isAutomaticBotSelection(agent.selection) || agent.name !== recipe.name
    || agent.description !== recipe.description || agent.instructions !== recipe.instructions || agent.slackReviewPolicy !== undefined
  )) throw new ChatAgentStoreError("agent_unavailable");
}

/** Files own role definitions; Postgres only serializes writes across gateway processes. */
export class ChatAgentStore {
  private sweepTimer?: ReturnType<typeof setInterval>;
  private sweep: Promise<void> | null = null;
  // At most two open directory cursors; resume bounded batches instead of rescanning a prefix.
  private sweepRoot: Dir | null = null;
  private sweepOwner: { name: string; directory: Dir } | null = null;
  constructor(private readonly options: { homePath: string; db: Kysely<ChatDatabase>; now?: () => Date }) {}

  async bootstrap(): Promise<void> {
    await sql`CREATE TABLE IF NOT EXISTS chat_agent_owner_locks (owner_key TEXT PRIMARY KEY)`.execute(this.options.db);
    await this.sweepTemporaryFiles();
    this.sweepTimer ??= setInterval(() => {
      if (this.sweep) return;
      this.sweep = this.sweepTemporaryFiles().catch((error: unknown) => {
        console.warn("[chat-agents] Temporary file cleanup failed:", error instanceof Error ? error.name : "UnknownError");
      }).finally(() => { this.sweep = null; });
    }, 5 * 60_000);
    this.sweepTimer.unref();
  }

  async close(): Promise<void> {
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    this.sweepTimer = undefined;
    await this.sweep;
    await this.closeSweepDirectories();
  }

  private ownerKey(owner: ChatOwner): string {
    const parsed = CanonicalOwnerScopeSchema.parse(owner);
    if (parsed.type !== "personal") throw new ChatAgentStoreError("agent_unavailable");
    return digest(`${parsed.type}:${parsed.ownerId}`);
  }

  private async directory(segments: string[], create = false): Promise<string | null> {
    let current = this.options.homePath;
    for (const segment of ["agents", "custom", "chat-bots", ...segments]) {
      const target = resolveWithinHome(this.options.homePath, join(current, segment));
      if (!target) throw new ChatAgentStoreError("agent_unavailable");
      current = target;
      if (create) await mkdir(current, { recursive: true });
      let info;
      try { info = await lstat(current); } catch (error: unknown) {
        if (isCode(error, "ENOENT")) return null;
        throw error;
      }
      if (!info.isDirectory() || info.isSymbolicLink()) throw new ChatAgentStoreError("agent_unavailable");
    }
    return current;
  }

  private async withOwnerLock<T>(owner: ChatOwner, action: (trx: Transaction<ChatDatabase>) => Promise<T>): Promise<T> {
    this.ownerKey(owner);
    return this.options.db.transaction().execute(async (trx) => {
      await lockChatAgentOwner(trx, owner);
      return action(trx);
    });
  }

  private async readText(path: string, maxBytes: number): Promise<string | null> {
    let file;
    try { file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); } catch (error: unknown) {
      if (isCode(error, "ENOENT")) return null;
      if (isCode(error, "ELOOP")) throw new ChatAgentStoreError("agent_unavailable");
      throw error;
    }
    try {
      const info = await file.stat();
      if (!info.isFile() || info.size > maxBytes) throw new ChatAgentStoreError("agent_unavailable");
      const buffer = Buffer.alloc(maxBytes + 1);
      const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
      if (bytesRead > maxBytes) throw new ChatAgentStoreError("agent_unavailable");
      return buffer.subarray(0, bytesRead).toString("utf8");
    } finally { await file.close(); }
  }

  private async read(path: string): Promise<StoredAgent | null> {
    const text = await this.readText(path, MAX_FILE_BYTES);
    if (text === null) return null;
    try {
      const match = /^---\n([^\n]+)\n---\n([\s\S]*)$/.exec(text);
      if (!match) throw new ChatAgentStoreError("agent_unavailable");
      const metadata = AgentMetadataSchema.parse(JSON.parse(match[1]!));
      const { createHash, ...fields } = metadata;
      const instructions = match[2]!.endsWith("\n") ? match[2]!.slice(0, -1) : match[2]!;
      const rawPolicy = isRoutineDirectBotId(fields.id) ? null : await this.readText(path.replace(/\.md$/, ".slack-review.json"), MAX_REVIEW_POLICY_BYTES);
      const policy = rawPolicy === null ? undefined : SlackReviewPolicyFileSchema.parse(JSON.parse(rawPolicy));
      const ownedPolicy = policy?.createHash === createHash && policy.createdAt === fields.createdAt ? policy : undefined;
      const prepared = ownedPolicy?.prepared;
      const matches = prepared?.revision === fields.revision && prepared.updatedAt === fields.updatedAt;
      const slackReviewPolicy = matches ? prepared.policy : ownedPolicy?.committed;
      const agent = ChatAgentSchema.parse({ ...fields, instructions, ...(slackReviewPolicy !== undefined ? { slackReviewPolicy } : {}) });
      assertRoutineDefinition(agent);
      return { agent, createHash, ...(matches ? { preparedReviewPolicy: true } : {}) };
    } catch (error: unknown) {
      if (error instanceof SyntaxError || error instanceof z.ZodError) throw new ChatAgentStoreError("agent_unavailable");
      throw error;
    }
  }

  private async write(directory: string, value: StoredAgent, exclusive: boolean): Promise<void> {
    // Older runtimes still parse the original Markdown schema strictly.
    const { instructions, slackReviewPolicy: _policy, ...metadata } = value.agent;
    const text = `---\n${JSON.stringify({ ...metadata, createHash: value.createHash })}\n---\n${instructions}\n`;
    if (Buffer.byteLength(text) > MAX_FILE_BYTES) throw new ChatAgentStoreError("agent_unavailable");
    await this.writeText(directory, `${value.agent.id}.md`, text, exclusive);
  }

  private async writePolicy(directory: string, stored: StoredAgent, prepared?: z.infer<typeof SlackReviewPolicyFileSchema>["prepared"]) {
    const { id, createdAt, slackReviewPolicy: committed } = stored.agent;
    const text = JSON.stringify(SlackReviewPolicyFileSchema.parse({ createHash: stored.createHash, createdAt, committed, prepared }));
    if (Buffer.byteLength(text) > MAX_REVIEW_POLICY_BYTES) throw new ChatAgentStoreError("agent_unavailable");
    await this.writeText(directory, `${id}.slack-review.json`, text, false);
  }

  private async writeText(directory: string, name: string, text: string, exclusive: boolean) {
    const path = join(directory, name);
    const temporary = join(directory, `.${randomUUID()}.tmp`);
    await writeFile(temporary, text, { flag: "wx", mode: 0o600 });
    try {
      if (exclusive) await link(temporary, path);
      else await rename(temporary, path);
    } finally {
      try { await unlink(temporary); } catch (error: unknown) {
        if (!isCode(error, "ENOENT")) throw error;
      }
    }
  }

  async get(owner: ChatOwner, agentId: string): Promise<ChatAgent | null> {
    const id = ChatAgentIdSchema.parse(agentId);
    const directory = await this.directory([this.ownerKey(owner)]);
    const stored = directory ? await this.read(join(directory, `${id}.md`)) : null;
    if (stored && stored.agent.id !== id) throw new ChatAgentStoreError("agent_unavailable");
    return stored?.agent ?? null;
  }

  /** Internal creation provenance; the hash is never projected in the strict public definition DTO. */
  async matchesCreationHash(owner: ChatOwner, agentId: string, createHash: string): Promise<boolean> {
    const id = ChatAgentIdSchema.parse(agentId);
    const hash = z.string().regex(/^[a-f0-9]{64}$/).parse(createHash);
    const directory = await this.directory([this.ownerKey(owner)]);
    const stored = directory ? await this.read(join(directory, `${id}.md`)) : null;
    return stored?.agent.id === id && stored.createHash === hash;
  }

  /** Internal recovery snapshot; never returned through the public definition API. */
  async getCreationSnapshot(owner: ChatOwner, agentId: string): Promise<StoredAgent | null> {
    const id = ChatAgentIdSchema.parse(agentId);
    const directory = await this.directory([this.ownerKey(owner)]);
    const stored = directory ? await this.read(join(directory, `${id}.md`)) : null;
    if (stored && stored.agent.id !== id) throw new ChatAgentStoreError("agent_unavailable");
    return stored;
  }

  /** Explicit server recovery only. The caller holds its Chat lock in this same transaction. */
  async promoteManagedCustom(owner: ChatOwner, agentId: string, input: { baseRevision: number; createHash: string },
    transaction: Transaction<ChatDatabase>): Promise<ChatAgent> {
    if (!transaction.isTransaction) throw new ChatAgentStoreError("agent_unavailable");
    await lockChatAgentOwner(transaction, owner);
    const stored = await this.getCreationSnapshot(owner, agentId);
    if (!stored) throw new ChatAgentStoreError("agent_not_found");
    const current = stored.agent;
    if (stored.createHash !== input.createHash || current.archived || current.selection.instanceId !== "matrix_pi_default"
      || current.selection.options?.length) throw new ChatAgentStoreError("agent_conflict");
    if (isManagedCustomBot(current) && current.revision === input.baseRevision + 1) return current;
    if (current.recipeRef || current.revision !== input.baseRevision) throw new ChatAgentStoreError("agent_conflict");
    const agent = ChatAgentSchema.parse({ ...current, recipeRef: MANAGED_CUSTOM_BOT_RECIPE_REF,
      revision: current.revision + 1, updatedAt: (this.options.now?.() ?? new Date()).toISOString() });
    const directory = (await this.directory([this.ownerKey(owner)]))!;
    if (stored.preparedReviewPolicy) await this.writePolicy(directory, stored);
    await this.write(directory, { agent, createHash: stored.createHash }, false);
    return agent;
  }

  private async *definitionIds(directory: string): AsyncGenerator<string> {
    let scanned = 0;
    for await (const entry of await opendir(directory)) {
      if (++scanned > MAX_DEFINITION_DIRECTORY_ENTRIES) throw new ChatAgentStoreError("agent_capacity");
      if (/^bot_[a-z0-9]{8,64}\.md$/.test(entry.name)) yield entry.name.slice(0, -3);
    }
  }

  async list(owner: ChatOwner, includeArchived = false): Promise<ChatAgent[]> {
    const directory = await this.directory([this.ownerKey(owner)]);
    if (!directory) return [];
    const agents: ChatAgent[] = [];
    for await (const id of this.definitionIds(directory)) {
      if (isRoutineDirectBotId(id)) continue;
      const agent = await this.get(owner, id);
      if (agent && (includeArchived || !agent.archived)) agents.push(agent);
      if (agents.length > MAX_AGENTS) throw new ChatAgentStoreError("agent_capacity");
    }
    return agents.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
  }

  async findCreated(owner: ChatOwner, inputValue: CreateChatAgentRequest): Promise<ChatAgent | null> {
    const input = CreateChatAgentRequestSchema.parse(inputValue);
    const ownerKey = this.ownerKey(owner);
    const id = `bot_${digest(`${ownerKey}:${input.clientRequestId}`).slice(0, 32)}`;
    const { clientRequestId: _requestId, ...fields } = input;
    const directory = await this.directory([ownerKey]);
    const existing = directory ? await this.read(join(directory, `${id}.md`)) : null;
    if (!existing) return null;
    if (existing.agent.id !== id) throw new ChatAgentStoreError("agent_unavailable");
    if (existing.createHash !== digest(JSON.stringify(fields))) throw new ChatAgentStoreError("agent_conflict");
    return existing.agent;
  }

  async create(owner: ChatOwner, inputValue: CreateChatAgentRequest,
    resolvedRecipe?: StoredChatAgentRecipe): Promise<ChatAgent> {
    const input = CreateChatAgentRequestSchema.parse(inputValue);
    const ownerKey = this.ownerKey(owner);
    const id = `bot_${digest(`${ownerKey}:${input.clientRequestId}`).slice(0, 32)}`;
    const { clientRequestId: _requestId, ...fields } = input;
    const createHash = digest(JSON.stringify(fields));
    return this.withOwnerLock(owner, async () => {
      const directory = (await this.directory([ownerKey], true))!;
      const existing = await this.read(join(directory, `${id}.md`));
      if (existing) {
        if (existing.agent.id !== id) throw new ChatAgentStoreError("agent_unavailable");
        if (existing.createHash !== createHash) throw new ChatAgentStoreError("agent_conflict");
        return existing.agent;
      }
      if ((await this.list(owner, true)).length >= MAX_AGENTS) throw new ChatAgentStoreError("agent_capacity");
      const now = (this.options.now?.() ?? new Date()).toISOString();
      const recipe = resolvedRecipe ?? fields.recipe;
      const agent = ChatAgentSchema.parse({ ...fields, ...(recipe ? { recipe } : {}),
        id, revision: 1, archived: false, createdAt: now, updatedAt: now });
      await this.write(directory, { agent, createHash }, true);
      return agent;
    });
  }

  /**
   * Creates a recipe bot under the ID its creation operation reserved. The
   * file is created exclusively under the owner lock. A file already there
   * with the same creation hash is this bot (a retried creation); anything
   * else is a conflict. An existing bot is never replaced or deleted.
   */
  async createRecipeBot(owner: ChatOwner, input: {
    id: string;
    createHash: string;
    fields: Pick<ChatAgent, "name" | "description" | "instructions" | "selection">;
    recipe?: ChatAgent["recipe"];
    recipeRef: BotRecipeRef;
  }): Promise<ChatAgent> {
    const id = ChatAgentIdSchema.parse(input.id);
    const routine = isRoutineDirectBotId(id);
    if (routine !== (input.recipeRef.recipeId === ROUTINE_DIRECT_CHAT_RECIPE_REF.recipeId)
      || routine && (input.recipeRef.version !== ROUTINE_DIRECT_CHAT_RECIPE_REF.version || input.recipe)) {
      throw new ChatAgentStoreError("agent_conflict");
    }
    const createHash = z.string().regex(/^[a-f0-9]{64}$/).parse(input.createHash);
    const ownerKey = this.ownerKey(owner);
    return this.withOwnerLock(owner, async () => {
      const directory = (await this.directory([ownerKey], true))!;
      const existing = await this.read(join(directory, `${id}.md`));
      if (existing) {
        if (existing.agent.id !== id) throw new ChatAgentStoreError("agent_unavailable");
        if (existing.createHash !== createHash) throw new ChatAgentStoreError("agent_conflict");
        return existing.agent;
      }
      if (routine) {
        let routineBots = 0;
        for await (const existingId of this.definitionIds(directory)) {
          if (isRoutineDirectBotId(existingId) && ++routineBots >= MAX_ROUTINE_BOTS) {
            throw new ChatAgentStoreError("agent_capacity");
          }
        }
      } else if ((await this.list(owner, true)).length >= MAX_AGENTS) {
        throw new ChatAgentStoreError("agent_capacity");
      }
      const now = (this.options.now?.() ?? new Date()).toISOString();
      const agent = ChatAgentSchema.parse({ ...input.fields, ...(input.recipe ? { recipe: input.recipe } : {}), recipeRef: input.recipeRef,
        id, revision: 1, archived: false, createdAt: now, updatedAt: now });
      assertRoutineDefinition(agent);
      await this.write(directory, { agent, createHash }, true);
      return agent;
    });
  }

  /** Every saved agent counts toward the per-owner cap, archived ones included. */
  async count(owner: ChatOwner): Promise<number> {
    return (await this.list(owner, true)).length;
  }

  async update(owner: ChatOwner, agentId: string, inputValue: UpdateChatAgentRequest,
    resolvedRecipe?: StoredChatAgentRecipe): Promise<ChatAgent> {
    const id = ChatAgentIdSchema.parse(agentId);
    if (isRoutineDirectBotId(id)) throw new ChatAgentStoreError("agent_not_found");
    const { baseRevision, recipe, ...patch } = UpdateChatAgentRequestSchema.parse(inputValue);
    const update = (mayFence: boolean) => this.withOwnerLock(owner, async (trx) => {
      const directory = await this.directory([this.ownerKey(owner)]);
      const existing = directory ? await this.read(join(directory, `${id}.md`)) : null;
      if (!existing) throw new ChatAgentStoreError("agent_not_found");
      if (existing.agent.id !== id) throw new ChatAgentStoreError("agent_unavailable");
      if (existing.agent.revision !== baseRevision) throw new ChatAgentStoreError("agent_conflict");
      const { recipe: _existingRecipe, ...withoutRecipe } = existing.agent;
      const agent = ChatAgentSchema.parse({
        ...(recipe === null ? withoutRecipe : existing.agent),
        ...patch,
        ...(recipe && { recipe: resolvedRecipe ?? recipe }),
        revision: baseRevision + 1,
        updatedAt: (this.options.now?.() ?? new Date()).toISOString() });
      if (patch.archived && await fenceArchivedAgentRoute(trx, owner.ownerId, id, agent.updatedAt)) {
        // The second owner lock also protects against a replacement grant between phases.
        if (!mayFence) throw new ChatAgentStoreError("agent_conflict");
        return null;
      }
      const policy = agent.slackReviewPolicy;
      const changedPolicy = policy !== undefined && policy !== existing.agent.slackReviewPolicy;
      if (patch.slackReviewPolicy !== undefined) {
        await fenceSlackPilotReviewPolicyChange(trx, owner, id, patch.slackReviewPolicy, agent.updatedAt);
      }
      if (changedPolicy) {
        // If the Markdown rename is interrupted, the old revision sees the prior policy.
        await this.writePolicy(directory!, existing, { policy, revision: agent.revision, updatedAt: agent.updatedAt });
      } else if (existing.preparedReviewPolicy) {
        await this.writePolicy(directory!, existing);
      }
      await this.write(directory!, { agent, createHash: existing.createHash }, false);
      if (changedPolicy) await this.writePolicy(directory!, { agent, createHash: existing.createHash });
      return agent;
    });
    // Commit withdrawal before archiving the Markdown definition. An interrupted file
    // save leaves the route withdrawn, so a pending job cannot publish to an archived Agent.
    const result = await update(true) ?? await update(false);
    if (!result) throw new ChatAgentStoreError("agent_conflict");
    return result;
  }

  private async closeSweepDirectories(): Promise<void> {
    const directories = [this.sweepOwner?.directory, this.sweepRoot];
    this.sweepOwner = null;
    this.sweepRoot = null;
    await Promise.all(directories.map((directory) => directory?.close()));
  }

  private async sweepTemporaryFiles(): Promise<void> {
    try {
      const root = await this.directory([]);
      if (!root) { await this.closeSweepDirectories(); return; }
      this.sweepRoot ??= await opendir(root);
      let owners = 0;
      let files = 0;
      while (owners < 256 && files < MAX_AGENTS + 128) {
        if (!this.sweepOwner) {
          const owner = await this.sweepRoot.read();
          if (!owner) { await this.closeSweepDirectories(); return; }
          owners++;
          if (!owner.isDirectory() || !/^[a-f0-9]{64}$/.test(owner.name)) continue;
          const directory = await this.directory([owner.name]);
          if (!directory) continue;
          this.sweepOwner = { name: owner.name, directory: await opendir(directory) };
        }
        const current = this.sweepOwner;
        // Revalidate persisted cursors before accessing paths, including across timer ticks.
        const directory = await this.directory([current.name]);
        if (!directory) {
          this.sweepOwner = null;
          await current.directory.close();
          continue;
        }
        const entry = await current.directory.read();
        if (!entry) {
          this.sweepOwner = null;
          await current.directory.close();
          continue;
        }
        files++;
        if (!entry.isFile() || !/^\.[a-f0-9-]{36}\.tmp$/.test(entry.name)) continue;
        const path = join(directory, entry.name);
        try {
          const info = await lstat(path);
          if (info.isFile() && !info.isSymbolicLink() && Date.now() - info.mtimeMs > TEMP_TTL_MS) await unlink(path);
        } catch (error: unknown) { if (!isCode(error, "ENOENT")) throw error; }
      }
    } catch (error: unknown) {
      await this.closeSweepDirectories();
      throw error;
    }
  }
}
