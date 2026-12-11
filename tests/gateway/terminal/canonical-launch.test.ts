import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { setTimeout as sleep } from "node:timers/promises";
import { createTerminalWorkspaceRoutes } from "../../../packages/gateway/src/shell/workspace-routes.js";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createCanonicalTerminalLaunch } from "../../../packages/gateway/src/terminal/canonical-launch.js";
import { claudeNativeSessionFacts } from "../../../packages/gateway/src/terminal/native-session-facts.js";
import { createResumeFacts } from "../../../packages/gateway/src/chat/resume-facts.js";
import type { TerminalSourcePort, RetainedTerminalStartup } from "../../../packages/gateway/src/terminal/retained-binding.js";
import { TerminalRuntime } from "../../../packages/terminal-runtime/src/runtime.js";
import { TerminalWorkspaceStore } from "../../../packages/terminal-runtime/src/workspace-store.js";
import { hostedLaunchRepoRecorder, readHostedLaunchRepoFacts, type HostedLaunchRepoRecorder } from "../../../packages/terminal-runtime/src/hosted-launch-repo-facts.js";
import { createTerminalTabCredentials, type TerminalCredentialEnvironment } from "../../../packages/gateway/src/terminal-agent/tab-credential.js";
const principal = { userId: "clerk_actual", source: "jwt" as const }, generation = "gen_" + "b".repeat(64);
const supervisor = { pid: 10, ppid: 1, uid: 501, gid: 20, start: "10" }, hostIdentity = { ...supervisor, pid: 20, ppid: 10, start: "20" }, root = { ...supervisor, pid: 30, ppid: 20, start: "30" };
const closes: Array<() => Promise<unknown>> = [];
afterEach(async () => { for (const close of closes.splice(0).reverse()) await close(); });
async function fixture(limits: { maxTabsPerWorkspace?: number; maxTabsTotal?: number; maxObservers?: number } = {},
  unavailable?: "computer" | "native-tab-support", privateEnvironment = false, launchRepo?: HostedLaunchRepoRecorder) {
  const isShared = vi.fn(async (_ref: import("@matrix-os/contracts").TerminalRef, _incarnation: string) => false);
  const home = await mkdtemp("/tmp/t7join-"); closes.push(() => rm(home, { recursive: true, force: true }));
  const store = new TerminalWorkspaceStore({ homePath: home }); const channel = new AbortController(); let boundCurrent = true;
  let nativeSessionPending = false;
  const startup: RetainedTerminalStartup = { heldGeneration: "private-held-launch", signal: channel.signal, current: () => boundCurrent && !channel.signal.aborted,
    verifyCurrent: async () => boundCurrent && !channel.signal.aborted, retire: vi.fn(() => channel.abort()),
    nativeSessionPending: () => nativeSessionPending,
    identity: { type: "terminal.bound", admissionId: "de000000-0000-4000-8000-000000000703", supervisor, host: hostIdentity, root, invocationId: "c".repeat(32), generation } };
  let beforeJoin: unknown, port: TerminalSourcePort | undefined;
  const zellij = { ensureSession: vi.fn(async () => {}), createTab: vi.fn(async () => { beforeJoin = await port?.invoke({ operation: "list" }, root, new AbortController().signal); return { tabId: 1, paneId: "terminal_1" }; }),
    subscribeWorkspace: vi.fn(async () => ({ close: async () => {} })), openAttachment: vi.fn() };
  const runtime = new TerminalRuntime({ store, zellij, ...limits, nativeHosts: { attachCommand: async ref => ["/fixed/node", "/fixed/terminal-io-attach.mjs", ref.path], inspect: async () => ({ status: "running" }), stop: vi.fn() } }); closes.push(() => runtime.shutdown());
  const workspace = await runtime.ensureWorkspace(), path = home + "/matrix-terminal-" + "a".repeat(32) + "/io.sock";
  const start = vi.fn(async (input: { onPrepared?: (reference: { path: string }) => Promise<void>; onDispatchSettled?: () => void; onBound?: (value: RetainedTerminalStartup) => Promise<TerminalSourcePort | undefined> }) => { await input.onPrepared?.({ path }); port = await input.onBound?.(startup); input.onDispatchSettled?.(); return { reference: { path }, status: "running" as const }; });
  const credentials = createTerminalTabCredentials();
  const lifetime = new AbortController();
  let token = "";
  const host = { start, ...(privateEnvironment ? {
    async startWithEnvironment(input: Parameters<typeof start>[0], env: TerminalCredentialEnvironment) {
      token = env.MATRIX_TERMINAL_TOKEN;
      return { ...await start(input), lifetime: { signal: lifetime.signal, isCurrent: async () => true } };
    },
  } : {}) };
  closes.push(async () => credentials.close());
  const register = vi.fn(async (_producer: import("../../../packages/gateway/src/bots/routine-action-source-registry.js").RoutineSourceProducer) => { void _producer; throw new Error("No synthetic positive source registration"); });
  const launchRuntime = unavailable === "native-tab-support"
    ? { listWorkspaces: runtime.listWorkspaces.bind(runtime), createTab: runtime.createTab.bind(runtime) }
    : runtime;
  const launchEnv = { MATRIX_USER_ID: principal.userId, MATRIX_RUNTIME_SLOT: "primary", MATRIX_MACHINE_ID: "computer-current" };
  const coordinator = createCanonicalTerminalLaunch({ runtime: launchRuntime, host, credentials,
    launchRepo: launchRepo ?? hostedLaunchRepoRecorder(home, "native", launchEnv), launcher: { build: vi.fn(async () => ({ command: "/fixed/claude", args: [], cwd: home, env: { HOME: home, PATH: "/bin" }, inheritEnv: false as const })) },
    generation, homePath: home, computerId: unavailable === "computer" ? "" : "computer-current", ownerIds: [principal.userId, "configured_platform_owner"],
    routines: { runtime: { register }, isShared, binPath: "/fixed/matrix.mjs", endpoint: "http://127.0.0.1:4000/api/routine-cli/execute" }, readProcess: async pid => [supervisor, hostIdentity, root].find(value => value.pid === pid)! }); closes.push(coordinator.close);
  const launch = () => coordinator.launch(principal, workspace.id, { name: "Claude", cwd: "", managedLaunch: { harness: "claude" } });
  return { coordinator, register, isShared, store, runtime, zellij, host, launch, workspace, channel, startup, home, path, credentials, token: () => token, port: () => port, beforeJoin: () => beforeJoin, loseProof: () => { boundCurrent = false; channel.abort(); },
    setNativeSessionPending(pending: boolean) { nativeSessionPending = pending; } };
}

