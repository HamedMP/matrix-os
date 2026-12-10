// Structural (ENG-759): server.ts is past its size budget, so the canonical-Chat startup block moved to
// startup/canonical-chat.ts with no behaviour change. The block writes twelve values that server.ts owns (closures
// built earlier read them, and shutdown resets them), so it writes them through server.ts's slot accessors instead of
// keeping copies. This pins what that move must preserve: each slot written at the same point (a later collaborator
// sees the earlier ones), closures handed out reading the slots live rather than a value captured at startup, the
// ordering the startup depends on (scope host before the adapters, the orchestrator before the connection reconciler,
// shared AI before the owner reconcile loop), and usage analytics closed when no bot services start.
// Faults: a module-local copy (shutdown reset or a later assignment never seen), a reordered statement, a slot written
// too late for the collaborator that reads it, a leaked usage classifier.
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../packages/gateway/src/startup/scope-runtime-host.js", () => ({ startScopeRuntimeHost: vi.fn() }));
vi.mock("../../packages/gateway/src/server/matrix-anthropic-runtime.js", () => ({ createMatrixAnthropicRuntime: vi.fn() }));
vi.mock("../../packages/gateway/src/server/matrix-openai-runtime.js", () => ({ createMatrixOpenAiRuntime: vi.fn() }));
vi.mock("../../packages/gateway/src/chat/agent-store.js", () => ({
  ChatAgentStore: vi.fn(function ChatAgentStore(this: { bootstrap: () => Promise<void> }) {
    this.bootstrap = vi.fn(async () => { hoisted.order.push("agents"); });
  }),
}));
vi.mock("../../packages/gateway/src/startup/slack-company.js", () => ({ createCompanyBotSetup: vi.fn() }));
vi.mock("../../packages/gateway/src/startup/chat-usage.js", () => ({ startChatUsageAnalytics: vi.fn() }));
vi.mock("../../packages/gateway/src/startup/bots.js", () => ({ startBots: vi.fn() }));
vi.mock("../../packages/gateway/src/startup/managed-pi-tools.js", () => ({ managedPiMcpDependencies: vi.fn(() => "managed-mcp") }));
vi.mock("../../packages/gateway/src/bots/integration-client.js", () => ({
  createPlatformIntegrationTransport: vi.fn(() => "platform-integrations"),
  createLocalIntegrationTransport: vi.fn(() => "local-integrations"),
}));
vi.mock("../../packages/gateway/src/chat/phase-catalog-composition.js", () => ({ composePhaseCatalog: vi.fn() }));
vi.mock("../../packages/gateway/src/bots/matrix-anthropic-provider-instance.js", () => ({ withMatrixAnthropicProviderInstances: vi.fn(() => "anthropic-catalog") }));
vi.mock("../../packages/gateway/src/bots/matrix-openai-provider-instance.js", () => ({ withMatrixOpenAiProviderInstances: vi.fn(() => "openai-catalog") }));
vi.mock("../../packages/gateway/src/bots/chatgpt-plan-provider-instance.js", () => ({ withChatGptPlanProviderInstance: vi.fn(() => "plan-catalog") }));
vi.mock("../../packages/gateway/src/bots/provider-instance.js", () => ({ withBotProviderInstance: vi.fn((catalog: unknown) => ({ withBot: catalog })) }));
vi.mock("../../packages/gateway/src/server/canonical-chat-adapters.js", () => ({ createGatewayChatAdapters: vi.fn() }));
vi.mock("../../packages/gateway/src/chat/runtime.js", () => ({ createCanonicalChatRuntime: vi.fn() }));
vi.mock("../../packages/gateway/src/chat/provider-adapter.js", () => ({
  CanonicalChatProviderRegistry: vi.fn(function CanonicalChatProviderRegistry(this: { adapters: unknown }, adapters: unknown) {
    this.adapters = adapters;
  }),
}));
vi.mock("../../packages/gateway/src/chat/async-input-adapter.js", () => ({ withAsyncChatInput: vi.fn((adapter: unknown) => ({ async: adapter })) }));
vi.mock("../../packages/gateway/src/bots/continuations.js", () => ({ createBotContinuationAdmitter: vi.fn(() => "admitter") }));
vi.mock("../../packages/gateway/src/startup/collaboration.js", () => ({ enableOwnerSharedAi: vi.fn() }));
vi.mock("../../packages/gateway/src/coding-agents/chat-idle-reaper.js", () => ({ createChatIdleReaper: vi.fn() }));
vi.mock("../../packages/gateway/src/coding-agents/codex-control-client.js", () => ({ createCodexControlClient: vi.fn(() => "codex-control") }));
vi.mock("../../packages/gateway/src/chat/idle-runtime-admission.js", () => ({ withCanonicalIdleChat: vi.fn() }));
vi.mock("@matrix-os/terminal-runtime/user-systemd-capacity", () => ({ terminalTasksUnderPressure: vi.fn() }));

