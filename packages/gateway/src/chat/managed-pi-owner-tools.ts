import { BOT_DRAFT_REVIEW_RECEIPT, BotToolRequestSchema, botDraftPatchMatchesChoices } from "@matrix-os/contracts";
/** Gateway-only owner tools. No recipe identity or bearer reaches the Pi worker. */
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { GoogleCollectionClientDependencies } from "../google-data/runtime/collection-client.js";
import type { GoogleProcessingClaim } from "../google-data/runtime/envelope.js";
import { SharedBrowserError, type SharedBrowserBroker, type SharedBrowserBinding } from "../shared-browser/broker.js";
import { sharedBrowserFailureResult } from "../shared-browser/action-failure.js";
import type { BotToolCapability, BotToolRequest, BotToolResult, CanonicalChatApprovalDecision, CanonicalOwnerScope } from "@matrix-os/contracts";
import type { BotIntegrationClient, BotIntegrationConnection } from "../bots/integration-client.js";
import { BotBrokerActionError, BotBrokerToolEffectUnknownError } from "../bots/broker-actions.js";
import type { ManagedPiRuntimeBinding } from "../bots/runtime-registry.js";
import { getService } from "../integrations/registry.js";
import { validateActionParams } from "../integrations/parameter-validation.js";
import { CanonicalProviderRunEventSchema, type CanonicalProviderRunEvent } from "./provider-adapter.js";
import { CALL_TOOL, createClaudeCustomMcpApprovalControl } from "./claude-custom-mcp-approval.js";
import type { CustomMcpApprovalClient } from "./custom-mcp-approval-client.js";
import type { ManagedPiMcpClient } from "./managed-pi-mcp-client.js";
import { botToolDisplayInput, botToolDisplayOutput } from "@matrix-os/contracts";
import { mapBotEvent } from "../bots/chat-adapter.js";
import type { McpProgressListener } from "../integrations/custom-mcp/tool-progress.js";