it("snapshots the native worktree origin before it dispatches the prepared launch", async () => {
  const f = await fixture();
  const cwd = join(f.home, "prepared-worktree");
  await mkdir(cwd);
  const git = (...args: string[]) => promisify(execFile)("/usr/bin/git", args, { cwd, timeout: 5_000 });
  await git("init", "--quiet");
  await git("config", "--local", "remote.origin.url", "git@github.com:Owner/Project.git");
  f.host.start.mockImplementationOnce(async input => {
    await input.onPrepared?.({ path: f.path });
    await git("config", "--local", "remote.origin.url", "https://github.com/other/project.git");
    input.onDispatchSettled?.();
    return { reference: { path: f.path }, status: "running" };
  });
  const tab = await f.coordinator.launchPrepared({
    principal, workspaceId: f.workspace.id, name: "Claude", cwd: "prepared-worktree", harness: "claude",
    launch: { command: "/fixed/claude", args: [], cwd, env: { HOME: f.home, PATH: "/bin" }, inheritEnv: false },
    policy: { live: true, scope: "personal", interactionMode: "default", permissionMode: "full_access", originCeiling: "full", revision: "fixture" },
  });
  await expect.poll(async () => {
    const repos = await readHostedLaunchRepoFacts({ homePath: f.home, ownerId: principal.userId, runtimeSlot: "primary", machineId: "computer-current" });
    return repos.get(`${tab.workspaceId}:${tab.id}:${tab.incarnation}`);
  }).toBe("github.com/owner/project");
});