const hoisted = vi.hoisted(() => ({ order: [] as string[] }));

import { startScopeRuntimeHost } from "../../packages/gateway/src/startup/scope-runtime-host.js";
import { createMatrixAnthropicRuntime } from "../../packages/gateway/src/server/matrix-anthropic-runtime.js";
import { createMatrixOpenAiRuntime } from "../../packages/gateway/src/server/matrix-openai-runtime.js";
import { createCompanyBotSetup } from "../../packages/gateway/src/startup/slack-company.js";
import { startChatUsageAnalytics } from "../../packages/gateway/src/startup/chat-usage.js";
import { startBots } from "../../packages/gateway/src/startup/bots.js";
import { composePhaseCatalog } from "../../packages/gateway/src/chat/phase-catalog-composition.js";
import { withMatrixAnthropicProviderInstances } from "../../packages/gateway/src/bots/matrix-anthropic-provider-instance.js";
import { createGatewayChatAdapters } from "../../packages/gateway/src/server/canonical-chat-adapters.js";
import { createCanonicalChatRuntime } from "../../packages/gateway/src/chat/runtime.js";
import { enableOwnerSharedAi } from "../../packages/gateway/src/startup/collaboration.js";
import { createChatIdleReaper } from "../../packages/gateway/src/coding-agents/chat-idle-reaper.js";
import {
  startCanonicalChat,
  type CanonicalChatSlots,
  type CanonicalChatStartupInput,
} from "../../packages/gateway/src/startup/canonical-chat.js";

afterEach(() => {
  vi.clearAllMocks();
  hoisted.order.length = 0;
});

type Fn = (...args: never[]) => unknown;
/** The options object a mocked collaborator was first called with. */
function firstOptions(mock: unknown): Record<string, unknown> {
  return (vi.mocked(mock as Fn).mock.calls[0] as unknown[])[0] as Record<string, unknown>;
}

