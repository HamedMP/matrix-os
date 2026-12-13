import { afterEach, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { closeAppAiCapabilities } from "../../packages/gateway/src/server/app-capabilities.js";
import { createPiSdkAppCompletion } from "../../packages/gateway/src/app-ai/pi-sdk-completion.js";
import { createGenericNativeWriter } from "../../packages/gateway/src/ai-providers/generic-native-writer.js";
import { initializeGatewayChannels } from "../../packages/gateway/src/startup/channels.js";
import { createCodingAgentNotificationPreferenceStore } from "../../packages/gateway/src/coding-agents/notification-preferences.js";
import { createConversationStore } from "../../packages/gateway/src/conversations.js";

const channelCleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const cleanup of channelCleanups.splice(0)) await cleanup();
  vi.restoreAllMocks();
});

async function shutdownFixture(appAiRuntime: { close(): Promise<void> }) {
  const calls: string[] = [];
  const service = (name: string) => Object.fromEntries(
    ["close", "stop", "shutdown", "dispose", "destroy", "release", "waitForIdle", "shutdownAll", "shutdownPostHog"].map(method => [method, vi.fn(async () => { calls.push(`${name}.${method}`); })]),
  );
  const logBestEffortFailure = vi.fn();
  const terminalLaunchRuntime = service("terminal launch");
  const nativeClaudeChatRuntime = service("native Claude");
  const beginNativeShutdown = vi.fn(() => { calls.push("native Claude.beginShutdown"); });
  Object.assign(nativeClaudeChatRuntime, { beginShutdown: beginNativeShutdown });
  const homePath = await mkdtemp(join(tmpdir(), "gateway-shutdown-channels-"));
  const channels = initializeGatewayChannels({
    homePath, configPath: join(homePath, "system/config.json"), codingAgentThreadStore: undefined,
    codingAgentNotificationPreferenceStore: createCodingAgentNotificationPreferenceStore({ homePath, ownerIds: [] }),
    conversations: createConversationStore(homePath), pushTokens: null,
    dispatcher: { dispatch: async () => { throw new Error("No inbound channels enabled"); } } as never,
    finalizeWithSummary: async () => {}, logBestEffortFailure,
    channelStt: async () => { throw new Error("No voice channel enabled"); },
  });
  channelCleanups.push(async () => {
    await channels.closeChannels();
    await channels.channelManager.stop();
    await rm(homePath, { recursive: true, force: true });
  });
  const disposePush = channels.pushAdapter.dispose.bind(channels.pushAdapter);
  vi.spyOn(channels.pushAdapter, "dispose").mockImplementation(() => {
    disposePush();
    calls.push("push.dispose");
  });
  const dependencies = {
    appAiRuntime, closeAppAiCapabilities, logBestEffortFailure, terminalLaunchRuntime, nativeClaudeChatRuntime,
    nativeClaudeRecovery: undefined,
    appOs: service("App OS"), terminalAgentServices: service("terminal agents"), localTerminalAgentToken: service("local terminal token"),
    browserLab: service("browser lab"), sharedBrowserRuntime: service("shared browser"),
    supervisedBrowserRuntime: service("browser approvals"),
    managedFeatureRestart: service("managed feature restart"),
    githubDeveloperSetup: service("GitHub developer setup"),
    studioV2: service("Studio v2"),
    // Later teardown steps in server.ts close(): keep the harness in step with the production body.
    terminalTabCredentials: service("terminal tab credentials"), stopCron: vi.fn(), browserView: service("browser view"),
    publicApi: service("public API"),
    jevInboxRuntime: null, chatDriveContext: service("drive"), matrixMcpCapabilities: service("mcp"),
    workspaceStartupRecoveryController: service("recovery"), terminalPasteAssetCleanup: service("paste"),
    chatIdleReaper: null, chatAttachmentCleanup: service("attachments"),
    hookRunner: { fireVoidHook: vi.fn(async () => undefined) }, pluginRegistry: { getServices: () => [] },
    usageHistory: service("usage history"),
    heartbeat: service("heartbeat"), watchdog: service("watchdog"), proactiveHeartbeat: service("proactive"), cronService: service("cron"),
    localChatImportLifecycle: service("imports"), matrixAnthropicRuntime: service("anthropic"), matrixOpenAiRuntime: service("openai"), providerWorkflowLifecycle: service("provider workflows"),
    backgroundChatProjection: service("projection"), slackRuntime: service("Slack"), companyBotSetup: service("company bots"), canonicalChatOrchestrator: service("chats"), chatSeams: service("chat seams"), botServices: service("bots"),
    canonicalChatRuntime: { agents: service("agents"), closeMemoryUsage: async () => undefined }, gatewayCollaboration: service("collaboration"), scopeRuntimeHost: service("scope"),
    backgroundAgentRuntime: service("background agents"), codingAgentWorkspaceRuntime: service("workspaces"),
    workspaceSessionRuntimeBridge: service("workspace bridge"), terminalLiveOwnership: service("terminal"),
    herdrViewers: { drain: vi.fn(() => { calls.push("herdr viewers.drain"); }) }, herdrSessions: service("herdr sessions"),
    privateNetwork: { close: vi.fn(() => { calls.push("private network.close"); }) },
    homeUtilityRoutes: { close: vi.fn(async () => { calls.push("home utility routes.close"); }) },
    agentRuntimeServices: { controller: service("controller") }, aiProviderService: service("providers"),
    fundedAdmission: service("funded admission"), fundedCredentialProvider: service("funded credentials"), jevRuntime: null,
    codingAgentTurnLifecycle: service("turns"), codexEventBridge: null, codingAgentThreadStream: null,
    notificationPresence: service("notification presence"),
    closeChannels: channels.closeChannels, codingAgentSessionStopReconciler: service("reconciler"),
    drainReconnectableAbortEntries: vi.fn(), reconnectableAbortControllers: new Map(), canvasCleanupTimer: null, canvasSubscriptionHub: null,
    ownerDatabaseServices: { backgroundRepairs: service("background repairs") },
    systemActivityCandidates: new Set(), channelManager: channels.channelManager, customMcp: service("custom MCP"),
    processManager: service("processes"), forwardTunnelHub: service("tunnels"), watcher: service("watcher"),
    homeMirrorLifecycle: { mirror: null, startup: null }, syncR2: null,
    canonicalChatEventStream: null, chatRepository: service("Chat database"), closeCanonicalChatEventLifecycle: vi.fn(),
    canvasRepository: service("canvas database"), socialRoutes: service("social"), appDb: service("app database"),
    officeDocuments: service("office documents"),
    platformDb: service("platform database"), posthogErrorTracker: service("telemetry"), server: service("HTTP"),
  };
  // Exercise the actual production teardown sequence without booting a gateway.
  const source = ts.createSourceFile("server.ts", await readFile("packages/gateway/src/server.ts", "utf8"), ts.ScriptTarget.Latest, true);
  let body = "";
  let parameters = "";
  function visit(node: ts.Node): void {
    if (ts.isMethodDeclaration(node) && node.name.getText(source) === "close" && node.body?.getText(source).includes("appAiRuntime")) {
      body = node.body.getText(source);
      // close(options = {}) reads its own parameters (drainForRestart); keep them so the body runs as written.
      parameters = node.parameters.map(parameter => parameter.getText(source)).join(", ");
    }
    node.forEachChild(visit);
  }
  visit(source);
  expect(body).not.toBe("");
  const script = ts.transpileModule(`const close = async (${parameters}) => ${body};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  const close = new Function(...Object.keys(dependencies), `${script};return close;`)(...Object.values(dependencies)) as () => Promise<void>;
  return { close, calls, logBestEffortFailure, terminalLaunchRuntime, nativeClaudeChatRuntime, officeDocuments: dependencies.officeDocuments };
}

it("continues the actual gateway shutdown after app AI cleanup rejects", async () => {
  const failure = new Error("uncertain provider drain");
  const appAiRuntime = { close: vi.fn(async () => { throw failure; }) };
  const shutdown = await shutdownFixture(appAiRuntime);
  await expect(shutdown.close()).resolves.toBeUndefined();
  expect(appAiRuntime.close).toHaveBeenCalledOnce();
  expect(shutdown.terminalLaunchRuntime.close).toHaveBeenCalledOnce();
  expect(shutdown.nativeClaudeChatRuntime.close).toHaveBeenCalledOnce();
  expect(shutdown.logBestEffortFailure).toHaveBeenCalledWith("App AI adapter shutdown failed", failure);
  expect(shutdown.calls).toEqual(expect.arrayContaining([
    "anthropic.close", "openai.close", "Slack.close", "chats.close", "bots.close", "company bots.close", "providers.close", "Chat database.release",
    "app database.destroy", "platform database.destroy", "telemetry.shutdown", "browser lab.close", "shared browser.close", "browser approvals.close", "notification presence.close", "HTTP.close",
  ]));
  expect(shutdown.calls.indexOf("notification presence.close")).toBeLessThan(shutdown.calls.indexOf("app database.destroy"));
  expect(shutdown.calls.indexOf("browser approvals.close")).toBeLessThan(shutdown.calls.indexOf("platform database.destroy"));
  // A background repair writes through the Chat repository; it stops first.
  expect(shutdown.calls.indexOf("background repairs.stop")).toBeGreaterThanOrEqual(0);
  expect(shutdown.calls.indexOf("background repairs.stop")).toBeLessThan(shutdown.calls.indexOf("Chat database.release"));
  expect(shutdown.calls.indexOf("chats.close")).toBeLessThan(shutdown.calls.indexOf("native Claude.close"));
  expect(shutdown.calls.indexOf("native Claude.close")).toBeLessThan(shutdown.calls.indexOf("terminal launch.close"));
  expect(shutdown.calls).toContain("private network.close");
  // The Matrix Store's timers and job runner stop with the gateway (ENG-764).
  expect(shutdown.calls).toContain("home utility routes.close");
  // Herdr viewers are drained before the herdr-core connection closes.
  expect(shutdown.calls.indexOf("herdr viewers.drain")).toBeGreaterThan(-1);
  expect(shutdown.calls.indexOf("herdr viewers.drain")).toBeLessThan(shutdown.calls.indexOf("herdr sessions.close"));
  // App OS calls stop before the terminal services they use close.
  expect(shutdown.calls.indexOf("App OS.close")).toBeGreaterThan(-1);
  expect(shutdown.calls.indexOf("App OS.close")).toBeLessThan(shutdown.calls.indexOf("terminal agents.close"));
  // So do their sockets, and before the writers they could hold.
  for (const later of ["terminal.close", "Chat database.release", "HTTP.close"]) {
    expect(shutdown.calls.indexOf("App OS.close")).toBeLessThan(shutdown.calls.indexOf(later));
  }
  // The hourly push token sweep stops before the owner database closes.
  expect(shutdown.calls.indexOf("push.dispose")).toBeGreaterThan(-1);
  expect(shutdown.calls.indexOf("push.dispose")).toBeLessThan(shutdown.calls.indexOf("app database.destroy"));
  expect(shutdown.calls.at(-1)).toBe("HTTP.close");
  // Terminal tab credentials are revoked first, then native Claude stops taking new work.
  expect(shutdown.calls.slice(0, 4)).toEqual(["terminal tab credentials.close", "native Claude.beginShutdown", "managed feature restart.close", "GitHub developer setup.close"]);
});

it("logs an office documents close failure and still finishes gateway teardown", async () => {
  const failure = new Error("office sessions did not drain");
  const shutdown = await shutdownFixture({ close: vi.fn(async () => {}) });
  const office = shutdown.officeDocuments;
  office.close.mockImplementationOnce(async () => { throw failure; });
  await expect(shutdown.close()).resolves.toBeUndefined();
  expect(office.close).toHaveBeenCalledOnce();
  expect(shutdown.logBestEffortFailure).toHaveBeenCalledWith("Office documents shutdown failed", failure);
  expect(shutdown.calls.at(-1)).toBe("HTTP.close");
});

it.each(["rejects", "throws"])("finishes gateway teardown when native Claude cleanup %s without hiding failure", async mode => {
  const failure = new Error("uncertain native Claude drain");
  const shutdown = await shutdownFixture({ close: vi.fn(async () => {}) });
  let release = () => {};
  shutdown.nativeClaudeChatRuntime.close.mockImplementationOnce(() => {
    shutdown.calls.push("native Claude.close");
    if (mode === "throws") throw failure;
    return new Promise<void>((_resolve, reject) => { release = () => reject(failure); });
  });
  const closing = expect(shutdown.close()).rejects.toBe(failure);
  try {
    if (mode === "rejects") {
      await vi.waitFor(() => expect(shutdown.nativeClaudeChatRuntime.close).toHaveBeenCalledOnce());
      expect(shutdown.terminalLaunchRuntime.close).not.toHaveBeenCalled();
      release();
    }
    await closing;
    expect(shutdown.calls).toEqual(expect.arrayContaining([
      "terminal launch.close", "shared browser.close", "collaboration.shutdown", "Chat database.release",
      "app database.destroy", "platform database.destroy", "telemetry.shutdown", "HTTP.close",
    ]));
    expect(shutdown.calls.indexOf("native Claude.close")).toBeLessThan(shutdown.calls.indexOf("terminal launch.close"));
    expect(shutdown.calls.at(-1)).toBe("HTTP.close");
  } finally { release(); await closing; }
});

it("continues shutdown while retaining the real Pi writer fence after forced worker termination", async () => {
  const home = await mkdtemp(join(tmpdir(), "app-ai-shutdown-"));
  const marker = join(home, "refresh-started.json");
  const entry = join(home, "sdk.mjs");
  let scratch: string | undefined;
  await mkdir(join(home, ".pi/agent"), { recursive: true });
  await writeFile(join(home, ".pi/agent/auth.json"), JSON.stringify({ openai: { type: "api_key", key: "synthetic" } }));
  await writeFile(entry, `
import {readFile,writeFile} from 'node:fs/promises';
export class FileAuthStorageBackend {
  constructor(path){this.path=path;}
  async withLockAsync(fn){const value=await fn(await readFile(this.path,'utf8'));if(value.next!==undefined)await writeFile(this.path,value.next);return value.result;}
}
export class ModelRuntime {
  static async create(options){const runtime=new ModelRuntime();runtime.options=options;return runtime;}
  getError(){return undefined;}
  getPhysicalModel(provider,id){return {provider,id,api:'openai-completions',baseUrl:'https://api.openai.com/v1',maxTokens:8192};}
  async getAuth(model){await this.options.credentials.modify(model.provider,async()=>{
    await writeFile(${JSON.stringify(marker)},JSON.stringify({scratch:process.cwd()}));await new Promise(()=>{});
  });}
}
`);
  const pi = createPiSdkAppCompletion({ homePath: home, discover: async () => ({ node: process.execPath, entry: pathToFileURL(entry).href, env: {}, cwd: home }) });
  const pending = pi.generate({ providerId: "openai", modelId: "fixture", prompt: "No inference", signal: new AbortController().signal, revalidate: async () => true }).catch(error => error);
  try {
    await vi.waitFor(async () => { scratch = JSON.parse(await readFile(marker, "utf8")).scratch; }, { timeout: 2000 });
    const shutdown = await shutdownFixture(pi);
    vi.useFakeTimers();
    const closing = shutdown.close().then(() => ({ ok: true }), error => ({ ok: false, error }));
    await vi.advanceTimersByTimeAsync(20_100);
    expect(await closing).toEqual({ ok: true });
    expect(shutdown.terminalLaunchRuntime.close).toHaveBeenCalledOnce();
    expect(shutdown.nativeClaudeChatRuntime.close).toHaveBeenCalledOnce();
    expect(await pending).toBeInstanceOf(Error);
    expect(shutdown.logBestEffortFailure).toHaveBeenCalledWith("App AI adapter shutdown failed", expect.any(Error));
    expect(shutdown.calls).toContain("Slack.close");
    expect(shutdown.calls).toContain("company bots.close");
    expect(shutdown.calls).toContain("platform database.destroy");
    expect(shutdown.calls.at(-1)).toBe("HTTP.close");
    expect(shutdown.calls.slice(0, 4)).toEqual(["terminal tab credentials.close", "native Claude.beginShutdown", "managed feature restart.close", "GitHub developer setup.close"]);
    const fence = join(dirname(home), ".matrix-private", basename(home), "native-writers/pi.json");
    expect(await readFile(fence, "utf8")).toBeTruthy();
    await expect(createGenericNativeWriter(home).acquire("pi")).rejects.toThrow();
  } finally {
    vi.useRealTimers();
    await pi.close().catch(error => console.warn("[test] uncertain worker remains fenced", error instanceof Error ? error.name : "UnknownError"));
    await pending;
    if (scratch) await rm(scratch, { recursive: true, force: true });
    await rm(join(dirname(home), ".matrix-private", basename(home)), { recursive: true, force: true });
    await rm(home, { recursive: true, force: true });
  }
});