it("returns the exact native 201 while launch repository persistence is pending", async () => {
  const started = Promise.withResolvers<Parameters<HostedLaunchRepoRecorder["record"]>[0]>();
  const pending = Promise.withResolvers<void>();
  const f = await fixture({}, undefined, false, {
    capture: async () => "github.com/owner/project",
    async record(tab) { started.resolve(tab); await pending.promise; },
  });
  const app = createTerminalWorkspaceRoutes({
    runtime: f.runtime, managedLaunch: f.coordinator, terminalOwnerIds: [principal.userId],
    getPrincipal: () => principal,
  });
  const request = app.request(`/workspaces/${f.workspace.id}/tabs`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ name: "Claude", cwd: "", managedLaunch: { harness: "claude" } }),
  });
  try {
    const recording = await started.promise;
    const response = await Promise.race([request, sleep(750, null, { ref: false })]);
    expect(response?.status).toBe(201);
    await expect(response?.json()).resolves.toMatchObject({
      tab: { id: recording.id, incarnation: recording.incarnation, status: "running" },
    });
  } finally { pending.resolve(); await request; }
});

it("binds a privately delivered native credential to the final canonical tab and revokes it on exit", async () => {
  const f = await fixture({}, undefined, true);
  const tab = await f.launch();
  const token = f.token();
  expect(token).toMatch(/^mtt_[a-f0-9]{64}$/);
  await expect(f.credentials.verify(token)).resolves.toEqual({ workspaceId: f.workspace.id, tabId: tab.id });
  expect(f.host.start.mock.calls[0]?.[0]).not.toHaveProperty("launch.env.MATRIX_TERMINAL_TOKEN");
  expect(JSON.stringify(await f.store.listWorkspaces())).not.toContain(token);
  await f.store.markTabExited({ workspaceId: f.workspace.id, tabId: tab.id });
  await expect(f.credentials.verify(token)).resolves.toBeUndefined();
});

