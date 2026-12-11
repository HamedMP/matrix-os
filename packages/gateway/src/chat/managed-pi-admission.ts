import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { lstat } from "node:fs/promises";
import { MATRIX_PI_CHATGPT_PLAN_INSTANCE_ID, ChatRunContextSchema, ProjectSetupDraftSchema, CanonicalChatExecutionRootRefSchema, CanonicalChatModelSelectionSchema, type BotToolCapability } from "@matrix-os/contracts";
import { SCOPE_RUNTIME_BOT_ADAPTER_ID, SCOPE_RUNTIME_BOT_HARNESS_VERSION, SCOPE_RUNTIME_MANAGED_PI_PROFILE_ID } from "@matrix-os/scope-runtime/bot-profile";
import type { ScopeRuntimeHost } from "../scope-runtime-host/index.js";
import { BotAdmissionError } from "../bots/admission.js";
import { BOT_RUNTIME_REGISTRY_CAPACITY, BotRuntimeRegistry, isManagedPiBinding, type ManagedPiRuntimeBinding } from "../bots/runtime-registry.js";
import { startRuntimeHeartbeat } from "../bots/runtime-heartbeat.js";
import { ScopeRuntimeClientError } from "../collaboration/scope-runtime-client.js";
import type { BotExecutor } from "../bots/repositories/shared.js";
import type { ResolvedBotRoute } from "../bots/route-resolver.js";
import type { ChatExecutionRootResolver } from "./execution-root.js";
import { resolveManagedPiPlan, resolveManagedPiAnthropic, resolveManagedPiOpenAi, sameManagedPiRoute } from "./managed-pi-route.js";
import { privateBotSourceChat } from "./private-routine-authority.js";
import { managedPiWorkspace } from "./managed-pi-workspace.js";
import { projectSetupWorkspaceFingerprint } from "./project-setup-workspace.js";

