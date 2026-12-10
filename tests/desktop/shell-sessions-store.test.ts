import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppError } from "@desktop/shared/app-error";
import { createApiClient, type ApiClient } from "@desktop/renderer/src/lib/api";
import { isExistingShellSessionName, isValidShellSessionName, useShellSessions } from "@desktop/renderer/src/stores/shell-sessions";
import { openSingleTerminalTab } from "@desktop/renderer/src/features/terminal/open-single-terminal-tab";
import { useConnection } from "@desktop/renderer/src/stores/connection";
import { useTabs } from "@desktop/renderer/src/stores/tabs";
import { advanceRuntimeGeneration } from "@desktop/renderer/src/stores/runtime-generation";

const WORKSPACE_ID = `tws_${"a".repeat(32)}`;
const TAB_ONE = `tt_${"1".repeat(32)}`;
const TAB_TWO = `tt_${"2".repeat(32)}`;
const REF_ONE = `${WORKSPACE_ID}:${TAB_ONE}`;
const REF_TWO = `${WORKSPACE_ID}:${TAB_TWO}`;

function tab(id: string, name: string, revision = 3) {
  return {
    id,
    name,
    cwd: "projects/matrix-os",
    incarnation: id === TAB_ONE ? `ti_${"c".repeat(32)}` : undefined,
    status: "running",
    revision,
    uiState: { placement: "active", lastSeenSeq: 2 },
    latestSeq: 5,
  };
}

function workspaces(tabs = [tab(TAB_ONE, "build")], revision = 7) {
  return { workspaces: [{ id: WORKSPACE_ID, projectId: "project_matrix", revision, tabs }] };
}

function makeApi(overrides: Partial<ApiClient> = {}): ApiClient {
  return {
    baseUrl: "https://x.test",
    get: vi.fn().mockResolvedValue(workspaces()),
    getText: vi.fn().mockResolvedValue(""),
    post: vi.fn().mockResolvedValue({}),
    patch: vi.fn().mockResolvedValue({}),
    put: vi.fn().mockResolvedValue({}),
    delete: vi.fn().mockResolvedValue({ ok: true }),
    putText: vi.fn().mockResolvedValue({}),
    ...overrides,
  } as ApiClient;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  useShellSessions.setState(useShellSessions.getInitialState(), true);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  useConnection.setState({ api: useConnection.getInitialState().api });
  useTabs.setState(useTabs.getInitialState(), true);
  vi.restoreAllMocks();
});