it("publishes the observed native conversation only once its exact terminal is current", async () => {
  const f = await fixture();
  const ref = { workspaceId: f.workspace.id, tabId: "tt_" + "f".repeat(32) };
  const nativeSessionId = "e167c027-eaeb-414c-ae73-e66e10625983";
  const secondSessionId = "fc85c590-a5ef-4e98-8c37-409f0b2a8bdf";
  const query = { ...ref, ownerId: principal.userId, computerId: "computer-current", incarnation: "" };
  const cwd = join(f.home, "project");
  let bound: TerminalSourcePort | undefined;
  await mkdir(cwd);
  f.host.start.mockImplementationOnce(async input => {
    await input.onPrepared?.({ path: f.path });
    bound = await input.onBound?.(f.startup);
    query.incarnation = (await f.store.getTab(ref))!.incarnation!;
    await bound?.nativeSessionStarted?.({ nativeSessionId, cwd }, AbortSignal.timeout(1000));
    expect(await f.coordinator.readNativeSession(query)).toBeNull();
    input.onDispatchSettled?.();
    return { reference: { path: f.path }, status: "running" };
  });
  const tab = await f.coordinator.launch(principal, ref.workspaceId, {
    tabId: ref.tabId, name: "Claude", cwd: "project", managedLaunch: { harness: "claude" },
  });
  expect(tab.incarnation).toBe(query.incarnation);
  expect(await f.coordinator.readNativeSession(query)).toEqual({ harness: "claude", nativeSessionId, cwd: "project" });
  const resumeFacts = createResumeFacts({ homePath: f.home, ownerIds: [principal.userId], chats: null, executionRoots: null,
    terminal: f.runtime, computerId: query.computerId, readTerminalNativeSession: f.coordinator.readNativeSession });
  const resumeInput = { sessionRef: `terminal:${ref.workspaceId}:${ref.tabId}`, incarnation: query.incarnation };
  const ownerOperation = { caller: { kind: "owner" as const }, isEnabled: async () => true };
  expect(await resumeFacts(principal, resumeInput, ownerOperation)).toEqual({ ok: true, result: {
    available: true, harness: "claude", sessionId: nativeSessionId, command: `claude --resume ${nativeSessionId}`, cwd: "project",
  } });
  expect(await f.coordinator.readNativeSession({ ...query, computerId: "computer-other" })).toBeNull();
  expect(await f.coordinator.readNativeSession({ ...query, ownerId: "configured_platform_owner" })).toBeNull();
  const sibling = await f.runtime.createTab(ref.workspaceId, { name: "Sibling", cwd: "project" });
  expect(await f.coordinator.readNativeSession({ ...query, tabId: sibling.id, incarnation: sibling.incarnation! })).toBeNull();
  f.setNativeSessionPending(true);
  expect(await f.coordinator.readNativeSession(query)).toBeNull();
  await bound?.nativeSessionStarted?.({ nativeSessionId: secondSessionId, cwd }, AbortSignal.timeout(1000));
  f.setNativeSessionPending(false);
  expect(await f.coordinator.readNativeSession(query)).toEqual({ harness: "claude", nativeSessionId, cwd: "project" });
  await bound?.nativeSessionStarted?.(null, AbortSignal.timeout(1000));
  expect(await f.coordinator.readNativeSession(query)).toBeNull();
  await f.store.removeTab(ref);
  const replacement = await f.runtime.createTab(ref.workspaceId, { tabId: ref.tabId, name: "Replacement", cwd: "project" });
  await bound?.nativeSessionStarted?.({ nativeSessionId, cwd }, AbortSignal.timeout(1000));
  expect(await f.coordinator.readNativeSession(query)).toBeNull();
  expect(await resumeFacts(principal, resumeInput, ownerOperation)).toEqual({ ok: true, result: {
    available: false, reason: "incarnation_mismatch",
  } });
  expect(await f.coordinator.readNativeSession({ ...query, incarnation: replacement.incarnation! })).toBeNull();
});

it("keeps a live admission when an advisory topic proof read temporarily fails", async () => {
  const f = await fixture();
  const tab = await f.launch();
  const nativeSessionId = "e167c027-eaeb-414c-ae73-e66e10625983";
  const transcriptPath = join(f.home, ".claude", "projects", "fixture", nativeSessionId + ".jsonl");
  await f.port()?.nativeSessionStarted?.({ nativeSessionId, cwd: f.home, transcriptPath }, AbortSignal.timeout(1000));
  const query = { workspaceId: f.workspace.id, tabId: tab.id, incarnation: tab.incarnation!, ownerId: principal.userId, computerId: "computer-current" };
  const advisoryRead = f.coordinator.readNativeSessionForSidebar ?? f.coordinator.readNativeSession;
  expect(await advisoryRead(query)).toEqual({ harness: "claude", nativeSessionId, cwd: "", transcriptPath });
  f.isShared.mockRejectedValueOnce(new Error("fixture temporary lookup failure"));
  expect(await advisoryRead(query)).toBeNull();
  expect(f.startup.retire).not.toHaveBeenCalled();
  expect(await advisoryRead(query)).toMatchObject({ nativeSessionId });
  expect(await f.coordinator.available(query)).toBe(true);
  const { ownerId, computerId, ...target } = query;
  expect(f.coordinator.nativeSidebarTopicCandidates(ownerId, computerId)).toEqual([target]);
  expect(f.coordinator.nativeSidebarTopicCandidates(ownerId, "another-computer")).toEqual([]);
  expect(f.coordinator.nativeSidebarTopicCandidates("another-owner", computerId)).toEqual([]);
  f.setNativeSessionPending(true);
  expect(f.coordinator.nativeSidebarTopicCandidates(ownerId, computerId)).toEqual([]);
});