export function createManagedPiAdmission(deps: {
  db: BotExecutor; homePath: string; host: ScopeRuntimeHost; registry: BotRuntimeRegistry;
  chatgptPlan?: import("../bots/chatgpt-plan.js").ChatGptPlanAuthority;
  matrixOpenAi?: import("../bots/matrix-openai-api.js").MatrixOpenAiAuthority;
  matrixAnthropic?: import("../bots/matrix-anthropic-api.js").MatrixAnthropicAuthority;
  toolCapabilities?: readonly BotToolCapability[];
  supervisedBrowser?: (identity: { ownerId: string; chatId: string }) => boolean;
  roots: Pick<ChatExecutionRootResolver, "resolve">;
}) {
  const heartbeats = new Map<string, { stop(): Promise<void> }>(); // at most one per registry binding (capacity 64)
  async function authority(input: { ownerId: string; chatId: string; runId: string }, allowPending = false) {
    const row = await deps.db.selectFrom("chat_runs as run").innerJoin("chats as chat", "chat.id", "run.chat_id")
      .innerJoin("chat_turns as turn", join => join.onRef("turn.id", "=", "run.turn_id").onRef("turn.chat_id", "=", "run.chat_id"))
      .select(["run.instance_id", "run.selection", "run.execution_root", "run.execution_root_fingerprint", "run.permission_mode", "run.context_snapshot", "turn.owner_http_input", "chat.project_id"])
      .where("run.id", "=", input.runId).where("chat.id", "=", input.chatId)
      .where("chat.owner_id", "=", input.ownerId).where("chat.owner_type", "=", "personal")
      .where("chat.collaboration", "is", null).where("chat.lifecycle", "=", "active")
      .where("run.driver_kind", "=", "matrix_pi").where("run.instance_id", "in", ["matrix_pi_default", MATRIX_PI_CHATGPT_PLAN_INSTANCE_ID, "matrix_pi_anthropic_api", "matrix_pi_openai_api"])
      .where("run.status", "in", allowPending ? ["accepted", "running", "waiting_for_approval"] : ["accepted", "running"])
      .where((eb) => eb.not(eb.exists(eb.selectFrom("bot_chat_bindings as binding").select("binding.chat_id")
        .whereRef("binding.chat_id", "=", "chat.id").where("binding.removed_at", "is", null))))
      .executeTakeFirst();
    if (!row) throw new BotAdmissionError("not_found");
    const contextValue: unknown = typeof row.context_snapshot === "string" ? JSON.parse(row.context_snapshot) : row.context_snapshot;
    const context = contextValue == null ? null : ChatRunContextSchema.safeParse(contextValue);
    if (context && !context.success) throw new BotAdmissionError("not_found");
    const parsedContext = context?.success ? context.data : undefined;
    if (parsedContext?.botCreation && (!row.owner_http_input || row.instance_id !== "matrix_pi_default" || row.project_id || row.execution_root
      || parsedContext.projectSetupDraft || parsedContext.agent || parsedContext.chats.length || parsedContext.drives?.length
      || !await privateBotSourceChat(deps.db, { type: "personal", ownerId: input.ownerId }, input.chatId))) throw new BotAdmissionError("not_found");
    return { ...row, botCreation: parsedContext?.botCreation, setupDraft: context?.success ? context.data.projectSetupDraft : undefined };

  }
  async function setupAuthority(row: Awaited<ReturnType<typeof authority>>, input: { ownerId: string; chatId: string; runId: string }, root: { path: string; fingerprint: string }) {
    if (!row.setupDraft) return undefined;
    const interview = row.setupDraft.mode === "interview";
    if (!row.project_id || !row.execution_root || !["supervised", "full_access"].includes(row.permission_mode)) throw new BotAdmissionError("not_found");
    if (interview && row.permission_mode !== "supervised") throw new BotAdmissionError("not_found");
    const ref = CanonicalChatExecutionRootRefSchema.parse(typeof row.execution_root === "string" ? JSON.parse(row.execution_root) : row.execution_root);
    if (ref.kind !== "project" || ref.projectId !== row.project_id || root.fingerprint !== row.execution_root_fingerprint) throw new BotAdmissionError("root_changed");
    const setup = await deps.db.selectFrom("chat_project_setups").select(["root_fingerprint", "revision", "draft"])
      .where("owner_id", "=", input.ownerId).where("chat_id", "=", input.chatId).where("project_id", "=", row.project_id).executeTakeFirst();
    const parsed = setup ? ProjectSetupDraftSchema.safeParse(typeof setup.draft === "string" ? JSON.parse(setup.draft) : setup.draft) : undefined;
    if (!setup || !parsed?.success) throw new BotAdmissionError("not_found");
    const draft = parsed.data;
    if (draft.chatId !== input.chatId || draft.projectId !== row.project_id || Boolean(draft.interview) !== interview
      || (!interview && draft.step !== "review") || draft.revision !== Number(setup.revision)
      || (draft.generation?.status !== "pending" && draft.generation?.status !== "running")) throw new BotAdmissionError("not_found");
    if (draft.generation.status === "pending" ? draft.revision !== row.setupDraft.revision
      : draft.generation.runId !== input.runId || draft.generation.sourceRevision !== row.setupDraft.revision) throw new BotAdmissionError("not_found");
    const identity = await lstat(root.path);
    if (!identity.isDirectory() || identity.isSymbolicLink()) throw new BotAdmissionError("root_changed");
    const fingerprint = projectSetupWorkspaceFingerprint(root.fingerprint, identity);
    if (setup.root_fingerprint !== fingerprint) throw new BotAdmissionError("root_changed");
    return { revision: row.setupDraft.revision, fingerprint, ...(interview ? { mode: "interview" as const } : {}) };
  }
  async function assertSource(row: Awaited<ReturnType<typeof authority>>, ownerId: string, resolved: ResolvedBotRoute) {
    const selection = CanonicalChatModelSelectionSchema.parse(typeof row.selection === "string" ? JSON.parse(row.selection) : row.selection);
    if (selection.instanceId !== row.instance_id || selection.model !== resolved.route.modelId) throw new BotAdmissionError("not_found");
    if (selection.instanceId === MATRIX_PI_CHATGPT_PLAN_INSTANCE_ID) {
      const current = await resolveManagedPiPlan(selection, ownerId, deps.chatgptPlan);
      if (!sameManagedPiRoute(current, resolved)) throw new BotAdmissionError("not_found");
    } else if (selection.instanceId === "matrix_pi_openai_api") {
      if (!sameManagedPiRoute(await resolveManagedPiOpenAi(selection, ownerId, deps.matrixOpenAi), resolved)) throw new BotAdmissionError("not_found");
    } else if (selection.instanceId === "matrix_pi_anthropic_api") {
      const current = await resolveManagedPiAnthropic(selection, ownerId, deps.matrixAnthropic);
      if (!sameManagedPiRoute(current, resolved)) throw new BotAdmissionError("not_found");
    } else if (selection.instanceId !== "matrix_pi_default" || selection.options?.length
      || resolved.subscription || resolved.anthropicApi || resolved.openaiApi || resolved.accessSourceId !== "matrix_included" || resolved.route.api === "openai-responses") {
      throw new BotAdmissionError("not_found");
    }
  }
  async function workspace(binding: Pick<ManagedPiRuntimeBinding, "ownerId" | "chatId" | "runId" | "workspace" | "rootFingerprint" | "runtimeHandle" | "executionGeneration" | "route" | "accessSourceId" | "subscription" | "anthropicApi" | "projectSetupDraft" | "openaiApi">, renewalSignal?: AbortSignal): Promise<string> {
    const assertActive = () => { if (renewalSignal?.aborted) throw new BotAdmissionError("not_found"); };
    assertActive();
    const owned = deps.registry.lookupRun(binding);
    if (!owned || !isManagedPiBinding(owned) || owned.ownerId !== binding.ownerId || owned.chatId !== binding.chatId) throw new BotAdmissionError("not_found");
    const row = await authority(binding, true);
    assertActive();
    if (!isDeepStrictEqual(row.botCreation, owned.botCreation)) throw new BotAdmissionError("not_found");
    if (!sameManagedPiRoute(owned, binding)) throw new BotAdmissionError("not_found");
    if (owned.rootFingerprint !== binding.rootFingerprint || !isDeepStrictEqual(owned.workspace, binding.workspace)) throw new BotAdmissionError("root_changed");
    if ("kind" in owned.workspace) {
      if (row.execution_root || row.execution_root_fingerprint || row.project_id) throw new BotAdmissionError("root_changed");
    } else {
      const ref = CanonicalChatExecutionRootRefSchema.parse(typeof row.execution_root === "string" ? JSON.parse(row.execution_root) : row.execution_root);
      if (ref.kind === "bot_workspace" || !isDeepStrictEqual(ref, owned.workspace.ref) || row.execution_root_fingerprint !== owned.rootFingerprint
        || owned.workspace.fingerprint !== owned.rootFingerprint || (row.project_id && row.project_id !== ref.projectId)) throw new BotAdmissionError("root_changed");
    }
    await assertSource(row, binding.ownerId, owned);
    assertActive();
    const signal = deps.registry.inferenceSignal(owned);
    if (!signal || signal.aborted) throw new BotAdmissionError("not_found");
    const root = "kind" in owned.workspace
      ? await managedPiWorkspace(deps.homePath, binding.ownerId, binding.chatId)
      : await deps.roots.resolve({ type: "personal", ownerId: binding.ownerId }, owned.workspace.ref)
        .then((root) => ({ path: root.primaryWorkspaceRoot, fingerprint: root.fingerprint }));
    assertActive();
    if (root.fingerprint !== binding.rootFingerprint) throw new BotAdmissionError("root_changed");
    const setupDraft = await setupAuthority(row, binding, root);
    if (!isDeepStrictEqual(setupDraft, owned.projectSetupDraft)) throw new BotAdmissionError("not_found");
    // Root resolution awaits filesystem/project state. Native credential writes
    // can revoke the source during that wait without aborting the run signal.
    if (signal.aborted) throw new BotAdmissionError("not_found");
    await assertSource(row, binding.ownerId, owned);
    assertActive();
    if (signal.aborted) throw new BotAdmissionError("not_found");
    return root.path;
  }
  async function renew(binding: ManagedPiRuntimeBinding, renewalSignal?: AbortSignal): Promise<void> {
    const assertActive = () => { if (renewalSignal?.aborted) throw new BotAdmissionError("not_found"); };
    assertActive();
    const owned = deps.registry.lookupRun(binding);
    if (!owned || !isManagedPiBinding(owned) || !isDeepStrictEqual(owned, binding)
      || deps.registry.inferenceSignal(owned)?.aborted !== false) throw new BotAdmissionError("not_found");
    if (!deps.host.available) throw new BotAdmissionError("unavailable");
    await workspace(owned, renewalSignal);
    assertActive();
    try {
      await deps.host.client.renewRuntime({ runtimeHandle: owned.runtimeHandle, executionGeneration: owned.executionGeneration,
        ...(renewalSignal ? { signal: renewalSignal } : {}) });
    } catch (error: unknown) {
      assertActive();
      if (error instanceof ScopeRuntimeClientError) throw new BotAdmissionError("unavailable");
      throw error;
    }
    assertActive();
    // Both owner authority and workspace/source can change during the host RPC.
    await workspace(owned, renewalSignal);
    assertActive();
    if (!deps.registry.renew(owned)) throw new BotAdmissionError("not_found");
  }
  return {
    workspace,
    renew,
    startRenewal(binding: ManagedPiRuntimeBinding, onFailure: (error: unknown) => void): { stop(): Promise<void> } {
      const owned = deps.registry.lookupRun(binding);
      if (!owned || !isManagedPiBinding(owned) || !isDeepStrictEqual(owned, binding)
        || deps.registry.inferenceSignal(owned)?.aborted !== false) throw new BotAdmissionError("not_found");
      if (heartbeats.has(binding.runtimeHandle)) throw new BotAdmissionError("unavailable");
      if (heartbeats.size >= BOT_RUNTIME_REGISTRY_CAPACITY) throw new BotAdmissionError("capacity_exceeded");
      const heartbeat = startRuntimeHeartbeat(signal => renew(binding, signal), error => {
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
    async toolAuthority(binding: ManagedPiRuntimeBinding) {
      const owned = deps.registry.lookupRun(binding);
      if (!owned || owned.ownerId !== binding.ownerId || owned.chatId !== binding.chatId) throw new BotAdmissionError("not_found");
      const row = await authority(binding, true);
      await workspace(binding);
      return { permissionMode: row.permission_mode, ...(row.botCreation ? { botCreation: row.botCreation } : {}) };
    },
    async admit(input: { ownerId: string; chatId: string; runId: string; resolved: ResolvedBotRoute }): Promise<ManagedPiRuntimeBinding> {
      if (!deps.host.available) throw new BotAdmissionError("unavailable");
      const row = await authority(input);
      await assertSource(row, input.ownerId, input.resolved);
      let registeredProject: { id: string; slug: string } | undefined;
      let root: { path: string; fingerprint: string }; let workspaceRef: ManagedPiRuntimeBinding["workspace"];
      if (row.execution_root) {
        const ref = CanonicalChatExecutionRootRefSchema.parse(typeof row.execution_root === "string" ? JSON.parse(row.execution_root) : row.execution_root);
        if (ref.kind === "bot_workspace" || (row.project_id && ref.projectId !== row.project_id)) throw new BotAdmissionError("invalid_root");
        const resolved = await deps.roots.resolve({ type: "personal", ownerId: input.ownerId }, ref);
        if (resolved.fingerprint !== row.execution_root_fingerprint) throw new BotAdmissionError("root_changed");
        root = { path: resolved.primaryWorkspaceRoot, fingerprint: resolved.fingerprint };
        workspaceRef = { ref, fingerprint: root.fingerprint };
        if (ref.kind === "project" && resolved.projectSlug) {
          registeredProject = { id: ref.projectId, slug: resolved.projectSlug };
        }
      } else {
        if (row.project_id) throw new BotAdmissionError("invalid_root");
        root = await managedPiWorkspace(deps.homePath, input.ownerId, input.chatId, true);
        workspaceRef = { kind: "chat_workspace" };
      }
      const setupDraft = await setupAuthority(row, input, root);
      const capabilities: BotToolCapability[] = setupDraft ? [] : row.botCreation ? ["bot.creation.propose"] : row.permission_mode === "full_access" ? ["artifact.read", "artifact.write"] : row.permission_mode === "supervised" ? ["artifact.read"] : [];
      if (!row.botCreation && capabilities.length) capabilities.push(...(deps.toolCapabilities ?? []).filter(capability =>
        row.permission_mode === "full_access"
        || (capability !== "github.developer" && capability !== "mcp.call" && (capability !== "browser.action" || deps.supervisedBrowser?.(input) === true))));
      if (!capabilities.length && !setupDraft) throw new BotAdmissionError("not_found");
      const scopeHandle = `scope_${createHash("sha256").update(`managed-chat:${input.ownerId}:${input.chatId}`).digest("hex").slice(0, 32)}`;
      const runtime = await deps.host.client.createRuntime({ scopeHandle, profileId: SCOPE_RUNTIME_MANAGED_PI_PROFILE_ID, workload: "bot_agent",
        adapterId: SCOPE_RUNTIME_BOT_ADAPTER_ID, harnessVersion: SCOPE_RUNTIME_BOT_HARNESS_VERSION,
        sandbox: { version: 1, scopeHandle, actorId: input.ownerId, ...(registeredProject ? { registeredProject } : {}), worktree: { hostPath: root.path, mode: !setupDraft && !row.botCreation && row.permission_mode === "full_access" ? "rw" : "ro", fingerprint: root.fingerprint }, network: "broker_only" } });
      const binding: ManagedPiRuntimeBinding = { runtimeHandle: runtime.runtimeHandle, executionGeneration: runtime.executionGeneration,
        kind: "managed_chat", ...(row.botCreation ? { botCreation: row.botCreation } : {}), ownerId: input.ownerId, chatId: input.chatId, ...(setupDraft ? { projectSetupDraft: setupDraft } : {}),
        runId: input.runId, workspace: workspaceRef, rootFingerprint: root.fingerprint, route: input.resolved.route,
        accessSourceId: input.resolved.accessSourceId, ...(input.resolved.subscription ? { subscription: input.resolved.subscription } : {}), ...(input.resolved.anthropicApi ? { anthropicApi: input.resolved.anthropicApi } : {}), ...(input.resolved.openaiApi ? { openaiApi: input.resolved.openaiApi } : {}), capabilities, requestClass: "interactive" };
      try { deps.registry.bind(binding); if (setupDraft) await workspace(binding); }
      catch (error: unknown) { deps.registry.release(runtime.runtimeHandle); await deps.host.client.stopRuntime({ runtimeHandle: runtime.runtimeHandle }); throw error; }
      return binding;
    },
    async release(runtimeHandle: string, executionGeneration?: string): Promise<void> {
      const heartbeat = heartbeats.get(runtimeHandle);
      heartbeats.delete(runtimeHandle);
      const heartbeatStopped = heartbeat?.stop();
      deps.registry.release(runtimeHandle);
      await heartbeatStopped;
      const stopped = await deps.host.client.stopRuntime({ runtimeHandle });
      // The client already rejects raw supervisor failures. Its unwrapped ACK
      // must additionally name this exact runtime (and generation when known).
      if (!stopped || stopped.state !== "stopped" || stopped.runtimeHandle !== runtimeHandle
        || (executionGeneration !== undefined && stopped.executionGeneration !== executionGeneration)) {
        throw new BotAdmissionError("unavailable");
      }
    },
  };
}
export type ManagedPiAdmission = ReturnType<typeof createManagedPiAdmission>;
