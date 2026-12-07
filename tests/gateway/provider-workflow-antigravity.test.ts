import { afterEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { Hono } from "hono";
import type { TerminalRuntimeSocketClient } from "@matrix-os/terminal-runtime";
import { ANTIGRAVITY_INSTALLER_URL, officialInstallerCommand, type ProviderWorkflowConnectionOption } from "@matrix-os/contracts";
import { createAntigravityTerminalWorkflow } from "../../packages/gateway/src/ai-providers/antigravity-terminal-workflow.js";
import { createNativeProviderWorkflowAdapters } from "../../packages/gateway/src/ai-providers/provider-workflow-native.js";
import { createProviderWorkflowService, ProviderWorkflowNotStartedError } from "../../packages/gateway/src/ai-providers/provider-workflows.js";
import { createProviderWorkflowRoutes } from "../../packages/gateway/src/ai-providers/provider-workflow-routes.js";
import type { AntigravityCliProbe, AntigravityProbeResult } from "../../packages/gateway/src/coding-agents/antigravity-cli.js";
import type { ProviderSettingsStoreWriter } from "../../packages/gateway/src/ai-providers/provider-settings-store.js";

// Fixture shapes follow provider-workflow-native.test.ts (nativeFixture) and the Hermes Terminal workflow.
const ref = { workspaceId: "tws_11111111111111111111111111111111", tabId: "tt_11111111111111111111111111111111" };
const incarnation = "ti_11111111111111111111111111111111";
const google: ProviderWorkflowConnectionOption = { id: "google_terminal", providerId: "google", authKind: "subscription", method: "terminal",
  billingKind: "subscription", executionKind: "native", availability: "available" };
const ready: AntigravityProbeResult = { state: "ready", models: [{ id: "antigravity:gemini-3-pro", displayName: "Gemini 3 Pro" }],
  defaultModelId: "antigravity:gemini-3-pro", checkedAt: "2026-12-07T12:00:00.000Z", staleAfter: "2026-12-07T12:01:00.000Z" };
const login = (idempotencyKey = "attempt-1") => ({ harnessInstanceId: "harness_antigravity", kind: "login" as const, method: "terminal" as const, idempotencyKey });

function fixture(options: { rows?: Array<Record<string, unknown>>; probe?: AntigravityProbeResult[] } = {}) {
  const rows = options.rows ?? [];
  const snapshot = { revision: 4, access: { mode: "writable" }, harnesses: rows, harnessCatalog: [], accounts: [], accessSources: [] };
  const store = {
    getSnapshot: vi.fn(async () => snapshot),
    mutate: vi.fn(async () => ({ kind: "snapshot", snapshot })),
  } as unknown as ProviderSettingsStoreWriter;
  const results = [...(options.probe ?? [{ state: "signed_out" } as AntigravityProbeResult])];
  const probe = vi.fn<AntigravityCliProbe>(async () => (results.length > 1 ? results.shift()! : results[0]!));
  const terminal = {
    ensureWorkspace: vi.fn(async () => ({ id: ref.workspaceId })),
    createTab: vi.fn(async () => ({ id: ref.tabId, workspaceId: ref.workspaceId, incarnation })),
    terminateTab: vi.fn(async () => {}),
    listWorkspaces: vi.fn(async () => [{ tabs: [] as Array<{ id: string; workspaceId: string; incarnation: string; name: string }> }]),
    attach: vi.fn(),
  };
  return { snapshot, store, probe, results, terminal: terminal as typeof terminal & Pick<TerminalRuntimeSocketClient, "ensureWorkspace" | "createTab" | "terminateTab" | "listWorkspaces" | "attach">, rows };
}
const savedRow = (enabled: boolean) => ({ id: "harness_antigravity", harness: "antigravity", displayName: "Antigravity", installState: "installed",
  authState: enabled ? "authenticated" : "unauthenticated", enabled, configuredEnabled: enabled, loginMethods: [], selectedAccountId: null,
  route: { kind: "fixed", providerId: "antigravity", modelId: "antigravity:gemini-3-pro" } });

function workflow(f: ReturnType<typeof fixture>) {
  return createAntigravityTerminalWorkflow({ harnessInstanceId: "harness_antigravity", probe: f.probe, terminal: f.terminal, store: f.store });
}

afterEach(() => { vi.useRealTimers(); });

describe("Antigravity Sign in with Google workflow", () => {
  it("opens exactly the managed agy command in a foreground Terminal tab", async () => {
    vi.useFakeTimers();
    const f = fixture();
    const running = await workflow(f)({ request: login(), connectionOption: google, publish: vi.fn(), registerCleanup: vi.fn() });
    expect(f.terminal.createTab).toHaveBeenCalledOnce();
    const [workspaceId, tab] = f.terminal.createTab.mock.calls[0] as unknown as [string, { name: string; cwd: string; command: string[] }];
    expect(workspaceId).toBe(ref.workspaceId);
    expect(tab.command).toEqual(["sh", "-lc", "agy"]);
    expect(tab.cwd).toBe("");
    expect(tab.name).toMatch(/^provider-workflow-native-antigravity-login-[0-9a-f-]{36}$/);
    expect(Object.keys(tab).sort()).toEqual(["command", "cwd", "name"]);
    expect(running.terminalSessionId).toBe(`${ref.workspaceId}:${ref.tabId}`);
    await running.cancel();
  });

  it("keeps polling while agy is signed out and succeeds only after the probe reports ready", async () => {
    vi.useFakeTimers();
    const f = fixture({ rows: [savedRow(true)], probe: [{ state: "signed_out" }, { state: "signed_out" }, { state: "signed_out" }, ready] });
    const publish = vi.fn();
    await workflow(f)({ request: login(), connectionOption: google, publish, registerCleanup: vi.fn() });
    await vi.advanceTimersByTimeAsync(6_000);
    expect(publish).not.toHaveBeenCalledWith(expect.objectContaining({ state: "succeeded" }));
    expect(f.probe).toHaveBeenLastCalledWith({ refresh: true });
    await vi.advanceTimersByTimeAsync(3_000);
    await vi.waitFor(() => expect(publish).toHaveBeenCalledWith({ state: "succeeded", safeFailure: null }));
    // agy stays in its interactive UI after sign-in; the owner's tab keeps running.
    expect(f.terminal.terminateTab).not.toHaveBeenCalled();
    const calls = f.probe.mock.calls.length;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(f.probe.mock.calls.length).toBe(calls);
  });

  it("enables an Off Antigravity row once with one hashed idempotency key", async () => {
    vi.useFakeTimers();
    const f = fixture({ rows: [savedRow(false)], probe: [{ state: "signed_out" }, ready] });
    const publish = vi.fn();
    await workflow(f)({ request: login("enable-once"), connectionOption: google, publish, registerCleanup: vi.fn() });
    await vi.advanceTimersByTimeAsync(9_000);
    await vi.waitFor(() => expect(publish).toHaveBeenCalledWith({ state: "succeeded", safeFailure: null }));
    expect(f.store.mutate).toHaveBeenCalledOnce();
    expect(f.store.mutate).toHaveBeenCalledWith({ type: "set_harness_enabled", harnessInstanceId: "harness_antigravity", enabled: true,
      expectedRevision: 4, idempotencyKey: `connect-${createHash("sha256").update("enable-once").digest("hex")}` });
  });

  it("does not rewrite an already enabled row, and keeps checking while the row is not projected yet", async () => {
    vi.useFakeTimers();
    const enabled = fixture({ rows: [savedRow(true)], probe: [{ state: "signed_out" }, ready] });
    const publish = vi.fn();
    await workflow(enabled)({ request: login(), connectionOption: google, publish, registerCleanup: vi.fn() });
    await vi.advanceTimersByTimeAsync(3_000);
    await vi.waitFor(() => expect(publish).toHaveBeenCalledWith({ state: "succeeded", safeFailure: null }));
    expect(enabled.store.mutate).not.toHaveBeenCalled();

    // A slow first probe can leave Settings without the row for one read; that is not a failed sign-in.
    const late = fixture({ rows: [], probe: [{ state: "signed_out" }, ready] });
    const publishLate = vi.fn();
    await workflow(late)({ request: login(), connectionOption: google, publish: publishLate, registerCleanup: vi.fn() });
    await vi.advanceTimersByTimeAsync(3_000);
    await vi.waitFor(() => expect(late.store.getSnapshot).toHaveBeenCalledOnce());
    expect(publishLate).not.toHaveBeenCalled();
    late.rows.push(savedRow(true));
    await vi.advanceTimersByTimeAsync(3_000);
    await vi.waitFor(() => expect(publishLate).toHaveBeenCalledWith({ state: "succeeded", safeFailure: null }));

    // A row that never appears ends at expiry, with the tab closed.
    const never = fixture({ rows: [], probe: [{ state: "signed_out" }, ready] });
    const publishNever = vi.fn();
    await workflow(never)({ request: login(), connectionOption: google, publish: publishNever, registerCleanup: vi.fn() });
    await vi.advanceTimersByTimeAsync(600_000);
    await vi.waitFor(() => expect(publishNever).toHaveBeenCalledWith({ state: "expired", safeFailure: "expired" }));
    expect(never.terminal.terminateTab).toHaveBeenCalledWith(ref, incarnation);
    expect(publishNever).not.toHaveBeenCalledWith(expect.objectContaining({ state: "failed" }));
  });

  it("lets expiry retry cleanup after a cancel during completion fails to close the tab", async () => {
    vi.useFakeTimers();
    const f = fixture({ rows: [savedRow(true)], probe: [{ state: "signed_out" }, ready] });
    let releaseSnapshot!: () => void;
    (f.store.getSnapshot as ReturnType<typeof vi.fn>).mockImplementationOnce(() => new Promise(resolve => { releaseSnapshot = () => resolve(f.snapshot); }));
    f.terminal.terminateTab.mockRejectedValueOnce(new Error("socket closed"));
    const publish = vi.fn();
    const running = await workflow(f)({ request: login(), connectionOption: google, publish, registerCleanup: vi.fn() });
    await vi.advanceTimersByTimeAsync(3_000);
    await vi.waitFor(() => expect(f.store.getSnapshot).toHaveBeenCalledOnce());
    const cancelling = running.cancel();
    releaseSnapshot();
    await expect(cancelling).rejects.toThrow("socket closed");
    expect(publish).not.toHaveBeenCalledWith(expect.objectContaining({ state: "succeeded" }));
    await vi.advanceTimersByTimeAsync(600_000);
    await vi.waitFor(() => expect(f.terminal.terminateTab).toHaveBeenCalledTimes(2));
    await vi.waitFor(() => expect(publish).toHaveBeenCalledWith({ state: "expired", safeFailure: "expired" }));
  });

  it("runs one probe at a time while a slow agy models check is outstanding", async () => {
    vi.useFakeTimers();
    const f = fixture();
    await workflow(f)({ request: login(), connectionOption: google, publish: vi.fn(), registerCleanup: vi.fn() });
    let release!: (value: AntigravityProbeResult) => void;
    f.probe.mockImplementation(() => new Promise(resolve => { release = resolve; }));
    const before = f.probe.mock.calls.length;
    await vi.advanceTimersByTimeAsync(3_000);
    expect(f.probe.mock.calls.length).toBe(before + 1);
    await vi.advanceTimersByTimeAsync(12_000);
    expect(f.probe.mock.calls.length).toBe(before + 1);
    release({ state: "signed_out" });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(f.probe.mock.calls.length).toBe(before + 2);
  });

  it("expires after ten minutes, terminates the exact tab, and stops polling", async () => {
    vi.useFakeTimers();
    const f = fixture();
    const publish = vi.fn();
    await workflow(f)({ request: login(), connectionOption: google, publish, registerCleanup: vi.fn() });
    await vi.advanceTimersByTimeAsync(600_000);
    await vi.waitFor(() => expect(publish).toHaveBeenCalledWith({ state: "expired", safeFailure: "expired" }));
    expect(f.terminal.terminateTab).toHaveBeenCalledWith(ref, incarnation);
    const calls = f.probe.mock.calls.length;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(f.probe.mock.calls.length).toBe(calls);
  });

  it("cancel terminates the tab and never publishes success afterwards", async () => {
    vi.useFakeTimers();
    const f = fixture({ rows: [savedRow(true)] });
    const publish = vi.fn();
    const running = await workflow(f)({ request: login(), connectionOption: google, publish, registerCleanup: vi.fn() });
    await running.cancel();
    expect(f.terminal.terminateTab).toHaveBeenCalledWith(ref, incarnation);
    f.results.splice(0, f.results.length, ready);
    await vi.advanceTimersByTimeAsync(9_000);
    expect(publish).not.toHaveBeenCalledWith(expect.objectContaining({ state: "succeeded" }));
  });

  it("keeps a lost createTab reply fenced until its tab can be found and reaped", async () => {
    const f = fixture();
    f.terminal.createTab.mockRejectedValueOnce(new Error("synthetic lost reply"));
    let cleanup: (() => Promise<void>) | undefined;
    await expect(workflow(f)({ request: login(), connectionOption: google, publish: vi.fn(), registerCleanup: cancel => { cleanup = cancel; } }))
      .rejects.toThrow("synthetic lost reply");
    // An absent tab does not prove the command never started: admission stays held.
    await expect(cleanup!()).rejects.toThrow("unavailable");
    expect(f.terminal.terminateTab).not.toHaveBeenCalled();
    const name = (f.terminal.createTab.mock.calls[0]![1] as { name: string }).name;
    f.terminal.listWorkspaces.mockResolvedValue([{ tabs: [{ id: ref.tabId, workspaceId: ref.workspaceId, incarnation, name }] }]);
    await cleanup!();
    expect(f.terminal.terminateTab).toHaveBeenCalledWith(ref, incarnation);
  });

  it("keeps retrying cleanup of an ambiguous launch on its own until the tab is reaped", async () => {
    vi.useFakeTimers();
    const f = fixture();
    f.terminal.createTab.mockRejectedValueOnce(new Error("synthetic lost reply"));
    await expect(workflow(f)({ request: login(), connectionOption: google, publish: vi.fn(), registerCleanup: vi.fn() }))
      .rejects.toThrow("synthetic lost reply");
    expect(f.terminal.terminateTab).not.toHaveBeenCalled();
    const name = (f.terminal.createTab.mock.calls[0]![1] as { name: string }).name;
    f.terminal.listWorkspaces.mockResolvedValue([{ tabs: [{ id: ref.tabId, workspaceId: ref.workspaceId, incarnation, name }] }]);
    await vi.advanceTimersByTimeAsync(30_000);
    await vi.waitFor(() => expect(f.terminal.terminateTab).toHaveBeenCalledWith(ref, incarnation));
    const calls = f.terminal.listWorkspaces.mock.calls.length;
    await vi.advanceTimersByTimeAsync(120_000);
    expect(f.terminal.listWorkspaces.mock.calls.length).toBe(calls);
  });

  it.each([
    ["wrong option id", { ...google, id: "google_device" }],
    ["wrong provider", { ...google, id: "openai_terminal", providerId: "openai" as const }],
    ["api key", { id: "google_api_key", providerId: "google" as const, authKind: "api_key" as const, billingKind: "api_key" as const, executionKind: "native" as const, availability: "available" as const }],
    ["unavailable", { ...google, availability: "unavailable" as const, unavailableReason: "not_installed" as const }],
    ["missing option", undefined],
  ])("refuses an unqualified start before any launch: %s", async (_name, option) => {
    const f = fixture();
    await expect(workflow(f)({ request: login(), connectionOption: option, publish: vi.fn(), registerCleanup: vi.fn() }))
      .rejects.toBeInstanceOf(ProviderWorkflowNotStartedError);
    expect(f.terminal.createTab).not.toHaveBeenCalled();
  });

  it("refuses to start when agy is missing and completes without a tab when already signed in", async () => {
    const missing = fixture({ probe: [{ state: "missing" }] });
    await expect(workflow(missing)({ request: login(), connectionOption: google, publish: vi.fn(), registerCleanup: vi.fn() }))
      .rejects.toBeInstanceOf(ProviderWorkflowNotStartedError);
    expect(missing.terminal.createTab).not.toHaveBeenCalled();

    const signedIn = fixture({ rows: [savedRow(true)], probe: [ready] });
    const publish = vi.fn();
    const running = await workflow(signedIn)({ request: login(), connectionOption: google, publish, registerCleanup: vi.fn() });
    expect(signedIn.terminal.createTab).not.toHaveBeenCalled();
    expect(running.terminalSessionId).toBeUndefined();
    expect(publish).toHaveBeenCalledWith({ state: "succeeded", safeFailure: null });
  });
});

describe("Antigravity native workflow adapter", () => {
  const driver = (installState: "installed" | "missing") => ({ id: "antigravity", displayName: "Antigravity", kind: "cli", installState,
    health: installState === "installed" ? "stopped" : "stopped", setupActions: [], capabilities: [] });
  const create = (f: ReturnType<typeof fixture>, installState: "installed" | "missing", withProbe = true) =>
    createNativeProviderWorkflowAdapters({ store: f.store, terminal: f.terminal, ...(withProbe ? { antigravityProbe: f.probe } : {}),
      inventory: async () => [driver(installState)] as never, hostControl: { available: false, run: vi.fn() } });

  it("gives a signed-out installed agy a Sign in with Google row before Settings has a saved row", async () => {
    const f = fixture();
    const [adapter] = await create(f, "installed");
    expect(adapter).toMatchObject({ harnessInstanceId: "harness_antigravity", harness: "antigravity", installState: "installed",
      loginMethods: ["terminal"], apiKeyProviders: [], install: false, uninstall: false, connectionOptions: [google] });
    expect(adapter!.verifyKey).toBeUndefined();
  });

  it("re-admits a saved signed-out row and never borrows OpenCode or npm behavior", async () => {
    const f = fixture({ rows: [{ ...savedRow(false), installState: "installed" }] });
    const opencodeConnection = { capabilities: vi.fn(async () => ({ login: true, apiKey: true })), verifyKey: vi.fn(), apiKeyProviders: vi.fn(async () => ["openai"]) };
    const adapters = await createNativeProviderWorkflowAdapters({ store: f.store, terminal: f.terminal, antigravityProbe: f.probe,
      opencodeConnection: opencodeConnection as never, inventory: async () => [driver("installed")] as never, hostControl: { available: false, run: vi.fn() } });
    expect(adapters).toHaveLength(1);
    expect(adapters[0]).toMatchObject({ harness: "antigravity", loginMethods: ["terminal"], apiKeyProviders: [], connectionOptions: [google] });
    expect(opencodeConnection.capabilities).not.toHaveBeenCalled();
  });

  it("offers no sign-in without the shared probe", async () => {
    const f = fixture();
    const [adapter] = await create(f, "installed", false);
    expect(adapter).toMatchObject({ loginMethods: [], connectionOptions: [] });
  });

  it("dispatches Sign in with Google to the Terminal workflow", async () => {
    vi.useFakeTimers();
    const f = fixture();
    const [adapter] = await create(f, "installed");
    const running = await adapter!.start({ request: login(), connectionOption: google, publish: vi.fn(), registerCleanup: vi.fn() });
    expect((f.terminal.createTab.mock.calls[0]![1] as { command: string[] }).command).toEqual(["sh", "-lc", "agy"]);
    await running.cancel();
  });

  it("installs with Google's official installer into the managed prefix and confirms through the probe", async () => {
    const f = fixture({ probe: [{ state: "missing" }] });
    const [adapter] = await create(f, "missing");
    expect(adapter).toMatchObject({ install: true, uninstall: false });
    let frames!: Parameters<TerminalRuntimeSocketClient["attach"]>[0];
    f.terminal.attach.mockImplementation(input => { frames = input; return { close: vi.fn(), send: vi.fn() }; });
    const publish = vi.fn();
    await adapter!.start({ request: { harnessInstanceId: "harness_antigravity", kind: "install", idempotencyKey: "install" }, publish, registerCleanup: vi.fn() });
    const tab = f.terminal.createTab.mock.calls[0]![1] as { name: string; command: string[]; agent?: unknown };
    expect(tab.name).toMatch(/^provider-workflow-native-antigravity-install-/);
    expect(tab.agent).toBeUndefined();
    expect(tab.command).toEqual(["sh", "-lc", `export MATRIX_NODE_PREFIX='/opt/matrix/runtime/node'; export PATH="$MATRIX_NODE_PREFIX/bin:$PATH"; ${officialInstallerCommand(ANTIGRAVITY_INSTALLER_URL)}`]);
    f.results.splice(0, f.results.length, { state: "signed_out" });
    frames.onFrame({ type: "exit", revision: 1, exitCode: 0, terminalRef: ref } as never);
    await vi.waitFor(() => expect(publish).toHaveBeenCalledWith({ state: "succeeded", safeFailure: null }));
    expect(f.probe).toHaveBeenLastCalledWith({ refresh: true });
  });

  it("reports a failed install when agy is still missing after the installer exits", async () => {
    const f = fixture({ probe: [{ state: "missing" }] });
    const [adapter] = await create(f, "missing");
    let frames!: Parameters<TerminalRuntimeSocketClient["attach"]>[0];
    f.terminal.attach.mockImplementation(input => { frames = input; return { close: vi.fn(), send: vi.fn() }; });
    const publish = vi.fn();
    await adapter!.start({ request: { harnessInstanceId: "harness_antigravity", kind: "install", idempotencyKey: "install" }, publish, registerCleanup: vi.fn() });
    frames.onFrame({ type: "exit", revision: 1, exitCode: 0, terminalRef: ref } as never);
    await vi.waitFor(() => expect(publish).toHaveBeenCalledWith({ state: "failed", safeFailure: "unavailable" }));
  });
});

describe("Antigravity workflow presentation negotiation", () => {
  async function routes() {
    const f = fixture();
    const adapters = await createNativeProviderWorkflowAdapters({ store: f.store, terminal: f.terminal, antigravityProbe: f.probe,
      inventory: async () => [{ id: "antigravity", displayName: "Antigravity", kind: "cli", installState: "installed", health: "stopped", setupActions: [], capabilities: [] }] as never,
      hostControl: { available: false, run: vi.fn() } });
    const service = createProviderWorkflowService({ ownerId: "owner", adapters });
    const app = new Hono();
    app.route("/api/ai", createProviderWorkflowRoutes({ service, getPrincipal: () => ({ userId: "owner" }) }));
    return app;
  }
  it("returns Antigravity rows only to clients that send includeAntigravity=true", async () => {
    const app = await routes();
    const harnesses = async (path: string) => ((await (await app.request(path)).json()) as Array<{ harness: string }>).map(row => row.harness);
    expect(await harnesses("/api/ai/provider-settings/workflows/v2/capabilities?includeAntigravity=true")).toEqual(["antigravity"]);
    expect(await harnesses("/api/ai/provider-settings/workflows/v2/capabilities")).toEqual([]);
    expect(await harnesses("/api/ai/provider-settings/workflows/capabilities?connectionVersion=2")).toEqual([]);
    expect(await harnesses("/api/ai/provider-settings/workflows/capabilities")).toEqual([]);
    expect((await app.request("/api/ai/provider-settings/workflows/v2/capabilities?includeAntigravity=yes")).status).toBe(400);
  });
});

describe("Antigravity workflow runtime wiring", () => {
  it("passes the shared probe into the production workflow runtime", async () => {
    const { createNativeProviderWorkflowRuntime } = await import("../../packages/gateway/src/server/native-provider-workflow-runtime.js");
    const f = fixture();
    const app = new Hono();
    const runtime = await createNativeProviderWorkflowRuntime({ app, homePath: "/synthetic/runtime", ownerId: "owner",
      getPrincipal: () => ({ userId: "owner" }), store: f.store, terminal: f.terminal as never, profileGuard: {} as never,
      antigravityProbe: f.probe,
      inventory: async () => ({ drivers: [{ id: "antigravity", displayName: "Antigravity", kind: "cli", installState: "installed", health: "stopped", setupActions: [], capabilities: [] }] as never }) });
    try {
      const response = await app.request("/api/ai/provider-settings/workflows/v2/capabilities?includeAntigravity=true");
      expect(await response.json()).toEqual([expect.objectContaining({ harness: "antigravity", loginMethods: ["terminal"], connectionOptions: [google] })]);
    } finally { await runtime.close(); }
  });
});