describe("useShellSessions workspace/tab contract", () => {
  it("accepts only stable terminal ref keys", () => {
    expect(isValidShellSessionName(REF_ONE)).toBe(true);
    expect(isValidShellSessionName("main")).toBe(false);
    expect(isValidShellSessionName(`${WORKSPACE_ID}:legacy`)).toBe(false);
  });

  it("exposes the stable-ref contract used by provider terminal handoff", () => {
    expect(isExistingShellSessionName(REF_ONE)).toBe(true);
    expect(isExistingShellSessionName("provider-login")).toBe(false);
  });

  it("loads tabs from project workspaces with stable refs and unread state", async () => {
    const get = vi.fn().mockResolvedValue(workspaces([
      tab(TAB_ONE, "build"),
      { id: "legacy", name: "ignored" },
    ]));
    await useShellSessions.getState().load(makeApi({ get }));

    expect(get).toHaveBeenCalledWith("/api/terminal/workspaces?cwd=live");
    expect(useShellSessions.getState().sessions).toEqual([
      expect.objectContaining({
        name: REF_ONE,
        workspaceId: WORKSPACE_ID,
        tabId: TAB_ONE,
        subtitle: "build",
        incarnation: `ti_${"c".repeat(32)}`,
        projectId: "project_matrix",
        revision: 3,
        workspaceRevision: 7,
        unread: true,
        attachCommand: `matrix shell connect --project project_matrix --tab ${TAB_ONE}`,
      }),
    ]);
  });

  it("ignores a stale load that resolves after a newer workspace list", async () => {
    const slow = deferred<ReturnType<typeof workspaces>>();
    const get = vi.fn()
      .mockImplementationOnce(() => slow.promise)
      .mockResolvedValueOnce(workspaces([tab(TAB_TWO, "fresh")]));
    const api = makeApi({ get });
    const first = useShellSessions.getState().load(api);
    await useShellSessions.getState().load(api);
    slow.resolve(workspaces([tab(TAB_ONE, "stale")]));
    await first;
    expect(useShellSessions.getState().sessions.map((entry) => entry.name)).toEqual([REF_TWO]);
  });

  it("creates one tab in the ensured workspace and refreshes it", async () => {
    const post = vi.fn(async (path: string) => path.endsWith("/ensure")
      ? { workspace: { id: WORKSPACE_ID, revision: 7 } }
      : { tab: tab(TAB_TWO, "swift-falcon") });
    const get = vi.fn().mockResolvedValue(workspaces([tab(TAB_TWO, "swift-falcon")]));

    const created = await useShellSessions.getState().create(makeApi({ post, get }), {
      cmd: "codex --no-alt-screen",
      agent: "codex",
    });

    expect(post).toHaveBeenNthCalledWith(1, "/api/terminal/workspaces/ensure", {});
    expect(post).toHaveBeenNthCalledWith(2, `/api/terminal/workspaces/${WORKSPACE_ID}/tabs`, expect.objectContaining({
      name: "projects",
      cwd: "projects",
      command: ["sh", "-lc", "codex --no-alt-screen"],
      agent: { providerId: "codex" },
    }));
    expect(created).toMatchObject({ name: REF_TWO, tabId: TAB_TWO, workspaceId: WORKSPACE_ID });
  });

  it("numbers the new terminal's folder name past the terminals it already lists", async () => {
    useShellSessions.setState({ sessions: [{ name: `${WORKSPACE_ID}:${TAB_ONE}`, workspaceId: WORKSPACE_ID, tabId: TAB_ONE, revision: 1, workspaceRevision: 7, cwd: "projects", subtitle: "Projects" }] as never });
    const post = vi.fn(async (path: string) => path.endsWith("/ensure")
      ? { workspace: { id: WORKSPACE_ID, revision: 7 } }
      : { tab: tab(TAB_TWO, "projects-2") });
    const get = vi.fn().mockResolvedValue(workspaces([tab(TAB_TWO, "projects-2")]));
    await useShellSessions.getState().create(makeApi({ post, get }));
    expect(post).toHaveBeenNthCalledWith(2, `/api/terminal/workspaces/${WORKSPACE_ID}/tabs`, expect.objectContaining({ name: "projects-2" }));
  });

  it("opens the acknowledged Studio terminal before inventory and keeps a later close authoritative", async () => {
    const inventory = deferred<ReturnType<typeof workspaces>>();
    const started = deferred<void>();
    const post = vi.fn(async (path: string) => path.endsWith("/ensure")
      ? { workspace: { id: WORKSPACE_ID, revision: 7 } } : { tab: tab(TAB_TWO, "swift-falcon") });
    const api = makeApi({ post, get: vi.fn(() => { started.resolve(); return inventory.promise; }) as ApiClient["get"] });
    useConnection.setState({ api });
    useTabs.setState({ tabs: [], activeTabId: null });
    const opening = openSingleTerminalTab();
    try {
      await started.promise;
      await vi.waitFor(() => {
        expect(useTabs.getState().tabs).toMatchObject([{ kind: "terminal", title: "swift-falcon", sessionName: REF_TWO }]);
      });
      expect(useShellSessions.getState().sessions.map((s) => s.name)).toEqual([REF_TWO]);
      await expect(useShellSessions.getState().deleteSession(api, REF_TWO)).resolves.toBe(true);
    } finally {
      inventory.resolve(workspaces([tab(TAB_TWO, "swift-falcon")]));
      await opening;
      await inventory.promise;
    }
    expect(useShellSessions.getState().sessions).toEqual([]);
  });

  it("hydrates the confirmed Studio session from the later inventory", async () => {
    const inventory = deferred<ReturnType<typeof workspaces>>();
    const post = vi.fn().mockResolvedValueOnce({ workspace: { id: WORKSPACE_ID, revision: 6 } })
      .mockResolvedValueOnce({ tab: tab(TAB_TWO, "swift-falcon") });
    useConnection.setState({ api: makeApi({ post, get: vi.fn().mockReturnValue(inventory.promise) }) });
    await openSingleTerminalTab();
    expect(useShellSessions.getState().sessions[0]?.workspaceRevision).toBe(6);
    inventory.resolve(workspaces([tab(TAB_ONE, "build"), tab(TAB_TWO, "swift-falcon")], 8));
    await vi.waitFor(() => {
      expect(useShellSessions.getState().sessions.map(({ name, workspaceRevision }) => [name, workspaceRevision]))
        .toEqual([[REF_ONE, 8], [REF_TWO, 8]]);
    });
  });

  it("drops a Studio create if the owner switches computers during workspace ensure", async () => {
    const ensured = deferred<unknown>();
    const post = vi.fn().mockReturnValueOnce(ensured.promise).mockResolvedValue({ tab: tab(TAB_TWO, "wrong computer") });
    useConnection.setState({ api: makeApi({ post }) });
    useTabs.setState({ tabs: [], activeTabId: null });
    const opening = openSingleTerminalTab();
    advanceRuntimeGeneration();
    ensured.resolve({ workspace: { id: WORKSPACE_ID } });
    await opening;
    expect(post).toHaveBeenCalledTimes(1);
    expect(useTabs.getState().tabs).toEqual([]);
  });

  it.each([
    ["starting", "active"],
    ["running", "active"],
    ["idle", "active"],
    ["exited", "exited"],
    ["failed", "degraded"],
    ["unavailable", "degraded"],
  ] as const)("maps runtime status %s to desktop status %s", async (runtimeStatus, desktopStatus) => {
    const get = vi.fn().mockResolvedValue(workspaces([{ ...tab(TAB_ONE, "build"), status: runtimeStatus }]));

    await useShellSessions.getState().load(makeApi({ get }));

    expect(useShellSessions.getState().sessions[0]?.status).toBe(desktopStatus);
  });

  it("carries each tab's exit code (WS-1), an integer or null; a malformed one is dropped", async () => {
    const get = vi.fn().mockResolvedValue(workspaces([
      { ...tab(TAB_ONE, "build"), status: "exited", exitCode: 2 },
      { ...tab(TAB_TWO, "lint"), status: "failed", exitCode: null },
      { ...tab(`tt_${"3".repeat(32)}`, "odd"), status: "exited", exitCode: "1" },
    ]));
    await useShellSessions.getState().load(makeApi({ get }));
    expect(useShellSessions.getState().sessions.map((session) => session.exitCode)).toEqual([2, null, undefined]);
  });

  it("terminates only the selected tab and restores it on failure", async () => {
    useShellSessions.setState({ sessions: [{
      name: REF_ONE, workspaceId: WORKSPACE_ID, tabId: TAB_ONE, revision: 3, workspaceRevision: 7, cwd: "projects", subtitle: "build",
    }] });
    const del = vi.fn().mockRejectedValue(new AppError("offline"));

    await expect(useShellSessions.getState().deleteSession(makeApi({ delete: del }), REF_ONE)).resolves.toBe(false);
    expect(del).toHaveBeenCalledWith(`/api/terminal/workspaces/${WORKSPACE_ID}/tabs/${TAB_ONE}`);
    expect(useShellSessions.getState().sessions.map((entry) => entry.name)).toEqual([REF_ONE]);
    expect(useShellSessions.getState().error).toBe("offline");
  });

  it("accepts the real DELETE 204 response and removes the row before the next poll", async () => {
    await useShellSessions.getState().load(makeApi());
    const response = deferred<Response>();
    const fetchFn = vi.fn(() => response.promise);
    const api = createApiClient({ baseUrl: "https://x.test", getRuntimeSlot: () => "primary", fetchFn });
    const pending = useShellSessions.getState().deleteSession(api, REF_ONE);
    expect(useShellSessions.getState().sessions.map((entry) => entry.name)).toEqual([REF_ONE]);
    response.resolve(new Response(null, { status: 204 }));
    await expect(pending).resolves.toBe(true);
    expect(useShellSessions.getState().error).toBeNull();
    expect(useShellSessions.getState().sessions).toEqual([]);
    expect(fetchFn).toHaveBeenCalledOnce();
  });

  it("keeps a deleting tab visible until acknowledgement and rejects stale list resurrection", async () => {
    await useShellSessions.getState().load(makeApi());
    const deletion = deferred<unknown>();
    const pending = useShellSessions.getState().deleteSession(makeApi({ delete: vi.fn().mockReturnValue(deletion.promise) }), REF_ONE);
    expect(useShellSessions.getState().sessions.map((entry) => entry.name)).toEqual([REF_ONE]);
    const stale = deferred<unknown>();
    const load = useShellSessions.getState().load(makeApi({ get: vi.fn().mockReturnValue(stale.promise) }));
    deletion.resolve({ ok: true });
    await expect(pending).resolves.toBe(true);
    expect(useShellSessions.getState().sessions).toEqual([]);
    stale.resolve(workspaces()); await load;
    expect(useShellSessions.getState().sessions).toEqual([]);
    expect(useShellSessions.getState().loading).toBe(false);
  });

  it("does not apply a successful old-computer deletion after a runtime switch", async () => {
    await useShellSessions.getState().load(makeApi());
    const deletion = deferred<unknown>();
    const pending = useShellSessions.getState().deleteSession(makeApi({ delete: vi.fn().mockReturnValue(deletion.promise) }), REF_ONE);
    advanceRuntimeGeneration();
    useShellSessions.setState({ sessions: [], authoritativeRevision: 0 });
    deletion.resolve({ ok: true });
    await expect(pending).resolves.toBe(false);
    expect(useShellSessions.getState().authoritativeRevision).toBe(0);
  });

  it("renames by stable IDs with optimistic-concurrency revision and rolls back", async () => {
    useShellSessions.setState({ sessions: [{
      name: REF_ONE, workspaceId: WORKSPACE_ID, tabId: TAB_ONE, revision: 3, workspaceRevision: 7, cwd: "projects", subtitle: "build",
    }] });
    const patch = vi.fn().mockRejectedValue(new AppError("timeout"));

    await expect(useShellSessions.getState().rename(makeApi({ patch }), REF_ONE, "compile")).resolves.toBe(false);
    expect(patch).toHaveBeenCalledWith(`/api/terminal/workspaces/${WORKSPACE_ID}/tabs/${TAB_ONE}`, {
      name: "compile",
      baseRevision: 3,
    });
    expect(useShellSessions.getState().sessions[0]?.subtitle).toBe("build");
  });

  it("reorders tabs within one workspace using tab IDs and workspace revision", async () => {
    useShellSessions.setState({ sessions: [
      { name: REF_ONE, workspaceId: WORKSPACE_ID, tabId: TAB_ONE, revision: 3, workspaceRevision: 7, cwd: "projects" },
      { name: REF_TWO, workspaceId: WORKSPACE_ID, tabId: TAB_TWO, revision: 4, workspaceRevision: 7, cwd: "projects" },
    ] });
    const put = vi.fn().mockResolvedValue({ workspace: {} });

    await expect(useShellSessions.getState().reorder(makeApi({ put }), REF_ONE, REF_TWO)).resolves.toBe(true);
    expect(put).toHaveBeenCalledWith(`/api/terminal/workspaces/${WORKSPACE_ID}/tabs/order`, {
      tabIds: [TAB_TWO, TAB_ONE],
      baseRevision: 7,
    });
    expect(useShellSessions.getState().sessions.map((entry) => entry.name)).toEqual([REF_TWO, REF_ONE]);
  });

  it("drops a reorder response that settles after a runtime switch", async () => {
    useShellSessions.setState({ sessions: [
      { name: REF_ONE, workspaceId: WORKSPACE_ID, tabId: TAB_ONE, revision: 3, workspaceRevision: 7, cwd: "projects" },
      { name: REF_TWO, workspaceId: WORKSPACE_ID, tabId: TAB_TWO, revision: 4, workspaceRevision: 7, cwd: "projects" },
    ] });
    const pending = deferred<{ workspace: unknown }>();
    const reorder = useShellSessions.getState().reorder(makeApi({
      put: vi.fn(() => pending.promise),
    }), REF_ONE, REF_TWO);

    advanceRuntimeGeneration();
    useShellSessions.setState(useShellSessions.getInitialState(), true);
    pending.reject(new AppError("offline"));

    await expect(reorder).resolves.toBe(false);
    expect(useShellSessions.getState().sessions).toEqual([]);
    expect(useShellSessions.getState().error).toBeNull();
  });

  it("patches tab UI state by stable IDs and rolls back an optimistic failure", async () => {
    useShellSessions.setState({ sessions: [{
      name: REF_ONE, workspaceId: WORKSPACE_ID, tabId: TAB_ONE, revision: 3, workspaceRevision: 7, cwd: "projects", placement: "active",
    }] });
    const patch = vi.fn().mockRejectedValue(new AppError("timeout"));

    await expect(useShellSessions.getState().patchUiState(makeApi({ patch }), REF_ONE, { placement: "background" })).resolves.toBe(false);
    expect(patch).toHaveBeenCalledWith(`/api/terminal/workspaces/${WORKSPACE_ID}/tabs/${TAB_ONE}/ui-state`, {
      placement: "background",
      baseRevision: 3,
    });
    expect(useShellSessions.getState().sessions[0]?.placement).toBe("active");
  });

  it("loads an override on one pane and clears it optimistically with the pane revision", async () => {
    const right = { ...tab(TAB_ONE, "docs"), uiState: { ...tab(TAB_ONE, "docs").uiState, themeOverrideId: "paper" } };
    const left = tab(TAB_TWO, "build");
    const pending = deferred<{ tab: unknown }>();
    const patch = vi.fn().mockReturnValue(pending.promise);
    const api = makeApi({ get: vi.fn().mockResolvedValue(workspaces([left, right])), patch });
    await useShellSessions.getState().load(api);
    expect(useShellSessions.getState().sessions.map(session => session.themeOverrideId)).toEqual([undefined, "paper"]);
    const reset = useShellSessions.getState().patchUiState(api, REF_ONE, { themeOverrideId: null });
    expect(useShellSessions.getState().sessions.map(session => session.themeOverrideId ?? null)).toEqual([null, null]);
    expect(patch).toHaveBeenCalledWith(`/api/terminal/workspaces/${WORKSPACE_ID}/tabs/${TAB_ONE}/ui-state`, {
      baseRevision: 3, themeOverrideId: null,
    });
    pending.resolve({ tab: tab(TAB_ONE, "docs", 4) });
    expect(await reset).toBe(true);
    expect(useShellSessions.getState().sessions.map(session => session.themeOverrideId)).toEqual([undefined, undefined]);
  });

  it("keeps a replacement pane's current look when an earlier write finishes", async () => {
    const pending = deferred<{ tab: unknown }>();
    const get = vi.fn().mockResolvedValue(workspaces());
    const api = makeApi({ get, patch: vi.fn().mockReturnValue(pending.promise) });
    await useShellSessions.getState().load(api);
    const update = useShellSessions.getState().patchUiState(api, REF_ONE, { themeOverrideId: "paper" });
    get.mockResolvedValue(workspaces([{ ...tab(TAB_ONE, "replacement"), incarnation: `ti_${"d".repeat(32)}` }], 8));
    await useShellSessions.getState().load(api);
    pending.resolve({ tab: { ...tab(TAB_ONE, "build", 4), uiState: { ...tab(TAB_ONE, "build").uiState, themeOverrideId: "paper" } } });
    expect(await update).toBe(true);
    expect(useShellSessions.getState().sessions[0]).toMatchObject({ subtitle: "replacement", incarnation: `ti_${"d".repeat(32)}` });
    expect(useShellSessions.getState().sessions[0]?.themeOverrideId).toBeUndefined();
  });
});

it.each(["claude", "codex", "hermes", "opencode", "pi"] as const)("Electron explicit %s selection sends only the shared managed selector", async agent => {
  const nativeTab = { ...tab(TAB_TWO, agent), agent: { providerId: agent } };
  const post = vi.fn(async (path: string) => path.endsWith("/ensure") ? { workspace: { id: WORKSPACE_ID, revision: 7 } } : { tab: nativeTab });
  const get = vi.fn().mockResolvedValue(workspaces([nativeTab]));
  const created = await useShellSessions.getState().create(makeApi({ post, get }), { agent, managedAgent: agent });
  expect(post).toHaveBeenNthCalledWith(2, `/api/terminal/workspaces/${WORKSPACE_ID}/tabs`, expect.objectContaining({ managedLaunch: { harness: agent } }));
  const payload = (post.mock.calls[1] as unknown as [string, object])[1];
  expect(payload).not.toHaveProperty("command"); expect(payload).not.toHaveProperty("agent");
  expect(created).toMatchObject({ agent, tabId: TAB_TWO });
});