it("withholds a native session when its verified working directory disappeared", async () => {
  const f = await fixture();
  const cwd = join(f.home, "removed");
  await mkdir(cwd);
  await rm(cwd, { recursive: true });
  await expect(claudeNativeSessionFacts({
    nativeSessionId: "e167c027-eaeb-414c-ae73-e66e10625983", cwd,
  }, f.home)).resolves.toBeNull();
});
it("call-before-join is denied without registration; source identity comes only from the actual canonical record", async () => {
  const f = await fixture(), tab = await f.launch();
  expect(f.beforeJoin()).toMatchObject({ error: { code: "unavailable" } }); expect(f.register).not.toHaveBeenCalled();
  await f.port()!.invoke({ operation: "list" }, root, new AbortController().signal);
  expect(f.register).toHaveBeenCalledOnce();
  const producer = f.register.mock.calls[0]![0] as import("../../../packages/gateway/src/bots/routine-action-source-registry.js").RoutineSourceProducer;
  expect(producer.source).toMatchObject({ ownerId: principal.userId, computerId: "computer-current", harness: "claude", identity: { kind: "terminal_launch", sessionId: `${f.workspace.id}:${tab.id}`, incarnationId: tab.incarnation } });
  expect(producer.readPolicy()).toMatchObject({
    live: true, scope: "personal", interactionMode: "default", permissionMode: "full_access", originCeiling: "full",
  });
  expect(producer.publish).toBeUndefined();
});
it("failed canonical creation closes proof but retains native I/O recovery and does not invent source", async () => {
  const f = await fixture(); f.zellij.createTab.mockRejectedValue(new Error("Named pane failure"));
  await expect(f.launch()).rejects.toThrow(); expect(f.register).not.toHaveBeenCalled();
  const tabs = (await f.store.listWorkspaces())[0]!.tabs;
  expect(tabs).toHaveLength(1); expect(tabs[0]).toMatchObject({ status: "unavailable", nativeHost: { generation } });
  expect(await f.port()!.invoke({ operation: "list" }, root, new AbortController().signal)).toMatchObject({ error: { code: "unavailable" } });
});
it.each(["removed", "stop fence", "incarnation", "public path", "proof loss"])("denies %s against the real record while preserving native I/O", async reason => {
  const f = await fixture(), tab = await f.launch(), ref = { workspaceId: f.workspace.id, tabId: tab.id };
  if (reason === "removed") await f.store.removeTab(ref);
  if (reason === "stop fence") await f.store.fenceNativeHost(ref);
  if (reason === "incarnation" || reason === "public path") {
    await f.store.removeTab(ref);
    await f.runtime.createTab(ref.workspaceId, { tabId: ref.tabId, name: "Replacement", cwd: "", ...(reason === "public path" ? { nativeHost: { ...tab.nativeHost!, path: tab.nativeHost!.path.replace("a".repeat(32), "d".repeat(32)) } } : {}) });
  }
  if (reason === "proof loss") f.loseProof();
  await f.port()!.invoke({ operation: "list" }, root, new AbortController().signal);
  expect(f.register).not.toHaveBeenCalled(); expect(await f.coordinator.available(ref)).toBe(false);
  expect(f.startup.retire).toHaveBeenCalledOnce();
});
it("a repeated tab ID or restored public reference never creates another native root or new source", async () => {
  const f = await fixture(), tab = await f.launch(); await f.coordinator.close();
  expect(f.host.start).toHaveBeenCalledOnce(); expect(f.register).not.toHaveBeenCalled();
  expect(await f.store.getTab({ workspaceId: f.workspace.id, tabId: tab.id })).toMatchObject({ nativeHost: { generation } });
});
it("configured owner metadata cannot create a human source or alias the Clerk namespace", async () => {
  const f = await fixture();
  await f.coordinator.launch({ userId: "configured_platform_owner", source: "configured-container" }, f.workspace.id, { name: "Claude", cwd: "", managedLaunch: { harness: "claude" } });
  expect(f.port()).toBeUndefined(); expect(f.register).not.toHaveBeenCalled();
  expect(f.host.start).not.toHaveBeenCalled();
  expect(f.zellij.createTab).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ command: ["sh", "-lc", "claude"] }));
});

