import { BotCreationSnapshotSchema } from "@matrix-os/contracts";
/**
 * Live bindings for private bot runtimes (spec 536, research R4). A binding
 * ties a scope-runtime handle and generation to the one run it serves: owner,
 * bot, chat, task, run, workspace fingerprint, resolved model route, and the
 * capability set. The broker authorizes every frame against it; a worker can
 * never widen it. Bounded (64) with a TTL sweep before admission, like the
 * shared-AI registry it sits beside.
 */
import { RuntimeHandleSchema } from "@matrix-os/scope-runtime";
import type { ScopeRuntimeBrokerRequest } from "@matrix-os/scope-runtime/broker-protocol";
import {
  BotModelRouteSchema,
  BotRecipeRefSchema,
  BotToolCapabilitySchema,
  ChatAgentIdSchema,
  type BotModelRoute,
  type BotToolCapability,
} from "@matrix-os/contracts";
import { z } from "zod/v4";
import type { AuthorizedCollaborationContext } from "../collaboration/authority.js";
import {
  BotCredentialAccessSourceIdSchema,
  type BotCredentialAccessSourceId,
} from "./credentials.js";
import type { BotInferenceAuthorization } from "./credentials.js";

export const BOT_RUNTIME_REGISTRY_CAPACITY = 64;
/** One binding lease spans the 900 s supervisor lease plus a brief margin; live runs renew it. */
const DEFAULT_TTL_MS = 16 * 60_000;
const MAX_TTL_MS = 20 * 60_000;
const GenerationSchema = z.string().regex(/^(0|[1-9][0-9]{0,19})$/);
const ReferenceSchema = z.string().min(1).max(160).regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/);

export interface GroupBotAuthority {
  scopeId: string;
  actorId: string;
  authEpoch: number;
  authorityGeneration: number;
  authorityRuntimeId: string;
  resourceAuthEpoch?: number;
  membershipAuthEpoch?: number;
  membershipEvidenceEpoch?: string;
  sessionGeneration?: string;
}

/** Must consult the existing collaboration authority with request_ai on every call. */
export type GroupBotAuthorizer = (input: { scopeId: string; actorId: string; runId?: string; ownerId?: string; chatId?: string }) => Promise<AuthorizedCollaborationContext>;

/** Deny any change of membership/resource/runtime authority since admission. */
export async function requireGroupBotAuthority(
  input: { ownerId: string; chatId: string; runId?: string; group: Pick<GroupBotAuthority, "scopeId" | "actorId"> & Partial<GroupBotAuthority> },
  authorize: GroupBotAuthorizer | undefined,
): Promise<GroupBotAuthority> {
  if (!authorize) throw new Error("Group bot authorization unavailable");
  const current = await authorize({ scopeId: input.group.scopeId, actorId: input.group.actorId, ownerId: input.ownerId, chatId: input.chatId, ...(input.runId ? { runId: input.runId } : {}) });
  if (current.capability !== "request_ai" || current.resourceKind !== "chat"
    || current.scopeId !== input.group.scopeId || current.actorId !== input.group.actorId
    || current.ownerId !== input.ownerId || current.resourceId !== input.chatId || !current.organizationId) {
    throw new Error("Group bot authority mismatch");
  }
  const admitted: GroupBotAuthority = {
    ...(input.group.sessionGeneration ? { sessionGeneration: input.group.sessionGeneration } : {}),
    scopeId: current.scopeId, actorId: current.actorId, authEpoch: current.authEpoch,
    authorityGeneration: current.authorityGeneration, authorityRuntimeId: current.authorityRuntimeId,
    ...(current.resourceAuthEpoch !== undefined ? { resourceAuthEpoch: current.resourceAuthEpoch } : {}),
    ...(current.membershipAuthEpoch !== undefined ? { membershipAuthEpoch: current.membershipAuthEpoch } : {}),
    ...(current.membershipEvidenceEpoch !== undefined ? { membershipEvidenceEpoch: current.membershipEvidenceEpoch } : {}),
  };
  for (const key of ["authEpoch", "authorityGeneration", "authorityRuntimeId", "resourceAuthEpoch", "membershipAuthEpoch", "membershipEvidenceEpoch"] as const) {
    if (input.group[key] !== undefined && input.group[key] !== admitted[key]) throw new Error("Group bot authority changed");
  }
  return GroupBotAuthoritySchema.parse(admitted);
}