function fixture(options: { bots?: boolean } = {}) {
  const order = hoisted.order;
  const host = { available: true };
  const anthropic = { service: { observe: vi.fn() } };
  const openai = { service: { observe: vi.fn() } };
  const company = { matrixBot: "matrix-bot" };
  const usage = { classifier: { close: vi.fn(async () => { order.push("usage.close"); }) } };
  const orchestrator = {
    pendingCount: 3,
    reconcileActiveRuns: vi.fn(async (scope: { ownerId: string }) => { order.push(`reconcile:${scope.ownerId}`); }),
  };
  const nativeClaude = { bind: vi.fn() };
  const reaper = { reaper: true };
  const baseCatalog = { base: true };
  const composedCatalog = { composed: true };
  const canonicalExecutableDriverKinds: string[] = ["claude"];
  const backgroundChatProjection = { setReconciler: vi.fn() };
  const broadcastScope = vi.fn();
  let gatewayCollaboration: { eventRegistry: { broadcastScope: (scopeId: string) => void }; organizationPrecondition: string } | null = {
    eventRegistry: { broadcastScope }, organizationPrecondition: "membership",
  };
  const slots = {
    scopeRuntimeHost: undefined, matrixAnthropicRuntime: undefined, matrixOpenAiRuntime: undefined, companyBotSetup: undefined,
    chatUsageRuntime: undefined, botServices: undefined, canonicalChatProviderCatalog: baseCatalog, nativeClaudeChatRuntime: null,
    canonicalChatRuntime: null, canonicalChatOrchestrator: null, nativeClaudeRecovery: undefined, chatIdleReaper: null,
  } as unknown as CanonicalChatSlots;
  const bots = {
    adapter: "bot-adapter", managedAdapter: "managed-adapter", botChats: "bot-chats",
    cancelAnthropicInference: vi.fn(), cancelOpenAiInference: vi.fn(),
    routineCli: { bindCanonical: vi.fn(), beforeRoutineFullAccessDispatch: "full-access" },
    beforeRoutineCreationAdmission: "routine-admission",
    startConnectionReconciler: vi.fn(() => {
      order.push("reconciler");
      expect(slots.canonicalChatOrchestrator).toBe(orchestrator);
    }),
    routines: { start: vi.fn(async () => { order.push("routines"); }) },
  };

  vi.mocked(startScopeRuntimeHost).mockImplementation(async () => {
    order.push("host");
    return host as never;
  });
  vi.mocked(createMatrixAnthropicRuntime).mockImplementation(() => {
    order.push("anthropic");
    expect(slots.scopeRuntimeHost).toBe(host);
    return anthropic as never;
  });
  vi.mocked(createMatrixOpenAiRuntime).mockImplementation(() => {
    order.push("openai");
    expect(slots.matrixAnthropicRuntime).toBe(anthropic);
    return openai as never;
  });
  vi.mocked(createCompanyBotSetup).mockImplementation(() => {
    order.push("company");
    return company as never;
  });
  vi.mocked(startChatUsageAnalytics).mockImplementation(async () => {
    order.push("usage");
    return usage as never;
  });
  vi.mocked(startBots).mockImplementation(async () => {
    order.push("bots");
    // Everything written before startBots is visible to it; its own result is not yet.
    expect(slots.scopeRuntimeHost).toBe(host);
    expect(slots.matrixAnthropicRuntime).toBe(anthropic);
    expect(slots.matrixOpenAiRuntime).toBe(openai);
    expect(slots.companyBotSetup).toBe(company);
    expect(slots.chatUsageRuntime).toBe(usage);
    expect(slots.botServices).toBeUndefined();
    return (options.bots === false ? undefined : bots) as never;
  });
  vi.mocked(composePhaseCatalog).mockImplementation(() => {
    order.push("catalog");
    return composedCatalog as never;
  });
  vi.mocked(createGatewayChatAdapters).mockImplementation(() => {
    order.push("adapters");
    expect(slots.scopeRuntimeHost).toBe(host);
    expect(slots.canonicalChatProviderCatalog).toBe(composedCatalog);
    return { nativeClaude, adapters: ["adapter"] } as never;
  });
  vi.mocked(createCanonicalChatRuntime).mockImplementation(async () => {
    order.push("runtime");
    expect(slots.botServices).toBe(options.bots === false ? undefined : bots);
    expect(slots.nativeClaudeChatRuntime).toBe(nativeClaude);
    expect(slots.canonicalChatOrchestrator).toBeNull();
    return { orchestrator } as never;
  });
  vi.mocked(enableOwnerSharedAi).mockImplementation(async () => {
    order.push("sharedAi");
    expect(slots.canonicalChatOrchestrator).toBe(orchestrator);
  });
  vi.mocked(createChatIdleReaper).mockImplementation(() => {
    order.push("reaper");
    return reaper as never;
  });

  const input = {
    app: "app", homePath: "/home/matrix/home", port: 4100,
    resolveModule: vi.fn(() => "file:///opt/matrix/node_modules/@finnaai/matrix/dist/index.js"),
    env: { MATRIX_USER_ID: "owner-1", MATRIX_CLERK_USER_ID: "clerk-1" },
    chatRepository: { kysely: "owner-db" }, canonicalChatExecutionRoots: "execution-roots",
    fundedCredentialProvider: "funded-credentials", fundedAdmission: "funded-admission", fundedAiRuntimeConfig: "funded-config",
    canonicalPhaseDiscovery: { canonical: true }, logBestEffortFailure: vi.fn(), terminalRuntimeOwnerId: "owner-1",
    aiProviderService: "providers", nativeProviderProfileGuard: "profile-guard",
    get gatewayCollaboration() { return gatewayCollaboration; },
    collaborationConfig: { ownerId: "owner-1" }, gmailChat: { routes: "gmail-routes" }, googlePilot: "google-pilot",
    ownerDatabaseServices: { googleCopies: "google-copies" }, executionAdmissionFence: "fence", toolOutputKey: "tool-key",
    sharedBrowserRuntime: null, internalPlatformUrl: undefined, internalPlatformToken: undefined, internalHandle: "handle",
    jevInboxRuntime: null, integrationRoutes: null, internalIntegrationBaseUrl: null, baseCanonicalChatProviderCatalog: baseCatalog,
    dispatcher: "dispatcher", openClawRpc: "openclaw", codingAgentProviders: ["codex"], codingAgentThreadStore: "threads",
    resolveClaudeCredentialLaunch: "claude-credentials", matrixMcpCapabilities: "mcp", previewDriveClient: undefined,
    canonicalExecutableDriverKinds, supervisedBrowserRuntime: null, providerSettingsStore: "provider-settings", chatSeams: null,
    chatDriveContext: { service: null, assertChatReferenceAllowed: "assert-reference" }, canonicalChatCollaborationGuard: null,
    recordAiGeneration: "record-generation", previewDriveWiring: {}, backgroundChatProjection,
    codingAgentProviderRegistry: "coding-registry", codingAgentOwnerIds: ["owner-1", "owner-1", "owner-2"],
    get codingAgentWorkspaceRuntime() { return "workspaces"; }, codexEventBridge: { unwatch: vi.fn() },
    terminalWorkspaceRuntime: "terminal-runtime", backgroundAgentRuntime: "background-agents",
  } as unknown as CanonicalChatStartupInput;

  return {
    input, slots, order, host, anthropic, openai, company, usage, bots, orchestrator, nativeClaude, reaper,
    composedCatalog, canonicalExecutableDriverKinds, backgroundChatProjection, broadcastScope,
    setCollaboration(next: typeof gatewayCollaboration) { gatewayCollaboration = next; },
  };
}