it.each(["computer", "native-tab-support"] as const)("uses an ordinary launch when %s is unavailable", async prerequisite => {
  const f = await fixture({}, prerequisite);
  const tab = await f.launch();
  expect(tab).not.toHaveProperty("nativeHost");
  expect(f.host.start).not.toHaveBeenCalled();
  expect(f.register).not.toHaveBeenCalled();
  expect(f.zellij.createTab).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ command: ["sh", "-lc", "claude"] }));
});

it("canonical expiry retires held proof with the native workload still alive", async () => {
  const f = await fixture(); vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const tab = await f.launch(); await vi.advanceTimersByTimeAsync(30 * 60000 + 1);
    expect(f.startup.retire).toHaveBeenCalledOnce(); expect(f.channel.signal.aborted).toBe(true);
    expect(await f.store.getTab({ workspaceId: f.workspace.id, tabId: tab.id })).toMatchObject({ status: "running" });
  } finally { vi.useRealTimers(); }
});
it("failed pane join retires held private proof without stopping native I/O", async () => {
  const f = await fixture(); f.zellij.createTab.mockRejectedValue(new Error("Named pane failure"));
  await expect(f.launch()).rejects.toThrow(); expect(f.startup.retire).toHaveBeenCalledOnce();
  expect(f.channel.signal.aborted).toBe(true); expect((await f.store.listWorkspaces())[0]!.tabs).toHaveLength(1);
});
it.each(["capacity", "observer", "session"])("canonical %s rejection occurs before native dispatch", async reason => {
  const f = await fixture(reason === "capacity" ? { maxTabsPerWorkspace: 1, maxTabsTotal: 1 } : reason === "observer" ? { maxObservers: 1 } : {});
  if (reason === "capacity") await f.runtime.createTab(f.workspace.id, { name: "Existing", cwd: "" });
  if (reason === "observer") {
    await f.runtime.createTab(f.workspace.id, { name: "Existing", cwd: "" });
    const workspace = await f.runtime.ensureWorkspace({ projectId: "prj_" + "1".repeat(32) }); f.workspace.id = workspace.id;
  }
  if (reason === "session") f.zellij.ensureSession.mockRejectedValue(new Error("Named session failure"));
  let dispatched = false;
  f.host.start.mockImplementation(async input => { await input.onPrepared?.({ path: f.path }); dispatched = true; input.onDispatchSettled?.(); return { reference: { path: f.path }, status: "running" }; });
  await expect(f.launch()).rejects.toThrow(); expect(dispatched).toBe(false); expect(f.register).not.toHaveBeenCalled();
});
it("a concurrent requested ID cannot join a different actual host record", async () => {
  const f = await fixture(), tabId = "tt_" + "8".repeat(32), otherPath = f.path.replace("a".repeat(32), "d".repeat(32));
  f.host.start.mockImplementation(async input => {
    await f.runtime.createTab(f.workspace.id, { tabId, name: "Interleaved", cwd: "", nativeHost: { path: otherPath, generation } });
    await input.onPrepared?.({ path: f.path });
    await input.onBound?.(f.startup); input.onDispatchSettled?.();
    return { reference: { path: f.path }, status: "running" };
  });
  await expect(f.coordinator.launch(principal, f.workspace.id, { tabId, name: "Claude", cwd: "", managedLaunch: { harness: "claude" } }))
    .rejects.toMatchObject({ name: "TerminalRuntimeError", code: "conflict", message: "Terminal state changed" });
  expect(await f.coordinator.available({ workspaceId: f.workspace.id, tabId })).toBe(false);
  expect(await f.store.getTab({ workspaceId: f.workspace.id, tabId })).toMatchObject({ nativeHost: { path: otherPath } });
});