export interface BotRuntimeBinding {
  runtimeHandle: string;
  executionGeneration: string;
  ownerId: string;
  botId: string;
  chatId: string;
  taskId: string;
  runId: string;
  /** sha256 of the mounted workspace; the broker revalidates it before artifact effects. */
  rootFingerprint: string;
  route: BotModelRoute;
  accessSourceId: BotCredentialAccessSourceId;
  managedDefinitionRevision?: number;
  recipeRef?: import("@matrix-os/contracts").BotRecipeRef;
  subscription?: import("./chatgpt-plan.js").ChatGptPlanBinding;
  anthropicApi?: import("@matrix-os/contracts").MatrixAnthropicBinding;
  openaiApi?: import("@matrix-os/contracts").MatrixOpenAiBinding;
  readonlySummary?: true;
  /** SHA-256 of the server-built review reference or the staged batch plan. */
  readonlyReviewDigest?: string;
  readonlyReviewBatched?: true;
  capabilities: readonly BotToolCapability[];
  /** Funded priority for this run: a person waiting in chat, or a routine. */
  requestClass: "interactive" | "background";
  /** Absent only for private direct runs. Never supplied by the worker. */
  group?: GroupBotAuthority;
}

export interface ManagedPiRuntimeBinding extends Omit<BotRuntimeBinding, "botId" | "taskId"> {
  kind: "managed_chat";
  /** Server-validated no-tools setup source; never supplied by the worker. */
  projectSetupDraft?: { revision: number; fingerprint: string; mode?: "interview" };
  botCreation?: import("@matrix-os/contracts").BotCreationSnapshot;
  workspace: { kind: "chat_workspace" } | import("../chat/execution-root.js").ChatExecutionRootProvenance;
}
export type PiRuntimeBinding = BotRuntimeBinding | ManagedPiRuntimeBinding;
export function isManagedPiBinding(binding: PiRuntimeBinding): binding is ManagedPiRuntimeBinding {
  return "kind" in binding && binding.kind === "managed_chat";
}
export type PiInferenceIdentity = Pick<PiRuntimeBinding, "runtimeHandle" | "executionGeneration" | "runId" | "ownerId" | "chatId">;
export type PiRuntimeRenewalIdentity = PiInferenceIdentity & Pick<PiRuntimeBinding, "rootFingerprint">;
type StoredBinding = PiRuntimeBinding & { expiresAt: number; hardExpiresAt?: number; deadlineTimer?: ReturnType<typeof setTimeout>; inference: AbortController; releaseTracking?: () => void };

export class BotRuntimeRegistryError extends Error {
  constructor(readonly code: "capacity_exceeded" | "invalid_binding") {
    super(`Bot runtime registry refused the binding: ${code}`);
    this.name = "BotRuntimeRegistryError";
  }
}

const GroupBotAuthoritySchema = z.object({
  sessionGeneration: z.string().regex(/^[1-9][0-9]{0,18}$/).optional(),
  scopeId: z.string().min(1).max(160), actorId: ReferenceSchema,
  authEpoch: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  authorityGeneration: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  authorityRuntimeId: ReferenceSchema,
  resourceAuthEpoch: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  membershipAuthEpoch: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  membershipEvidenceEpoch: z.string().regex(/^[0-9]{1,20}$/).optional(),
}).strict();