const MAX_RUNS = 64;
const MAX_ACTIONS = 60;
const MAX_RESULT_BYTES = 192 * 1024;
const HUMAN_WAIT_MS = 10 * 60_000;
type Submit = { owner: CanonicalOwnerScope; chatId: string; runId: string; approvalId: string; decision: CanonicalChatApprovalDecision; clientRequestId: string; platformApprovalProof?: string; actionDigest?: string };
type McpControl = ReturnType<typeof createClaudeCustomMcpApprovalControl>;
type Prepared = { args: string; account?: BotIntegrationConnection; receipt?: string; googleClaim?: GoogleProcessingClaim };
interface Run {
  binding: ManagedPiRuntimeBinding;
  emit(event: CanonicalProviderRunEvent): void;
  controller: AbortController;
  prepared: Map<string, Prepared>; // <=60 actions, erased on close.
  seen: Set<string>; // <=60 actions, erased on close.
  pending?: { id: string; expiresAt: number; actionDigest?: string; resolve(decision: CanonicalChatApprovalDecision, proof?: string): void };
  mcp?: McpControl;
  mcpInitialization?: Promise<McpControl>;
  revoking?: Promise<boolean>;
  generation?: number;
  proposed?: boolean;
  browserRegistered?: boolean;
  browserPermissionMode?: string;
}
function text(value: unknown): BotToolResult {
  const encoded = JSON.stringify(value);
  if (Buffer.byteLength(encoded, "utf8") > MAX_RESULT_BYTES) throw new Error("Tool result exceeds limit");
  const content: Array<{ type: "text"; text: string }> = [];
  for (let i = 0; i < Math.max(1, encoded.length); i += 60 * 1024) content.push({ type: "text", text: encoded.slice(i, i + 60 * 1024) });
  return { ok: true, content };
}
export function createManagedPiOwnerTools(deps: {
  toolOutputKey?: Buffer;
  authority(binding: ManagedPiRuntimeBinding): Promise<{ permissionMode: string; botCreation?: import("@matrix-os/contracts").BotCreationSnapshot }>;
  signalFor(binding: ManagedPiRuntimeBinding): AbortSignal | null;
  integrations?: Pick<BotIntegrationClient, "inventory" | "describe" | "call">;
  mcp?: ManagedPiMcpClient;
  approvals?: CustomMcpApprovalClient;
  sharedBrowser?: SharedBrowserBroker;
  githubDeveloper?: boolean;
  authorizeExternalEgress?(binding: ManagedPiRuntimeBinding, signal: AbortSignal): Promise<void>;
  googleCollection?: { prepare(binding: ManagedPiRuntimeBinding, accountId: string, signal: AbortSignal,
    requestConsent: GoogleCollectionClientDependencies['requestConsent'], actionId: string): Promise<GoogleProcessingClaim> };
}) {
  const runs = new Map<string, Run>(); // capacity64, close on terminal/cancel; run deadline bounds lifetime.
  const capabilities: BotToolCapability[] = [
    ...(deps.githubDeveloper ? ["github.developer"] as const : []),
    ...(deps.sharedBrowser ? ["browser.action"] as const : []),
    ...(deps.integrations ? ["integration.inventory", "integration.describe", "integration.call"] as const : []),
    ...(deps.mcp && deps.approvals ? ["mcp.inventory", "mcp.describe", "mcp.search", "mcp.call"] as const : []),
  ];
  const browserBinding = (binding: ManagedPiRuntimeBinding): SharedBrowserBinding => ({ ownerId: binding.ownerId, chatId: binding.chatId, runId: binding.runId, harness: "pi" });
  function revoke(run: Run): Promise<boolean> {
    if (!run.generation) return Promise.resolve(false);
    return run.revoking ??= deps.approvals!.revokeRun(run.binding.runId);
  }
  function initializeMcp(run: Run): Promise<McpControl> {
    return run.mcpInitialization ??= (async () => {
      const registered = await deps.approvals!.registerRun(run.binding.runId);
      run.generation = registered.generation;
      const owned = deps.signalFor(run.binding);
      if (run.controller.signal.aborted || !owned || owned.aborted) {
        await revoke(run);
        throw new BotBrokerActionError("stale_generation");
      }
      run.mcp = createClaudeCustomMcpApprovalControl({ runId: run.binding.runId, generation: registered.generation,
        client: deps.approvals!, emit: run.emit, onError: error => console.warn("[managed-pi] MCP approval failed", error instanceof Error ? error.name : "UnknownError") });
      return run.mcp;
    })();
  }
  async function live(binding: ManagedPiRuntimeBinding, signal: AbortSignal) {
    const run = runs.get(binding.runId);
    const owned = deps.signalFor(binding);
    if (!run || run.binding.ownerId !== binding.ownerId || run.binding.chatId !== binding.chatId
      || run.binding.runtimeHandle !== binding.runtimeHandle || run.binding.executionGeneration !== binding.executionGeneration
      || !owned || owned.aborted || signal.aborted || run.controller.signal.aborted) throw new BotBrokerActionError("stale_generation");
    const authority = await deps.authority(binding);
    if (!["full_access", "supervised"].includes(authority.permissionMode) || signal.aborted || owned.aborted) throw new BotBrokerActionError("denied");
    if (run.binding.botCreation && (!isDeepStrictEqual(run.binding.botCreation, binding.botCreation)
      || !isDeepStrictEqual(run.binding.botCreation, authority.botCreation))) throw new BotBrokerActionError("stale_generation");
    return { run, permissionMode: authority.permissionMode,
      signal: AbortSignal.any([signal, owned, run.controller.signal]) };
  }
  async function account(binding: ManagedPiRuntimeBinding, args: Extract<BotToolRequest, { capability: "integration.call" }>["args"], signal: AbortSignal) {
    const rows = await deps.integrations!.inventory(binding.ownerId, signal);
    const chosen = rows.filter(row => row.service === args.service && row.connectionId === args.connectionId);
    if (chosen.length !== 1 || rows.filter(row => row.service === args.service && row.label === chosen[0]!.label).length !== 1) throw new BotBrokerActionError("not_granted");
    return chosen[0]!;
  }
  async function described(binding: ManagedPiRuntimeBinding, serviceId: string, permissionMode: string, signal: AbortSignal) {
    const service = getService(serviceId);
    if (!service || !deps.integrations) throw new BotBrokerActionError("invalid_arguments");
    const available = await deps.integrations.describe(binding.ownerId, { service: serviceId, readOnly: permissionMode !== "full_access" }, signal);
    return available.flatMap(remote => {
      const reviewed = service.actions[remote.id];
      if (!reviewed || remote.risk !== reviewed.risk || (permissionMode !== "full_access" && reviewed.risk !== "read")) return [];
      const params = Object.fromEntries(Object.entries(reviewed.params).filter(([name, param]) => remote.params[name]?.type === param.type));
      if (Object.entries(reviewed.params).some(([name, param]) => param.required && !Object.hasOwn(params, name))) return [];
      return [{ id: remote.id, description: reviewed.description, risk: reviewed.risk, params }];
    });
  }
  async function actionFor(binding: ManagedPiRuntimeBinding, args: Extract<BotToolRequest, { capability: "integration.call" }>["args"], permissionMode: string, signal: AbortSignal) {
    const matches = (await described(binding, args.service, permissionMode, signal)).filter(action => action.id === args.action);
    const reviewed = getService(args.service)?.actions[args.action];
    if (matches.length !== 1 || !reviewed || !validateActionParams(reviewed, args.params).valid
      || Object.keys(args.params).some(key => !Object.hasOwn(matches[0]!.params, key))) throw new BotBrokerActionError("invalid_arguments");
    return reviewed;
  }
  async function ask(run: Run, request: BotToolRequest, selected: Pick<BotIntegrationConnection, "label" | "connectionId">, signal: AbortSignal, title = "Allow this connected service action?"): Promise<void> {
    await askOwner(run, title, `Account ${selected.label} (${selected.connectionId})\n${JSON.stringify(request.args)}`, signal);
  }
  async function askOwner(run: Run, title: string, description: string, signal: AbortSignal, actionDigest?: string): Promise<string | undefined> {
    if (description.length > 4000 || run.pending) throw new BotBrokerActionError("invalid_arguments");
    const id = randomUUID();
    return new Promise<string | undefined>((resolve, reject) => {
      const finish = (approved: boolean, decision: CanonicalChatApprovalDecision, proof?: string) => {
        if (run.pending?.id !== id) return;
        run.pending = undefined; clearTimeout(timer); signal.removeEventListener("abort", abort);
        run.emit(CanonicalProviderRunEventSchema.parse({ type: "approval.resolved", approvalId: id, decision }));
        if (approved) resolve(proof); else reject(new BotBrokerActionError("denied"));
      };
      const abort = () => finish(false, "cancel");
      const expiresAt = Date.now() + HUMAN_WAIT_MS;
      const timer = setTimeout(abort, HUMAN_WAIT_MS); timer.unref?.();
      run.pending = { id, expiresAt, actionDigest, resolve: (decision, proof) => finish(decision === "approve", decision, proof) };
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) { abort(); return; }
      run.emit(CanonicalProviderRunEventSchema.parse({ type: "approval.requested", approvalId: id,
        title, safeDescription: description, risk: "high", ...(actionDigest ? { actionDigest } : {}), allowedDecisions: ["approve", "decline", "cancel"] }));
    });
  }
  async function prepareGoogleConsent(binding: ManagedPiRuntimeBinding, run: Run, selected: BotIntegrationConnection,
    actionId: string, signal: AbortSignal, allowPrompt: boolean): Promise<GoogleProcessingClaim> {
    if (!deps.googleCollection) throw new BotBrokerActionError("unavailable");
    return deps.googleCollection.prepare(binding, selected.connectionId, signal, async (notice, consentSignal) => {
      if (!allowPrompt) throw new BotBrokerActionError("not_granted");
      const { disclosure, expiresAt } = notice;
      const kinds = { 'gmail-metadata': 'Email details', 'gmail-content': 'Email contents',
        'gmail-attachments': 'Attachments', 'google-derived-context': 'Saved email context' };
      const seconds = disclosure.retention.maxAgeSeconds;
      const unit = seconds % 86400 === 0 ? [seconds / 86400, "day"] as const
        : seconds % 3600 === 0 ? [seconds / 3600, "hour"] as const
          : seconds % 60 === 0 ? [seconds / 60, "minute"] as const : [seconds, "second"] as const;
      const duration = `${unit[0]} ${unit[1]}${unit[0] === 1 ? "" : "s"}`;
      const description = [`Account: ${selected.label}`, `Purpose: ${disclosure.purpose}`,
        `Recipients: ${disclosure.recipients.map(recipient => `${recipient.name} (${recipient.role})`).join(", ")}`,
        `Data: ${disclosure.dataKinds.map(kind => kinds[kind]).join(", ")}`,
        `Retention: up to ${duration}`, `Permission expires: ${expiresAt}`,
        'This permission is separate from connecting Gmail.'].join("\n");
      const proof = await askOwner(run, "Allow this AI to use Gmail data?", description, consentSignal, notice.actionDigest);
      if (!proof) throw new BotBrokerActionError("denied");
      return { platformApprovalProof: proof };
    }, actionId);
  }
  async function prepare(binding: ManagedPiRuntimeBinding, request: BotToolRequest, callerSignal: AbortSignal): Promise<void> {
    request = BotToolRequestSchema.parse(request);
    const { run, permissionMode, signal } = await live(binding, callerSignal);
    const available = run.binding.botCreation
      ? request.capability === "bot.creation.propose"
      : capabilities.includes(request.capability);
    if (!available || !binding.capabilities.includes(request.capability)) throw new BotBrokerActionError("not_granted");
    if (run.seen.has(request.toolCallId) || run.seen.size >= MAX_ACTIONS) throw new BotBrokerActionError("denied");
    run.seen.add(request.toolCallId);
    const prepared: Prepared = { args: JSON.stringify(request.args) };
    if (request.capability === "browser.action") {
      if (permissionMode !== run.browserPermissionMode || !run.browserRegistered || !deps.sharedBrowser) throw new BotBrokerActionError("not_granted");
    } else if (request.capability === "integration.call") {
      const action = await actionFor(binding, request.args, permissionMode, signal);
      if (action.risk !== "read" && permissionMode !== "full_access") throw new BotBrokerActionError("denied");
      prepared.account = await account(binding, request.args, signal);
      if (action.risk !== "read") await askOwner(run, "Allow this connected service action?", `Account ${prepared.account.label} (${prepared.account.connectionId})\n${JSON.stringify(request.args)}`, signal);
      if (prepared.account.service === "gmail") {
        // Human interaction belongs to the broker's bounded approval preflight,
        // before its short external dispatch deadline and effect checkpoint.
        prepared.googleClaim = structuredClone(await prepareGoogleConsent(binding, run, prepared.account, request.args.action, signal, true));
      }
    } else if (request.capability === "mcp.call") {
      if (permissionMode !== "full_access" || !deps.approvals) throw new BotBrokerActionError("denied");
      // Approval preparation itself forwards tool arguments to the control plane.
      await deps.authorizeExternalEgress?.(binding, signal);
      const control = await initializeMcp(run);
      await deps.authorizeExternalEgress?.(binding, signal);
      prepared.receipt = await new Promise<string | undefined>((resolve, reject) => {
        const abort = () => { signal.removeEventListener("abort", abort); control.onToolPermissionCancel(request.toolCallId); reject(new BotBrokerActionError("denied")); };
        signal.addEventListener("abort", abort, { once: true });
        if (signal.aborted) { abort(); return; }
        control.onToolPermission({ nativeRequestId: request.toolCallId, toolName: CALL_TOOL,
          input: { server_id: request.args.serverId, tool: request.args.tool, arguments: request.args.arguments } }, async value => {
          signal.removeEventListener("abort", abort);
          const response = value as { behavior?: string; updatedInput?: { approval_receipt?: string } };
          if (response.behavior !== "allow" || signal.aborted) reject(new BotBrokerActionError("denied"));
          else resolve(response.updatedInput?.approval_receipt);
        });
      });
    }
    await live(binding, signal);
    run.prepared.set(request.toolCallId, prepared);
  }
  return {
    capabilities,
    async authorizeGithub(binding: ManagedPiRuntimeBinding, request: Extract<BotToolRequest, { capability: "github.developer" }>, plan: import("../bots/github-developer-service.js").GithubDeveloperPlan, callerSignal: AbortSignal) {
      const { run, permissionMode, signal } = await live(binding, callerSignal);
      if (!deps.githubDeveloper || !binding.capabilities.includes("github.developer") || permissionMode !== "full_access") throw new BotBrokerActionError("not_granted");
      if (run.seen.has(request.toolCallId) || run.seen.size >= MAX_ACTIONS) throw new BotBrokerActionError("denied");
      run.seen.add(request.toolCallId);
      if (request.args.action !== "status") await ask(run, request, { label: `${plan.account} (${plan.repository ?? "none"}; ${plan.branch ?? "clone"})${plan.author ? `; author ${plan.author.name} <${plan.author.email}>` : ""}`, connectionId: "owner-local GitHub" }, signal, "Allow this GitHub developer action?");
      await live(binding, signal);
    },
    async open(binding: ManagedPiRuntimeBinding, emit: Run["emit"]) {
      if (runs.has(binding.runId) || runs.size >= MAX_RUNS) throw new BotBrokerActionError("unavailable");
      const run: Run = { binding, emit, controller: new AbortController(), prepared: new Map(), seen: new Set() };
      runs.set(binding.runId, run);
      if (binding.capabilities.includes("browser.action")) {
        try {
          const current = await live(binding, run.controller.signal);
          if (!deps.sharedBrowser) throw new BotBrokerActionError("not_granted");
          if (current.permissionMode === "supervised") {
            if (!deps.sharedBrowser.authorizeAction) throw new BotBrokerActionError("not_granted");
            // The trial may expire after capability discovery but before setup.
            if (!deps.sharedBrowser.allowsSupervisedRun(binding)) return;
            try {
              deps.sharedBrowser.openRun(browserBinding(binding), current.signal, { mode: "supervised", authorizeAction: deps.sharedBrowser.authorizeAction });
            } catch (error: unknown) {
              if (!deps.sharedBrowser.allowsSupervisedRun(binding)) return;
              throw error;
            }
          } else {
            deps.sharedBrowser.openRun(browserBinding(binding), current.signal);
          }
          run.browserPermissionMode = current.permissionMode;
          run.browserRegistered = true;
        } catch (error: unknown) {
          if (runs.get(binding.runId) === run) runs.delete(binding.runId);
          run.controller.abort();
          throw error;
        }
      }

    },
    prepare,
    async dispatch(binding: ManagedPiRuntimeBinding, request: BotToolRequest, callerSignal: AbortSignal): Promise<BotToolResult> {
      request = BotToolRequestSchema.parse(request);
      let liveRun = await live(binding, callerSignal);
      if (!liveRun.run.prepared.has(request.toolCallId)) await prepare(binding, request, callerSignal);
      liveRun = await live(binding, callerSignal);
      const { run, permissionMode, signal } = liveRun;
      if (run.binding.botCreation && request.capability !== "bot.creation.propose") throw new BotBrokerActionError("not_granted");
      const prepared = run.prepared.get(request.toolCallId);
      run.prepared.delete(request.toolCallId);
      if (!prepared || prepared.args !== JSON.stringify(request.args)) throw new BotBrokerActionError("denied");
      if (request.capability === "browser.action") {
        if (permissionMode !== run.browserPermissionMode || !run.browserRegistered || !deps.sharedBrowser) throw new BotBrokerActionError("not_granted");
        const sharedBinding = browserBinding(binding);
        try { await deps.authorizeExternalEgress?.(binding, signal); return text(await deps.sharedBrowser.execute(sharedBinding, request.args, signal)); }
        catch (error: unknown) {
          const failure = sharedBrowserFailureResult(error, sharedBinding, deps.sharedBrowser, { includeUnavailable: true });
          if (failure) {
            const result = text(failure);
            // The driver can lose a later command's acknowledgement after an earlier mutation.
            if (error instanceof SharedBrowserError && error.code === "browser_unavailable") {
              throw new BotBrokerToolEffectUnknownError(result);
            }
            return result;
          }
          if (error instanceof SharedBrowserError && error.code === "run_unavailable" && !error.dispatched) throw new BotBrokerActionError("stale_generation");
          throw error;
        }
      }
      if (request.capability === "bot.creation.propose") {
        const snapshot = run.binding.botCreation;
        if (!snapshot || run.proposed) throw new BotBrokerActionError("denied");
        const args = request.args;
        if ("resource" in args) {
          if (snapshot.intent !== "reply" || args.resource.kind === "integration" && getService(args.resource.service)?.id !== args.resource.service) {
            throw new BotBrokerActionError("not_granted");
          }
        } else if ("patch" in args ? !botDraftPatchMatchesChoices(snapshot, args.patch) : !snapshot.intent) {
          throw new BotBrokerActionError("denied");
        }
        const proposal = CanonicalProviderRunEventSchema.parse({
          type: "patch" in args ? "bot.draft.proposed" : "resource" in args ? "bot.connection.requested" : "bot.setup.question",
          proposalId: `proposal_${randomUUID().replaceAll("-", "")}`, sessionId: snapshot.sessionId,
          baseDraftRevision: snapshot.draftRevision, ...args,
        });
        // No await between the one-proposal claim and emission; concurrent tool calls cannot both win.
        run.proposed = true;
        run.emit(proposal);
        if ("patch" in args) return text(snapshot.intent ? BOT_DRAFT_REVIEW_RECEIPT : { proposed: true });
        if ("resource" in args) return text({ settingsActionDisplayed: true, accessChanged: false });
        return text({ questionDisplayed: true, awaitOwnerReply: true });
      }
      if (request.capability === "integration.inventory") {
        const rows = await deps.integrations!.inventory(binding.ownerId, signal);
        return text(rows.filter(row => !request.args.service || row.service === request.args.service));
      }
      if (request.capability === "integration.describe") {
        return text({ service: request.args.service, actions: await described(binding, request.args.service, permissionMode, signal) });
      }
      if (request.capability === "integration.call") {
        const selected = await account(binding, request.args, signal);
        if (!prepared.account || selected.connectionId !== prepared.account.connectionId || selected.label !== prepared.account.label) throw new BotBrokerActionError("not_granted");
        const action = await actionFor(binding, request.args, permissionMode, signal);
        await live(binding, signal);
        let processingClaim: GoogleProcessingClaim | undefined;
        if (selected.service === "gmail") {
          if (!prepared.googleClaim) throw new BotBrokerActionError("not_granted");
          // Revalidate the exact live policy before collection. A revoked/stale grant
          // fails closed here; another human wait must start a fresh preflight.
          processingClaim = await prepareGoogleConsent(binding, run, selected, request.args.action, signal, false);
          const { collectionExpiresAt: originalExpiry, ...originalGrant } = prepared.googleClaim;
          const { collectionExpiresAt: currentExpiry, ...currentGrant } = processingClaim;
          if (!isDeepStrictEqual(originalGrant, currentGrant)
            || !Number.isFinite(Date.parse(originalExpiry)) || !Number.isFinite(Date.parse(currentExpiry))) {
            throw new BotBrokerActionError("not_granted");
          }
          processingClaim.collectionExpiresAt = new Date(Math.min(Date.parse(originalExpiry), Date.parse(currentExpiry))).toISOString();
          if (Date.parse(processingClaim.collectionExpiresAt) <= Date.now()) throw new BotBrokerActionError("not_granted");
          const afterConsent = await live(binding, signal);
          await actionFor(binding, request.args, afterConsent.permissionMode, signal);
          const afterAccount = await account(binding, request.args, signal);
          if (afterAccount.connectionId !== selected.connectionId || afterAccount.label !== selected.label) throw new BotBrokerActionError("not_granted");
          const finalAuthority = await live(binding, signal);
          if (action.risk !== "read" && finalAuthority.permissionMode !== "full_access") throw new BotBrokerActionError("denied");
        }
        if (selected.service !== "gmail") await deps.authorizeExternalEgress?.(binding, signal);
        return text(await deps.integrations!.call(binding.ownerId, { service: request.args.service, action: request.args.action,
          label: selected.label, connectionId: selected.connectionId, params: request.args.params, read: action.risk === "read",
          ...(processingClaim ? { processingClaim } : {}) }, signal));
      }
      if (request.capability === "mcp.inventory") return text(await deps.mcp!.inventory(binding.ownerId, signal));
      if (request.capability === "mcp.describe") return text(await deps.mcp!.describe(binding.ownerId, request.args.serverId, signal));
      if (request.capability === "mcp.search") return text(await deps.mcp!.search(binding.ownerId, request.args, signal));
      if (request.capability === "mcp.call") {
        if (permissionMode !== "full_access" || !run.generation) throw new BotBrokerActionError("denied");
        const evidence = botToolDisplayInput("mcp_call", request.args);
        let updates = 0;
        const onProgress: McpProgressListener | undefined = deps.toolOutputKey ? progress => {
          if (signal.aborted || runs.get(binding.runId) !== run || updates >= 3) return;
          updates++;
          const text = `Progress: ${progress.progress}${progress.total !== undefined ? ` of ${progress.total}` : ""}${progress.message ? `\n${progress.message}` : ""}`;
          const output = botToolDisplayOutput({ content: [{ type: "text", text }] }, evidence.privateContext);
          if (updates === 3) { output.output = `${output.output?.slice(0, 2900)}\n\nLive updates paused until this tool finishes.`; output.truncated = true; }
          for (const event of mapBotEvent({ type: "tool_progress", toolCallId: request.toolCallId, capability: request.capability,
            phase: "updated", display: { ...evidence.display, ...output } }, { toolOutputKey: deps.toolOutputKey })) run.emit(event);
        } : undefined;
        await deps.authorizeExternalEgress?.(binding, signal);
        return text(await deps.mcp!.call(binding.ownerId, { ...request.args, runId: binding.runId,
          ...(prepared.receipt ? { approvalReceipt: prepared.receipt } : {}) }, signal, ...(onProgress ? [onProgress] as const : [] as const)));
      }
      throw new BotBrokerActionError("not_granted");
    },
    async submit(input: Submit): Promise<void> {
      const run = runs.get(input.runId);
      if (!run || input.owner.type !== "personal" || input.owner.ownerId !== run.binding.ownerId || input.chatId !== run.binding.chatId
        || !["approve", "decline", "cancel"].includes(input.decision)) throw new BotBrokerActionError("denied");
      await live(run.binding, run.controller.signal);
      if (run.pending?.id === input.approvalId) {
        if (Date.now() >= run.pending.expiresAt) {
          run.pending.resolve("cancel");
          throw new BotBrokerActionError("denied");
        }
        if (run.pending.actionDigest && input.decision === "approve"
          && (input.actionDigest !== run.pending.actionDigest || !input.platformApprovalProof))
          throw new BotBrokerActionError("denied");
        run.pending.resolve(input.decision, input.platformApprovalProof); return;
      }
      if (!run.mcp) throw new BotBrokerActionError("denied");
      await run.mcp.submit(input.approvalId, input.decision, { chatId: input.chatId, clientRequestId: input.clientRequestId, platformApprovalProof: input.platformApprovalProof });
    },
    async closeRun(runId: string): Promise<void> {
      const run = runs.get(runId); if (!run) return;
      runs.delete(runId); run.controller.abort(); run.mcp?.close(); run.prepared.clear();
      if (run.browserRegistered) {
        try { await deps.sharedBrowser!.closeRun(runId); }
        catch (error: unknown) { console.warn("[managed-pi] Browser cleanup unavailable", error instanceof Error ? error.name : "UnknownError"); }
      }
      if (run.mcpInitialization) {
        try { await run.mcpInitialization; }
        catch (error: unknown) { console.warn("[managed-pi] MCP initialization closed", error instanceof Error ? error.name : "UnknownError"); }
      }
      await revoke(run);
    },
  };
}
export type ManagedPiOwnerTools = ReturnType<typeof createManagedPiOwnerTools>;
