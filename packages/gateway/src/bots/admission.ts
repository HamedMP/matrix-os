import { untilAborted } from "./broker-actions.js";
import type { CollaborationRevocationEnforcer, SandboxRuntimeRegistry } from "../collaboration/revocation-enforcer.js";
/**
 * Private bot admission (spec 536, research R4). A private bot run needs no
 * collaboration scope: the owner principal must own the bot's live direct
 * chat, the bot's workspace must resolve (no links, fingerprinted), and the
 * run is launched under the bot profile with a manifest whose scope handle
 * is derived from the owner and bot. The runtime is then bound in the bot
 * registry, which the broker checks on every frame. Shared routes cannot
 * address a private handle: no collaboration scope uses this namespace.
 */
import { lstat, realpath } from "node:fs/promises";
import { isAllowedSandboxRoot } from "../collaboration/shared-ai-runtime.js";
import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { CanonicalChatExecutionRootRef, BotModelRoute, BotToolCapability } from "@matrix-os/contracts";
import {
  SCOPE_RUNTIME_BOT_ADAPTER_ID,
  SCOPE_RUNTIME_BOT_HARNESS_VERSION,
  SCOPE_RUNTIME_BOT_PROFILE_ID,
  SCOPE_RUNTIME_MANAGED_PI_PROFILE_ID,
} from "@matrix-os/scope-runtime/bot-profile";
import type { ScopeRuntimeSandboxManifest } from "@matrix-os/scope-runtime";
import type { ChatExecutionRootResolver } from "../chat/execution-root.js";
import { ChatExecutionRootError } from "../chat/execution-root.js";
import type { BotCredentialAccessSourceId } from "./credentials.js";
import type { ScopeRuntimeHost } from "../scope-runtime-host/index.js";
import { ScopeRuntimeClientError } from "../collaboration/scope-runtime-client.js";
import type { BotExecutor } from "./repositories/shared.js";
import { requireGroupBotAuthority, type GroupBotAuthorizer, BotRuntimeRegistry, BotRuntimeRegistryError, isManagedPiBinding, type BotRuntimeBinding } from "./runtime-registry.js";
import { startRuntimeHeartbeat } from "./runtime-heartbeat.js";
import { groupBotScopeHandle } from "./group-scope-handle.js";
import { assertSharedRuntimeStopped, type SharedRuntimeBinding, type SharedRuntimeIdentity } from "../collaboration/shared-runtime-binding.js";

export type BotAdmissionErrorCode = "not_found" | "invalid_root" | "root_changed" | "unavailable" | "capacity_exceeded";

/** Allowlisted admission failures; callers map them to task blocked reasons. */
export class BotAdmissionError extends Error {
  constructor(readonly code: BotAdmissionErrorCode) {
    super(`Bot admission failed: ${code}`);
    this.name = "BotAdmissionError";
  }
}

export class GroupBotCleanupUnconfirmedError extends Error {
  constructor(cause?: unknown) {
    super("Group Bot runtime cleanup is unconfirmed", { cause });
    this.name = "GroupBotCleanupUnconfirmedError";
  }
}

/** `scope_` and the first 32 hex of sha256("bot-private:" + owner + ":" + bot). */
export function privateBotScopeHandle(ownerId: string, botId: string): string {
  return `scope_${createHash("sha256").update(`bot-private:${ownerId}:${botId}`).digest("hex").slice(0, 32)}`;
}

export interface GroupBotRevocation {
  runtimes: Pick<SandboxRuntimeRegistry, "bind" | "release">;
  revocations: Pick<CollaborationRevocationEnforcer, "isRevoked">;
}

export interface GroupBotRunRequest {
  scopeId: string;
  actorId: string;
  /** A root resolved from shared Chat authority, never the personal bot workspace. */
  executionRoot: Exclude<CanonicalChatExecutionRootRef, { kind: "bot_workspace" }>;
  executionRootFingerprint: string;
  sessionGeneration: string;
}