const BindingSchema = z.object({
  runtimeHandle: RuntimeHandleSchema,
  executionGeneration: GenerationSchema,
  ownerId: ReferenceSchema,
  botId: ChatAgentIdSchema,
  chatId: ReferenceSchema,
  taskId: ReferenceSchema,
  runId: z.string().regex(/^run_[A-Za-z0-9_-]{1,128}$/),
  rootFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  route: BotModelRouteSchema,
  accessSourceId: BotCredentialAccessSourceIdSchema,
  recipeRef: BotRecipeRefSchema.optional(),
  managedDefinitionRevision: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER).optional(),
  subscription: z.object({peerId: z.uuid(), accountId: ReferenceSchema, computerId: ReferenceSchema, grantRevision: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER)}).strict().optional(),
  openaiApi: z.object({ connectionRevision: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER), credentialGeneration: z.uuid() }).strict().optional(),
  anthropicApi: z.object({ connectionRevision: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER), credentialGeneration: z.uuid() }).strict().optional(),
  readonlySummary: z.literal(true).optional(),
  readonlyReviewDigest: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  readonlyReviewBatched: z.literal(true).optional(),
  capabilities: z.array(BotToolCapabilitySchema).max(16),
  requestClass: z.enum(["interactive", "background"]),
  group: GroupBotAuthoritySchema.optional(),
}).strict();

const ManagedBindingSchema = BindingSchema.omit({ botId: true, taskId: true }).extend({
  kind: z.literal("managed_chat"),
  projectSetupDraft: z.object({ revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    fingerprint: z.string().regex(/^[a-f0-9]{64}$/), mode: z.literal("interview").optional() }).strict().optional(),
  botCreation: BotCreationSnapshotSchema.optional(),
  workspace: z.union([
    z.object({ kind: z.literal("chat_workspace") }).strict(),
    z.object({ ref: z.union([
      z.object({ kind: z.literal("project"), projectId: ReferenceSchema }).strict(),
      z.object({ kind: z.literal("worktree"), projectId: ReferenceSchema, worktreeId: ReferenceSchema }).strict(),
    ]), fingerprint: z.string().regex(/^[a-f0-9]{64}$/) }).strict(),
  ]),
}).strict();

/** The broker action each model API uses; a route never reaches another. */
const INFERENCE_ACTION: Readonly<Record<BotModelRoute["api"], string>> = {
  "anthropic-messages": "inference.messages",
  "openai-responses": "inference.responses",
  "openai-completions": "inference.chat_completions",
};

export class BotRuntimeRegistry {
  private readonly entries = new Map<string, StoredBinding>();
  private readonly now: () => number;
  private readonly capacity: number;
  private readonly ttlMs: number;

  constructor(options: { now?: () => number; capacity?: number; ttlMs?: number } = {}) {
    this.now = options.now ?? Date.now;
    this.capacity = Math.max(1, Math.min(Math.trunc(options.capacity ?? BOT_RUNTIME_REGISTRY_CAPACITY), BOT_RUNTIME_REGISTRY_CAPACITY));
    this.ttlMs = Math.max(1, Math.min(Math.trunc(options.ttlMs ?? DEFAULT_TTL_MS), MAX_TTL_MS));
  }

  get size(): number {
    this.sweep();
    return this.entries.size;
  }

  /** Recovery cannot change execution identity while any live workload still owns this Chat. */
  hasChatRuntime(ownerId: string, chatId: string): boolean {
    this.sweep();
    for (const entry of this.entries.values()) if (entry.ownerId === ownerId && entry.chatId === chatId) return true;
    return false;
  }