it("requires the actual host result to match its privately retained reservation", async () => {
  const f = await fixture();
  f.host.start.mockImplementation(async input => {
    await input.onPrepared?.({ path: f.path }); await input.onBound?.(f.startup); input.onDispatchSettled?.();
    return { reference: { path: f.path.replace("a".repeat(32), "d".repeat(32)) }, status: "running" };
  });
  await expect(f.launch()).rejects.toThrow(); expect(f.startup.retire).toHaveBeenCalledOnce();
  expect(f.register).not.toHaveBeenCalled();
  expect((await f.store.listWorkspaces())[0]!.tabs[0]).toMatchObject({ status: "unavailable", nativeHost: { path: f.path } });
});
it("pending dispatch has a real reserved incarnation and cannot be commandeered, restored as a workload, or deleted", async () => {
  const f = await fixture(), tabId = "tt_" + "9".repeat(32);
  let release!: () => void, prepared!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; }), ready = new Promise<void>(resolve => { prepared = resolve; });
  f.host.start.mockImplementation(async input => { await input.onPrepared?.({ path: f.path }); prepared(); await held;
    await input.onBound?.(f.startup); input.onDispatchSettled?.(); return { reference: { path: f.path }, status: "running" }; });
  const work = f.coordinator.launch(principal, f.workspace.id, { tabId, name: "Claude", cwd: "", managedLaunch: { harness: "claude" } });
  await ready;
  try {
    const ref = { workspaceId: f.workspace.id, tabId }, reserved = await f.store.getTab(ref);
    expect(reserved).toMatchObject({ status: "starting", nativeHost: { path: f.path, dispatchPending: true } }); expect(reserved!.incarnation).toMatch(/^ti_/);
    expect(await f.runtime.createTab(f.workspace.id, { tabId, name: "Hijack", cwd: "", command: ["false"] })).toEqual(reserved);
    expect(f.zellij.createTab).not.toHaveBeenCalled();
    await expect(f.runtime.deleteTab(ref)).rejects.toThrow();
    expect(await f.store.getTab(ref)).toMatchObject({ status: "unavailable", nativeHost: { dispatchPending: true, stopRequested: true } });
    await f.runtime.restoreAll(); expect(f.zellij.createTab).not.toHaveBeenCalled();
  } finally { release(); }
  const result = await work;
  expect(result.status).toBe("unavailable"); expect(result.nativeHost?.dispatchPending).toBeUndefined();
  expect(result.nativeHost?.stopRequested).toBe(true); expect(f.register).not.toHaveBeenCalled();
});


it.each(["before admission", "after admission", "lookup failure"])("denies personal routine authority when Terminal sharing changes %s", async phase => {
  const f = await fixture();
  if (phase === "before admission") f.isShared.mockResolvedValue(true);
  const tab = await f.launch(), ref = { workspaceId: f.workspace.id, tabId: tab.id };
  if (phase !== "before admission") expect(await f.coordinator.available(ref)).toBe(true);
  if (phase === "after admission") f.isShared.mockResolvedValue(true);
  if (phase === "lookup failure") f.isShared.mockRejectedValue(new Error("Binding lookup unavailable"));
  await expect(f.port()!.invoke({ operation: "list" }, root, new AbortController().signal)).resolves.toMatchObject({ error: { code: "unavailable" } });
  expect(f.register).not.toHaveBeenCalled();
  expect(f.isShared).toHaveBeenCalledWith(ref, tab.incarnation, undefined);
  expect(f.startup.retire).toHaveBeenCalledOnce();
  f.isShared.mockResolvedValue(false);
  expect(await f.coordinator.available(ref)).toBe(false);
  expect(await f.store.getTab(ref)).toMatchObject({ status: "running", accessScope: "owner" });
});


it("a sharing fence applies to the exact held tab incarnation", async () => {
  const f = await fixture(), tab = await f.launch(), ref = { workspaceId: f.workspace.id, tabId: tab.id };
  f.coordinator.fence(ref, `ti_${"e".repeat(32)}`);
  expect(await f.coordinator.available(ref)).toBe(true);
  f.coordinator.fence(ref, tab.incarnation!);
  expect(f.startup.signal.aborted).toBe(true);
  expect(await f.coordinator.available(ref)).toBe(false);
  expect(await f.store.getTab(ref)).toMatchObject({ status: "running" });
});