describe("startCanonicalChat", () => {
  it("writes each slot at its point in the startup, in the order the startup depends on", async () => {
    const f = fixture();
    await startCanonicalChat(f.input, f.slots);

    expect(f.order).toEqual([
      "host", "anthropic", "openai", "agents", "company", "usage", "bots", "catalog", "adapters", "runtime",
      "reconciler", "routines", "sharedAi", "reconcile:owner-1", "reconcile:owner-2", "reaper",
    ]);
    expect(f.slots).toMatchObject({
      scopeRuntimeHost: f.host, matrixAnthropicRuntime: f.anthropic, matrixOpenAiRuntime: f.openai, companyBotSetup: f.company,
      chatUsageRuntime: f.usage, botServices: f.bots, canonicalChatProviderCatalog: f.composedCatalog,
      nativeClaudeChatRuntime: f.nativeClaude, canonicalChatRuntime: { orchestrator: f.orchestrator },
      canonicalChatOrchestrator: f.orchestrator, chatIdleReaper: f.reaper,
    });
    expect(f.slots.nativeClaudeRecovery).toMatchObject({
      runtime: f.nativeClaude, configuredOwnerIds: ["owner-1", "owner-1", "owner-2"], catalog: f.composedCatalog,
      executionRoots: "execution-roots", assertPersonalExecutionAllowed: undefined,
    });
    expect(f.input.resolveModule).toHaveBeenCalledWith("@finnaai/matrix");
    // The managed adapter adds matrix_pi to server.ts's own array, not a copy.
    expect(f.canonicalExecutableDriverKinds).toEqual(["claude", "matrix_pi"]);
    expect(firstOptions(createCanonicalChatRuntime)).toMatchObject({ catalog: { withBot: f.composedCatalog }, botChats: "bot-chats" });
    expect(f.bots.routineCli.bindCanonical).toHaveBeenCalledWith(f.orchestrator);
    expect(firstOptions(enableOwnerSharedAi)).toMatchObject({
      input: { host: f.host, orchestrator: f.orchestrator, providerCatalog: f.composedCatalog, matrixBot: "matrix-bot" },
    });
    expect(firstOptions(startBots)).toMatchObject({
      routineCliTransport: {
        binPath: "/opt/matrix/node_modules/@finnaai/matrix/bin/matrix.mjs", endpoint: "http://127.0.0.1:4100/api/routine-cli/execute",
      },
      configuredOwnerIds: ["owner-1", "clerk-1"], host: f.host, group: f.company, mailboxMembership: "membership",
    });
  });

  it("hands out closures that read server.ts's slots live, not values captured at startup", async () => {
    const f = fixture();
    await startCanonicalChat(f.input, f.slots);

    const getBots = firstOptions(createCompanyBotSetup).getBots as () => unknown;
    const pendingExecutionCount = firstOptions(startBots).pendingExecutionCount as () => number;
    const onSourceChanged = firstOptions(createMatrixAnthropicRuntime).onSourceChanged as () => void;
    const boundOrchestrator = f.nativeClaude.bind.mock.calls[0]![0] as () => unknown;
    const reconciler = f.backgroundChatProjection.setReconciler.mock.calls[0]![0] as (ownerId: string) => Promise<unknown>;
    const decorate = vi.mocked(composePhaseCatalog).mock.calls[0]![2] as (base: unknown) => unknown;
    const onSharedEvent = firstOptions(createCanonicalChatRuntime).onSharedEvent as (scopeId: string) => void;

    expect(getBots()).toBe(f.bots);
    expect(pendingExecutionCount()).toBe(3);
    onSourceChanged();
    expect(f.bots.cancelAnthropicInference).toHaveBeenCalledOnce();
    expect(boundOrchestrator()).toBe(f.orchestrator);
    await reconciler("owner-9");
    expect(f.orchestrator.reconcileActiveRuns).toHaveBeenLastCalledWith({ type: "personal", ownerId: "owner-9" });
    decorate("base");
    const ready = vi.mocked(withMatrixAnthropicProviderInstances).mock.calls[0]![2] as () => boolean;
    expect(ready()).toBe(true);
    onSharedEvent("scope-1");
    expect(f.broadcastScope).toHaveBeenCalledWith("scope-1");

    // server.ts resets these on shutdown; the closures must see it.
    f.slots.botServices = undefined;
    f.slots.canonicalChatOrchestrator = null;
    const replacement = vi.fn();
    f.setCollaboration({ eventRegistry: { broadcastScope: replacement }, organizationPrecondition: "membership" });

    expect(getBots()).toBeUndefined();
    expect(pendingExecutionCount()).toBe(0);
    onSourceChanged();
    expect(f.bots.cancelAnthropicInference).toHaveBeenCalledOnce();
    expect(boundOrchestrator()).toBeNull();
    const calls = f.orchestrator.reconcileActiveRuns.mock.calls.length;
    await expect(reconciler("owner-9")).resolves.toBeUndefined();
    expect(f.orchestrator.reconcileActiveRuns).toHaveBeenCalledTimes(calls);
    expect(ready()).toBe(false);
    onSharedEvent("scope-2");
    expect(replacement).toHaveBeenCalledWith("scope-2");
    expect(f.broadcastScope).not.toHaveBeenCalledWith("scope-2");
  });

  it("closes and clears usage analytics when no bot services start", async () => {
    const f = fixture({ bots: false });
    await startCanonicalChat(f.input, f.slots);

    expect(f.usage.classifier.close).toHaveBeenCalledOnce();
    expect(f.slots.chatUsageRuntime).toBeUndefined();
    expect(f.slots.botServices).toBeUndefined();
    expect(f.order.indexOf("usage.close")).toBeLessThan(f.order.indexOf("catalog"));
    expect(firstOptions(createGatewayChatAdapters)).toMatchObject({ botAdapter: undefined, managedBotAdapter: undefined });
    expect(f.canonicalExecutableDriverKinds).toEqual(["claude"]);
    expect(firstOptions(createCanonicalChatRuntime).catalog).toBe(f.composedCatalog);
  });
});