  /** Expired bindings are swept before the capacity check, so stale runs never block admission. */
  bind(input: PiRuntimeBinding, releaseTracking?: () => void): void {
    if (input.readonlyReviewDigest && !input.readonlySummary || input.readonlyReviewBatched && !input.readonlyReviewDigest) {
      throw new BotRuntimeRegistryError("invalid_binding");
    }
    if (input.readonlySummary && (isManagedPiBinding(input) || input.group || input.capabilities.length || input.requestClass !== "interactive" || input.route.maxOutputTokens > 2048)) throw new BotRuntimeRegistryError("invalid_binding");

    const parsed = (isManagedPiBinding(input) ? ManagedBindingSchema : BindingSchema).safeParse(input);
    if (!parsed.success || !isManagedPiBinding(parsed.data) && parsed.data.capabilities.includes("routine.cli") || (parsed.data.accessSourceId === "matrix_chatgpt_plan") !== Boolean(parsed.data.subscription)
      || parsed.data.subscription && parsed.data.route.api !== "openai-responses"
      || (parsed.data.accessSourceId === "owner_openai_key") !== Boolean(parsed.data.openaiApi)
      || parsed.data.openaiApi && (parsed.data.route.api === "anthropic-messages" || parsed.data.subscription || parsed.data.anthropicApi)
      || parsed.data.anthropicApi && (parsed.data.accessSourceId !== "owner_anthropic_key" || parsed.data.route.api !== "anthropic-messages" || parsed.data.subscription)) throw new BotRuntimeRegistryError("invalid_binding");
    if (isManagedPiBinding(parsed.data) && parsed.data.projectSetupDraft
      && (parsed.data.capabilities.length !== 0 || parsed.data.group !== undefined || parsed.data.requestClass !== "interactive"
        || !("ref" in parsed.data.workspace) || parsed.data.workspace.ref.kind !== "project")) throw new BotRuntimeRegistryError("invalid_binding");
    if (parsed.data.capabilities.includes("bot.settings.propose")
      && (isManagedPiBinding(parsed.data) || parsed.data.requestClass !== "interactive" || parsed.data.group || parsed.data.readonlySummary)) {
      throw new BotRuntimeRegistryError("invalid_binding");
    }
    const draft = isManagedPiBinding(parsed.data) ? parsed.data.botCreation : undefined;
    if (parsed.data.capabilities.includes("bot.creation.propose") !== Boolean(draft)
      || draft && (parsed.data.capabilities.length !== 1 || parsed.data.accessSourceId !== "matrix_included"
        || parsed.data.recipeRef || parsed.data.managedDefinitionRevision || parsed.data.subscription || parsed.data.anthropicApi || parsed.data.openaiApi
        || !isManagedPiBinding(parsed.data) || !("kind" in parsed.data.workspace))) throw new BotRuntimeRegistryError("invalid_binding");
    this.sweep();
    if (!this.entries.has(parsed.data.runtimeHandle) && this.entries.size >= this.capacity) {
      throw new BotRuntimeRegistryError("capacity_exceeded");
    }
    this.release(parsed.data.runtimeHandle);
    this.entries.set(parsed.data.runtimeHandle, { ...parsed.data, expiresAt: this.now() + this.ttlMs, inference: new AbortController(), ...(releaseTracking ? { releaseTracking } : {}) });
  }

  /** The binding for a frame's runtime and generation; a stale generation never matches. */
  lookup(input: { runtimeHandle: string; executionGeneration: string }): PiRuntimeBinding | null {
    const runtimeHandle = RuntimeHandleSchema.safeParse(input.runtimeHandle);
    const generation = GenerationSchema.safeParse(input.executionGeneration);
    if (!runtimeHandle.success || !generation.success) return null;
    this.sweep();
    const entry = this.entries.get(runtimeHandle.data);
    if (!entry || entry.executionGeneration !== generation.data) return null;
    const { expiresAt: _expiresAt, hardExpiresAt: _hardExpiresAt, deadlineTimer: _deadlineTimer, inference: _inference, releaseTracking: _releaseTracking, ...binding } = entry;
    return structuredClone(binding);
  }

  /** Bot frames must also name the bound run. */
  lookupRun(input: { runtimeHandle: string; executionGeneration: string; runId: string }): PiRuntimeBinding | null {
    const binding = this.lookup(input);
    return binding && binding.runId === input.runId ? binding : null;
  }

  /** Extend only the original live run. Renewal never changes authority or its cancellation signal. */
  renew(input: PiRuntimeRenewalIdentity): boolean {
    const runtimeHandle = RuntimeHandleSchema.safeParse(input.runtimeHandle);
    const generation = GenerationSchema.safeParse(input.executionGeneration);
    if (!runtimeHandle.success || !generation.success) return false;
    this.sweep();
    const entry = this.entries.get(runtimeHandle.data);
    if (!entry || entry.inference.signal.aborted || entry.executionGeneration !== generation.data
      || entry.ownerId !== input.ownerId || entry.chatId !== input.chatId || entry.runId !== input.runId
      || entry.rootFingerprint !== input.rootFingerprint) return false;
    entry.expiresAt = Math.min(this.now() + this.ttlMs, entry.hardExpiresAt ?? Infinity);
    return true;
  }