export interface PrivateBotRunRequest {
  ownerId: string;
  botId: string;
  chatId: string;
  taskId: string;
  runId: string;
  route: BotModelRoute;
  accessSourceId: BotCredentialAccessSourceId;
  managedDefinitionRevision?: number;
  recipeRef?: import("@matrix-os/contracts").BotRecipeRef;
  subscription?: import("./chatgpt-plan.js").ChatGptPlanBinding;
  anthropicApi?: import("@matrix-os/contracts").MatrixAnthropicBinding;
  openaiApi?: import("@matrix-os/contracts").MatrixOpenAiBinding;
  capabilities: readonly BotToolCapability[];
  requestClass: "interactive" | "background";
  /** The fingerprint stored with the task; a drift blocks the run as `root_changed`. */
  expectedRootFingerprint?: string;
  group?: GroupBotRunRequest;
  recordHostedLaunch?: import("../chat/provider-adapter.js").CanonicalProviderRunInput["recordSharedBotHostedLaunch"];
  /** Internal lifecycle fence; never supplied by a client payload. */
  signal?: AbortSignal;
}

export interface AdmittedBotRuntime {
  runtimeHandle: string;
  executionGeneration: string;
  rootFingerprint: string;
  stopGroup?: () => Promise<void>;
}

export function createPrivateBotAdmission(deps: {
  db: BotExecutor;
  host: Pick<ScopeRuntimeHost, "client" | "available">;
  roots: Pick<ChatExecutionRootResolver, "resolve">;
  registry: BotRuntimeRegistry;
  authorizeGroup?: GroupBotAuthorizer;
  getGroupRevocation?(): GroupBotRevocation | undefined;
  /** Trusted owner home; group mounts are restricted to its managed shared roots. */
  homePath?: string;
}) {
  const heartbeats = new Map<string, ReturnType<typeof startRuntimeHeartbeat>>();
  async function ownsChat(input: { ownerId: string; botId: string; chatId: string; group?: { scopeId: string } }): Promise<boolean> {
    let query = deps.db.selectFrom("bot_chat_bindings as binding")
      .innerJoin("chats as chat", "chat.id", "binding.chat_id")
      .select("binding.chat_id")
      .where("binding.owner_id", "=", input.ownerId).where("binding.bot_id", "=", input.botId)
      .where("binding.chat_id", "=", input.chatId).where("binding.kind", "=", input.group ? "group" : "direct")
      .where("binding.removed_at", "is", null)
      .where("chat.owner_type", "=", "personal").where("chat.owner_id", "=", input.ownerId)
      .where("chat.lifecycle", "=", "active");
    if (!input.group) query = query.where("chat.collaboration", "is", null);
    return await query.executeTakeFirst() !== undefined;
  }

  async function renew(binding: BotRuntimeBinding, renewalSignal?: AbortSignal, executionRoot?: CanonicalChatExecutionRootRef): Promise<void> {
    const assertActive = () => { if (renewalSignal?.aborted) throw new BotAdmissionError("not_found"); };
    assertActive();
    const owned = deps.registry.lookupRun(binding);
    if (!owned || isManagedPiBinding(owned) || !isDeepStrictEqual(owned, binding)) throw new BotAdmissionError("not_found");
    const pinned: BotRuntimeBinding = owned;
    if (pinned.group && (!executionRoot || !["project", "worktree"].includes(executionRoot.kind))) throw new BotAdmissionError("invalid_root");
    const revocation = pinned.group ? deps.getGroupRevocation?.() : undefined;
    const groupSignal = pinned.group ? AbortSignal.any([AbortSignal.timeout(10_000), ...(renewalSignal ? [renewalSignal] : [])]) : undefined;
    const wait = <T>(work: () => Promise<T>): Promise<T> => groupSignal ? untilAborted(work(), groupSignal) : work();
    async function assertChat(): Promise<void> {
      if (!await wait(() => ownsChat(pinned))) throw new BotAdmissionError("not_found");
      if (pinned.group) {
        const current = deps.getGroupRevocation?.();
        if (!current || current.runtimes !== revocation?.runtimes || current.revocations !== revocation?.revocations) throw new BotAdmissionError("unavailable");
        if (current.revocations.isRevoked(pinned.group.scopeId, pinned.group.actorId)) throw new BotAdmissionError("not_found");
        try { await wait(() => requireGroupBotAuthority({ ownerId: pinned.ownerId, chatId: pinned.chatId, runId: pinned.runId, group: pinned.group! }, deps.authorizeGroup)); }
        catch (error: unknown) {
          if (error instanceof BotAdmissionError) throw error;
          console.warn("[bots] group renewal denied:", error instanceof Error ? error.name : "UnknownError");
          throw new BotAdmissionError("not_found");
        }
      }
      assertActive();
    }
    const inferenceSignal = deps.registry.inferenceSignal(pinned);
    if (!inferenceSignal || inferenceSignal.aborted) throw new BotAdmissionError("not_found");
    if (!deps.host.available) throw new BotAdmissionError("unavailable");
    async function assertRoot(): Promise<void> {
      try {
        const root = await wait(() => deps.roots.resolve({ type: "personal", ownerId: pinned.ownerId }, pinned.group ? executionRoot! : { kind: "bot_workspace", botId: pinned.botId }));
        if (pinned.group) {
          if (!deps.homePath) throw new BotAdmissionError("unavailable");
          const [home, candidate, stats] = await wait(() => Promise.all([realpath(deps.homePath!), realpath(root.primaryWorkspaceRoot), lstat(root.primaryWorkspaceRoot)]));
          if (!stats.isDirectory() || stats.isSymbolicLink() || candidate !== root.primaryWorkspaceRoot || !isAllowedSandboxRoot(home, candidate)) throw new BotAdmissionError("invalid_root");
        }
        assertActive();
        if (root.fingerprint !== pinned.rootFingerprint) throw new BotAdmissionError("root_changed");
      } catch (error: unknown) {
        if (error instanceof ChatExecutionRootError) {
          throw new BotAdmissionError(error.code === "validation_unavailable" ? "unavailable" : "invalid_root");
        }
        throw error;
      }
    }
    await assertChat();
    assertActive();
    await assertRoot();
    assertActive();
    await assertChat();
    assertActive();
    if (inferenceSignal.aborted) throw new BotAdmissionError("not_found");
    try {
      await deps.host.client.renewRuntime({ runtimeHandle: pinned.runtimeHandle, executionGeneration: pinned.executionGeneration,
        ...(renewalSignal ? { signal: renewalSignal } : {}) });
    } catch (error: unknown) {
      assertActive();
      if (error instanceof ScopeRuntimeClientError) throw new BotAdmissionError("unavailable");
      throw error;
    }
    assertActive();
    if (inferenceSignal.aborted) throw new BotAdmissionError("not_found");
    await assertRoot();
    assertActive();
    await assertChat();
    assertActive();
    if (inferenceSignal.aborted || !deps.registry.renew(pinned)) throw new BotAdmissionError("not_found");
  }

  /** Abort renewal and unbind immediately, then drain briefly before host stop. */
  async function revokeRuntime(runtimeHandle: string): Promise<void> {
    const heartbeat = heartbeats.get(runtimeHandle);
    heartbeats.delete(runtimeHandle);
    const stopped = heartbeat?.stop();
    deps.registry.release(runtimeHandle);
    await stopped;
  }

  async function release(runtimeHandle: string): Promise<void> {
    await revokeRuntime(runtimeHandle);
    try {
      await deps.host.client.stopRuntime({ runtimeHandle });
    } catch (error: unknown) {
      if (!(error instanceof ScopeRuntimeClientError)) throw error;
      console.warn("[bots] bot runtime stop failed:", error.code);
    }
  }

  function groupProfileSupportsLaunch(): boolean {
    const capability = deps.host.client.profileCapability(SCOPE_RUNTIME_MANAGED_PI_PROFILE_ID);
    return capability.available && capability.sandbox?.workloads.includes("bot_agent") === true
      && capability.supportedAdapters.some(adapter => adapter.adapterId === SCOPE_RUNTIME_BOT_ADAPTER_ID
        && adapter.harnessVersion === SCOPE_RUNTIME_BOT_HARNESS_VERSION && adapter.workloads.includes("bot_agent"));
  }

  async function stopBound(binding: SharedRuntimeBinding, known?: SharedRuntimeIdentity): Promise<void> {
    try {
      await assertSharedRuntimeStopped(deps.host.client, binding, known);
    } catch (error: unknown) {
      throw new GroupBotCleanupUnconfirmedError(error);
    }
  }

  async function groupWait<T>(input: PrivateBotRunRequest, work: () => Promise<T>): Promise<T> {
    if (!input.group) return work();
    const signal = AbortSignal.any([AbortSignal.timeout(10_000), ...(input.signal ? [input.signal] : [])]);
    try {
      signal.throwIfAborted();
      const value = await untilAborted(work(), signal);
      signal.throwIfAborted();
      return value;
    } catch (error: unknown) {
      if (signal.aborted) throw new BotAdmissionError("unavailable");
      throw error;
    }
  }

  return {
    renew,
    startRenewal(binding: BotRuntimeBinding, onFailure: (error: unknown) => void, executionRoot?: CanonicalChatExecutionRootRef): { stop(): Promise<void> } {
      const owned = deps.registry.lookupRun(binding);
      if (!owned || isManagedPiBinding(owned) || !isDeepStrictEqual(owned, binding)
        || deps.registry.inferenceSignal(owned)?.aborted !== false) throw new BotAdmissionError("not_found");
      if (heartbeats.has(binding.runtimeHandle)) throw new BotAdmissionError("unavailable");
      if (heartbeats.size >= 64) throw new BotAdmissionError("capacity_exceeded");
      const heartbeat = startRuntimeHeartbeat(signal => renew(binding, signal, executionRoot), error => {
        if (heartbeats.get(binding.runtimeHandle) === heartbeat) heartbeats.delete(binding.runtimeHandle);
        onFailure(error);
      });
      heartbeats.set(binding.runtimeHandle, heartbeat);
      return {
        async stop() {
          if (heartbeats.get(binding.runtimeHandle) === heartbeat) heartbeats.delete(binding.runtimeHandle);
          await heartbeat.stop();
        },
      };
    },
    /**
     * Launches a sandboxed bot runtime for one run. On any failure after the
     * runtime starts, it is stopped before the error is returned, so no
     * unbound runtime is left running.
     */
    async admit(input: PrivateBotRunRequest): Promise<AdmittedBotRuntime> {
      if (!deps.host.available) throw new BotAdmissionError("unavailable");
      if (!await groupWait(input, () => ownsChat(input))) throw new BotAdmissionError("not_found");
      let group;
      let revocation: GroupBotRevocation | undefined;
      if (input.group) {
        revocation = deps.getGroupRevocation?.();
        if (!revocation) throw new BotAdmissionError("unavailable");
        if (revocation.revocations.isRevoked(input.group.scopeId, input.group.actorId)) throw new BotAdmissionError("not_found");
        if (!deps.authorizeGroup) throw new BotAdmissionError("unavailable");
        try {
          group = await groupWait(input, () => requireGroupBotAuthority({ ownerId: input.ownerId, chatId: input.chatId, runId: input.runId, group: input.group! }, deps.authorizeGroup));
        } catch (error: unknown) {
          if (error instanceof BotAdmissionError) throw error;
          console.warn("[bots] group admission denied:", error instanceof Error ? error.name : "UnknownError");
          throw new BotAdmissionError("not_found");
        }
        if (!/^[1-9][0-9]{0,18}$/.test(input.group.sessionGeneration)) throw new BotAdmissionError("not_found");
        if (!["project", "worktree"].includes(input.group.executionRoot.kind)) throw new BotAdmissionError("invalid_root");
        if (input.capabilities.some((capability) => !["integration.inventory", "integration.call"].includes(capability))) throw new BotAdmissionError("not_found");
      }
      let root: Awaited<ReturnType<typeof deps.roots.resolve>>;
      try {
        root = await groupWait(input, () => deps.roots.resolve({ type: "personal", ownerId: input.ownerId }, input.group?.executionRoot ?? { kind: "bot_workspace", botId: input.botId }));
      } catch (error: unknown) {
        if (error instanceof ChatExecutionRootError) {
          throw new BotAdmissionError(error.code === "validation_unavailable" ? "unavailable" : "invalid_root");
        }
        throw error;
      }
      if (input.group) {
        if (!deps.homePath) throw new BotAdmissionError("unavailable");
        try {
          const [home, candidate, stats] = await groupWait(input, () => Promise.all([realpath(deps.homePath!), realpath(root.primaryWorkspaceRoot), lstat(root.primaryWorkspaceRoot)]));
          if (!stats.isDirectory() || stats.isSymbolicLink() || candidate !== root.primaryWorkspaceRoot || !isAllowedSandboxRoot(home, candidate)) throw new BotAdmissionError("invalid_root");
        } catch (error: unknown) {
          if (error instanceof BotAdmissionError) throw error;
          throw new BotAdmissionError(error instanceof Error && "code" in error && ["ENOENT", "ENOTDIR", "EACCES"].includes(String(error.code)) ? "invalid_root" : "unavailable");
        }
      }
      if (input.group && (!/^[a-f0-9]{64}$/.test(input.group.executionRootFingerprint)
        || input.group.executionRootFingerprint !== root.fingerprint)) throw new BotAdmissionError("root_changed");
      if (input.expectedRootFingerprint !== undefined && input.expectedRootFingerprint !== root.fingerprint) {
        throw new BotAdmissionError("root_changed");
      }
      const scopeHandle = group
        ? groupBotScopeHandle(input.ownerId, group.scopeId, input.chatId, input.botId)
        : privateBotScopeHandle(input.ownerId, input.botId);
      const binding: SharedRuntimeBinding | undefined = group ? {
        ownerType: "personal", ownerId: input.ownerId, scopeHandle, chatId: input.chatId, runId: input.runId,
      } : undefined;
      const manifest: ScopeRuntimeSandboxManifest = {
        version: 1,
        scopeHandle,
        actorId: input.group?.actorId ?? input.botId,
        worktree: { hostPath: root.primaryWorkspaceRoot, mode: "rw", fingerprint: root.fingerprint },
        network: "broker_only",
      };
      if (input.group && input.signal?.aborted) throw new BotAdmissionError("unavailable");
      if (binding && input.recordHostedLaunch) {
        if (!groupProfileSupportsLaunch()) throw new BotAdmissionError("unavailable");
        await input.recordHostedLaunch("possibly_submitted");
        // Recheck synchronously before createRuntime: its local preflight uses the same cached profile.
        if (input.signal?.aborted || !groupProfileSupportsLaunch()) {
          await input.recordHostedLaunch("not_submitted");
          throw new BotAdmissionError("unavailable");
        }
      }
      let runtime: SharedRuntimeIdentity;
      try {
        const { runtimeHandle, executionGeneration } = await deps.host.client.createRuntime({
          scopeHandle,
          ...(binding ? { binding } : {}),
          // Shared roots use the independently pinned managed Pi mount policy.
          // Private recipes retain their bots-only profile and root restriction.
          profileId: group ? SCOPE_RUNTIME_MANAGED_PI_PROFILE_ID : SCOPE_RUNTIME_BOT_PROFILE_ID,
          workload: "bot_agent",
          adapterId: SCOPE_RUNTIME_BOT_ADAPTER_ID,
          harnessVersion: SCOPE_RUNTIME_BOT_HARNESS_VERSION,
          sandbox: manifest,
        });
        runtime = { runtimeHandle, executionGeneration };
      } catch (error: unknown) {
        // Both client rejections are issued before opening a request socket.
        if (binding && error instanceof ScopeRuntimeClientError && (error.code === "client_capacity" || error.code === "client_closed")) {
          await input.recordHostedLaunch?.("not_submitted");
          throw new BotAdmissionError(error.code === "client_capacity" ? "capacity_exceeded" : "unavailable");
        }
        if (binding) await stopBound(binding);
        if (error instanceof ScopeRuntimeClientError) throw new BotAdmissionError("unavailable");
        throw error;
      }
      // Revocation and normal teardown share one in-flight proof for this generation.
      let stopping: Promise<void> | undefined;
      const stopGroup = binding ? () => stopping ??= (async () => {
        await revokeRuntime(runtime.runtimeHandle);
        await stopBound(binding, runtime);
      })().catch((error: unknown) => {
        stopping = undefined;
        throw error;
      }) : undefined;
      try {
        // Provisioning awaits external work; authority may have changed since preflight.
        // Revoke broker authority and confirm physical exit before releasing a group launch.
        if (!await groupWait(input, () => ownsChat(input))) throw new BotAdmissionError("not_found");
        // Recheck after launch; membership can be revoked while runtime creation waits.
        if (group) await groupWait(input, () => requireGroupBotAuthority({ ownerId: input.ownerId, chatId: input.chatId, runId: input.runId, group: group! }, deps.authorizeGroup));
        if (group) {
          const current = deps.getGroupRevocation?.();
          if (!current || current.runtimes !== revocation?.runtimes || current.revocations !== revocation?.revocations) throw new BotAdmissionError("unavailable");
          if (current.revocations.isRevoked(group.scopeId, group.actorId)) throw new BotAdmissionError("not_found");
        }
        if (input.group && input.signal?.aborted) throw new BotAdmissionError("unavailable");
        // No await from the final revocation guard through both registry bindings.
        deps.registry.bind({
          runtimeHandle: runtime.runtimeHandle,
          executionGeneration: runtime.executionGeneration,
          ownerId: input.ownerId,
          botId: input.botId,
          chatId: input.chatId,
          taskId: input.taskId,
          runId: input.runId,
          rootFingerprint: root.fingerprint,
          route: input.route,
          accessSourceId: input.accessSourceId,
          ...(input.recipeRef ? { recipeRef: input.recipeRef } : {}),
          ...(input.managedDefinitionRevision !== undefined ? { managedDefinitionRevision: input.managedDefinitionRevision } : {}),
          ...(input.subscription ? { subscription: input.subscription } : {}),
          ...(input.anthropicApi ? { anthropicApi: input.anthropicApi } : {}), ...(input.openaiApi ? { openaiApi: input.openaiApi } : {}),
          capabilities: input.capabilities,
          requestClass: input.requestClass,
          ...(group ? { group } : {}),
        }, group ? () => revocation!.runtimes.release(runtime.runtimeHandle) : undefined);
        if (group) revocation!.runtimes.bind({ scopeId: group.scopeId, actorId: group.actorId, runtimeHandle: runtime.runtimeHandle,
          onStop: () => deps.registry.release(runtime.runtimeHandle), stop: stopGroup });
      } catch (error: unknown) {
        await (stopGroup?.() ?? release(runtime.runtimeHandle));
        if (error instanceof BotRuntimeRegistryError && error.code === "capacity_exceeded") {
          throw new BotAdmissionError("capacity_exceeded");
        }
        throw error;
      }
      return { ...runtime, rootFingerprint: root.fingerprint, ...(stopGroup ? { stopGroup } : {}) };
    },
    release,
    ownsDirectChat: ({ ownerId, botId, chatId }: { ownerId: string; botId: string; chatId: string }) => ownsChat({ ownerId, botId, chatId }),
  };
}

export type PrivateBotAdmission = ReturnType<typeof createPrivateBotAdmission>;