  /** A pinned grant may shorten this exact run's lifetime; heartbeats cannot extend it. */
  limitLifetime(input: PiInferenceIdentity, deadline: number): boolean {
    const binding = this.lookupRun(input);
    if (!binding || binding.ownerId !== input.ownerId || binding.chatId !== input.chatId || !Number.isSafeInteger(deadline)) return false;
    const entry = this.entries.get(binding.runtimeHandle)!;
    if (deadline <= this.now()) { this.release(binding.runtimeHandle); return false; }
    if (entry.hardExpiresAt !== undefined && entry.hardExpiresAt <= deadline) return true;
    entry.hardExpiresAt = deadline;
    entry.expiresAt = Math.min(entry.expiresAt, deadline);
    if (entry.deadlineTimer) clearTimeout(entry.deadlineTimer);
    entry.deadlineTimer = setTimeout(() => {
      if (this.entries.get(binding.runtimeHandle) === entry) this.release(binding.runtimeHandle);
    }, Math.min(deadline - this.now(), 2_147_483_647));
    entry.deadlineTimer.unref?.();
    return true;
  }

  /** Private run lifetime; never exposed in serialized runtime bindings. */
  inferenceSignal(input: PiInferenceIdentity): AbortSignal | null {
    const binding = this.lookupRun(input);
    if (!binding || binding.ownerId !== input.ownerId || binding.chatId !== input.chatId) return null;
    return this.entries.get(binding.runtimeHandle)!.inference.signal;
  }

  /** Stop inference immediately, retaining terminal event/session authority until release. */
  cancelInference(input: PiInferenceIdentity): void {
    if (this.inferenceSignal(input)) this.entries.get(input.runtimeHandle)!.inference.abort();
  }

  /** Changing this explicit source stops inference while retaining terminal/session delivery. */
  cancelAnthropicInference(): void {
    this.sweep();
    for (const entry of this.entries.values()) if (entry.anthropicApi) entry.inference.abort();
  }

  cancelOpenAiInference(): void {
    this.sweep();
    for (const entry of this.entries.values()) if (entry.openaiApi) entry.inference.abort();
  }

  /** Inference only on the route's own action and model; bot runtimes never use egress. */
  authorize(input: {
    runtimeHandle: string;
    executionGeneration: string;
    action: ScopeRuntimeBrokerRequest["action"] | "inference.chat_completions";
    modelId?: string;
  }): BotInferenceAuthorization {
    const entry = this.lookup(input);
    if (!entry || input.action !== INFERENCE_ACTION[entry.route.api]
      || (input.modelId !== undefined && input.modelId !== entry.route.modelId)) {
      return { allowed: false };
    }
    return {
      allowed: true,
      accessSourceId: entry.accessSourceId,
      allowedModelIds: [entry.route.modelId],
      allowedEgressOrigins: [],
    };
  }

  release(runtimeHandleInput: string): void {
    const runtimeHandle = RuntimeHandleSchema.safeParse(runtimeHandleInput);
    if (runtimeHandle.success) {
      const entry = this.entries.get(runtimeHandle.data);
      this.entries.delete(runtimeHandle.data);
      if (entry?.deadlineTimer) clearTimeout(entry.deadlineTimer);
      entry?.inference.abort();
      try { entry?.releaseTracking?.(); }
      catch (error: unknown) { console.warn("[bots] runtime tracking release failed", error instanceof Error ? error.name : "UnknownError"); }
    }
  }

  shutdown(): void {
    for (const handle of [...this.entries.keys()]) this.release(handle);
  }

  private sweep(): void {
    const now = this.now();
    for (const [handle, entry] of this.entries) {
      if (entry.expiresAt <= now) {
        this.release(handle);
      }
    }
  }
}
