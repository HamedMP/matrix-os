import { mkdir, mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  ZellijCliRuntimeAdapter,
  type RuntimePty,
  type RuntimeSubscriptionProcess,
} from "../../packages/terminal-runtime/src/zellij-adapter.js";

const lexicalRealpath = async (path: string): Promise<string> => path;

function attachmentRouteHarness(paneId: string) {
  let routed = false;
  let emitData = (_data: string) => undefined;
  const write = vi.fn((data: string | Buffer) => {
    if (Buffer.from(data).equals(Buffer.from("\x1b[24;8~", "latin1"))) {
      routed = true;
      queueMicrotask(() => emitData("\x1b[2Jtarget-ready"));
    }
  });
  const pty: RuntimePty = {
    write,
    resize: vi.fn(),
    kill: vi.fn(),
    onData: vi.fn((listener) => {
      emitData = listener;
      queueMicrotask(() => listener("bootstrap-ready"));
      return { dispose: vi.fn() };
    }),
    onExit: vi.fn(() => ({ dispose: vi.fn() })),
  };
  return {
    pty,
    write,
    clientsFor(args: string[]): string | undefined {
      if (!args.includes("list-clients")) return undefined;
      const sessionName = args[args.indexOf("--session") + 1] ?? "";
      if (sessionName.startsWith("matrix-attach-")) {
        return "CLIENT_ID ZELLIJ_PANE_ID RUNNING_COMMAND\n1 plugin_3 zellij:about\n";
      }
      return routed
        ? `CLIENT_ID ZELLIJ_PANE_ID RUNNING_COMMAND\n1 ${paneId} sh\n`
        : "CLIENT_ID ZELLIJ_PANE_ID RUNNING_COMMAND\n";
    },
  };
}

describe("Zellij 0.44.3 structured runtime adapter", () => {
  it("propagates one explicit owner runtime environment to attachments", async () => {
    const runtimeEnvironment = {
      HOME: "/home/matrix/home",
      MATRIX_HOME: "/home/matrix/home",
      ZELLIJ_CONFIG_DIR: "/home/matrix/home/system/zellij",
      XDG_RUNTIME_DIR: "/run/user/999",
      DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/999/bus",
    };
    const route = attachmentRouteHarness("terminal_12");
    const spawnPty = vi.fn(() => route.pty);
    const run = vi.fn(async (args: string[]) => route.clientsFor(args) ?? "");
    const adapter = new ZellijCliRuntimeAdapter({
      homePath: "/home/matrix/home",
      env: runtimeEnvironment,
      run,
      spawnPty,
    });

    await adapter.openAttachment("matrix-w-0123456789abcdef0123456789abcdef", {
      paneId: "terminal_12",
      size: { cols: 120, rows: 36 },
      onData: () => undefined,
      onExit: () => undefined,
    });

    expect(spawnPty).toHaveBeenCalledWith(expect.arrayContaining([
      "--config", "attach", "--create",
    ]), expect.objectContaining({ env: runtimeEnvironment }));
    expect(route.write).toHaveBeenCalledWith(Buffer.from("\x1b[24;8~", "latin1"));
  });

  it("ties pane-route readiness to the exact PTY reconnect output", async () => {
    const route = attachmentRouteHarness("terminal_12");
    const run = vi.fn(async (args: string[]) => route.clientsFor(args) ?? "");
    const adapter = new ZellijCliRuntimeAdapter({
      homePath: "/home/matrix/home",
      run,
      spawnPty: vi.fn(() => route.pty),
    });

    await adapter.openAttachment("matrix-w-0123456789abcdef0123456789abcdef", {
      paneId: "terminal_12",
      size: { cols: 120, rows: 36 },
      onData: () => undefined,
      onExit: () => undefined,
    });

    const targetClientQueries = run.mock.calls.filter(([args]) =>
      args.includes("list-clients")
      && args[args.indexOf("--session") + 1] === "matrix-w-0123456789abcdef0123456789abcdef");
    expect(targetClientQueries).toHaveLength(0);
  });

  it("propagates non-missing legacy session deletion failures", async () => {
    const failure = Object.assign(new Error("denied"), { stderr: "permission denied" });
    const adapter = new ZellijCliRuntimeAdapter({
      homePath: "/home/matrix/home",
      run: vi.fn(async () => { throw failure; }),
    });

    await expect(adapter.stopLegacySessions(["legacy-session"]))
      .rejects.toBe(failure);
  });

  it("tolerates only confirmed missing legacy sessions", async () => {
    const failure = Object.assign(new Error("missing"), { stderr: "session does not exist" });
    const adapter = new ZellijCliRuntimeAdapter({
      homePath: "/home/matrix/home",
      run: vi.fn(async () => { throw failure; }),
    });

    await expect(adapter.stopLegacySessions(["legacy-session"]))
      .resolves.toBeUndefined();
  });

  it.each([
    [{ type: "resize", direction: "up" }, ["resize", "increase", "up", "--pane-id", "terminal_12"]],
    [{ type: "fullscreen" }, ["toggle-fullscreen", "--pane-id", "terminal_12"]],
    [{ type: "scroll", edge: "top" }, ["scroll-to-top", "--pane-id", "terminal_12"]],
    [{ type: "close" }, ["close-pane", "--pane-id", "terminal_12"]],
  ] as const)("targets workspace pane action %j", async (action, args) => {
    const run = vi.fn(async () => "");
    const adapter = new ZellijCliRuntimeAdapter({ homePath: "/home/matrix", run });

    await adapter.paneAction(
      "matrix-w-0123456789abcdef0123456789abcdef",
      7,
      "terminal_12",
      action,
    );

    expect(run).toHaveBeenCalledOnce();
    expect(run).toHaveBeenCalledWith([
      "--session", "matrix-w-0123456789abcdef0123456789abcdef",
      "action", ...args,
    ]);
  });

  it("creates a split in the stable tab without a focus-switch precommand", async () => {
    const run = vi.fn(async () => "terminal_13\n");
    const adapter = new ZellijCliRuntimeAdapter({ homePath: "/home/matrix", run });

    await adapter.paneAction(
      "matrix-w-0123456789abcdef0123456789abcdef",
      7,
      "terminal_12",
      { type: "split", direction: "right" },
    );

    expect(run).toHaveBeenCalledOnce();
    expect(run).toHaveBeenCalledWith([
      "--session", "matrix-w-0123456789abcdef0123456789abcdef",
      "action", "new-pane", "--direction", "right", "--tab-id", "7",
    ]);
  });

  it("resolves focus movement from the stable pane geometry and focuses the resulting pane by ID", async () => {
    const run = vi.fn(async (args: string[]) => args.includes("list-panes")
      ? JSON.stringify([
          { id: 12, is_plugin: false, tab_id: 7, pane_x: 0, pane_y: 0, pane_rows: 40, pane_columns: 60 },
          { id: 13, is_plugin: false, tab_id: 7, pane_x: 60, pane_y: 0, pane_rows: 20, pane_columns: 60 },
          { id: 14, is_plugin: false, tab_id: 7, pane_x: 60, pane_y: 20, pane_rows: 20, pane_columns: 60 },
          { id: 15, is_plugin: false, tab_id: 8, pane_x: 120, pane_y: 0, pane_rows: 40, pane_columns: 60 },
        ])
      : "");
    const adapter = new ZellijCliRuntimeAdapter({ homePath: "/home/matrix", run });

    await adapter.paneAction(
      "matrix-w-0123456789abcdef0123456789abcdef",
      7,
      "terminal_12",
      { type: "focus", direction: "right" },
    );

    expect(run).toHaveBeenNthCalledWith(1, [
      "--session", "matrix-w-0123456789abcdef0123456789abcdef",
      "action", "list-panes", "--all", "--json",
    ]);
    expect(run).toHaveBeenNthCalledWith(2, [
      "--session", "matrix-w-0123456789abcdef0123456789abcdef",
      "action", "focus-pane-id", "terminal_13",
    ]);
  });

  it("recovers the named primary pane after a managed tab is split", async () => {
    const internalName = "matrix-tab-0123456789abcdef0123456789abcdef";
    const run = vi.fn(async (args: string[]) => {
      if (args.includes("list-tabs")) {
        return JSON.stringify([{ tab_id: 7, name: internalName }]);
      }
      if (args.includes("list-panes")) {
        return JSON.stringify([
          { id: 12, is_plugin: false, tab_id: 7, pane_title: internalName },
          { id: 13, is_plugin: false, tab_id: 7, pane_title: "shell" },
        ]);
      }
      return "";
    });
    const adapter = new ZellijCliRuntimeAdapter({ homePath: "/home/matrix", run });

    await expect(adapter.findTabByInternalName(
      "matrix-w-0123456789abcdef0123456789abcdef",
      internalName,
    )).resolves.toEqual({ tabId: 7, paneId: "terminal_12" });
  });

  it("finds a dense set of tabs with one tab inventory and one pane inventory", async () => {
    const first = "matrix-tab-0123456789abcdef0123456789abcdef";
    const second = "matrix-tab-fedcba9876543210fedcba9876543210";
    const run = vi.fn(async (args: string[]) => {
      if (args.includes("list-tabs")) {
        return JSON.stringify([
          { tab_id: 7, name: first },
          { tab_id: 8, name: second },
        ]);
      }
      if (args.includes("list-panes")) {
        return JSON.stringify([
          { id: 12, is_plugin: false, tab_id: 7, pane_title: first },
          { id: 13, is_plugin: false, tab_id: 8, pane_title: second },
        ]);
      }
      return "";
    });
    const adapter = new ZellijCliRuntimeAdapter({ homePath: "/home/matrix", run });

    await expect(adapter.findTabsByInternalName(
      "matrix-w-0123456789abcdef0123456789abcdef",
      [first, second],
    )).resolves.toEqual({
      [first]: { tabId: 7, paneId: "terminal_12" },
      [second]: { tabId: 8, paneId: "terminal_13" },
    });
    expect(run.mock.calls.filter(([args]) => args.includes("list-tabs"))).toHaveLength(1);
    expect(run.mock.calls.filter(([args]) => args.includes("list-panes"))).toHaveLength(1);
  });

  it("restores the internal name of a renamed tab only on its stored tab ID with the display name", async () => {
    const live = "matrix-tab-0123456789abcdef0123456789abcdef";
    const exited = "matrix-tab-fedcba9876543210fedcba9876543210";
    const held = "matrix-tab-00000000000000000000000000000001";
    const stranger = "matrix-tab-00000000000000000000000000000002";
    const run = vi.fn(async (args: string[]) => {
      if (args.includes("list-tabs")) {
        return JSON.stringify([
          { tab_id: 7, name: "agent-a" },
          { tab_id: 8, name: "agent-b" },
          { tab_id: 9, name: "agent-c" },
          { tab_id: 10, name: "other" },
        ]);
      }
      if (args.includes("list-panes")) {
        return JSON.stringify([
          { id: 12, is_plugin: false, tab_id: 7, pane_title: live },
          { id: 13, is_plugin: false, tab_id: 8, pane_title: exited, is_held: false, exit_status: null },
          { id: 14, is_plugin: false, tab_id: 9, pane_title: held, is_held: true, exit_status: 0 },
          { id: 15, is_plugin: false, tab_id: 10, pane_title: stranger },
        ]);
      }
      return "";
    });
    const adapter = new ZellijCliRuntimeAdapter({ homePath: "/home/matrix", run });
    const sessionName = "matrix-w-0123456789abcdef0123456789abcdef";

    await expect(adapter.recoverRenamedTabs(sessionName, [
      { internalName: live, displayName: "agent-a", tabId: 7, paneId: "terminal_1", requireLivePane: false },
      { internalName: exited, displayName: "agent-b", tabId: 8, paneId: "terminal_13", requireLivePane: true },
      { internalName: held, displayName: "agent-c", tabId: 9, paneId: "terminal_14", requireLivePane: true },
      { internalName: stranger, displayName: "renamed-locally", tabId: 10, paneId: "terminal_15", requireLivePane: false },
    ])).resolves.toEqual({
      [live]: { tabId: 7, paneId: "terminal_12" },
      [exited]: { tabId: 8, paneId: "terminal_13" },
    });
    const renames = run.mock.calls.map(([args]) => args).filter((args) => args.includes("rename-tab"));
    expect(renames).toEqual([
      ["--session", sessionName, "action", "rename-tab", "--tab-id", "7", live],
      ["--session", sessionName, "action", "rename-tab", "--tab-id", "8", exited],
    ]);
    expect(run.mock.calls.filter(([args]) => args.includes("list-tabs"))).toHaveLength(1);
  });

  it("keeps repairs that succeeded when a later rename fails and resumes an already-restored exited tab", async () => {
    const first = "matrix-tab-0123456789abcdef0123456789abcdef";
    const second = "matrix-tab-fedcba9876543210fedcba9876543210";
    const restored = "matrix-tab-00000000000000000000000000000003";
    const run = vi.fn(async (args: string[]) => {
      if (args.includes("list-tabs")) {
        return JSON.stringify([
          { tab_id: 7, name: "agent-a" },
          { tab_id: 8, name: "agent-b" },
          { tab_id: 9, name: restored },
        ]);
      }
      if (args.includes("list-panes")) {
        return JSON.stringify([
          { id: 12, is_plugin: false, tab_id: 7, is_held: false },
          { id: 13, is_plugin: false, tab_id: 8, is_held: false },
          { id: 14, is_plugin: false, tab_id: 9, is_held: false },
        ]);
      }
      if (args.includes("rename-tab") && args.includes(second)) throw new Error("rename failed");
      return "";
    });
    const adapter = new ZellijCliRuntimeAdapter({ homePath: "/home/matrix", run });

    await expect(adapter.recoverRenamedTabs("matrix-w-0123456789abcdef0123456789abcdef", [
      { internalName: first, displayName: "agent-a", tabId: 7, paneId: "terminal_12", requireLivePane: true },
      { internalName: second, displayName: "agent-b", tabId: 8, paneId: "terminal_13", requireLivePane: true },
      { internalName: restored, displayName: "agent-c", tabId: 9, paneId: "terminal_14", requireLivePane: true },
    ])).resolves.toEqual({
      [first]: { tabId: 7, paneId: "terminal_12" },
      [restored]: { tabId: 9, paneId: "terminal_14" },
    });
    expect(run.mock.calls.some(([args]) => args.includes("rename-tab") && args.includes(restored))).toBe(false);
  });

  it("does not resume an already-restored name on a different tab ID or a held pane", async () => {
    const moved = "matrix-tab-0123456789abcdef0123456789abcdef";
    const held = "matrix-tab-fedcba9876543210fedcba9876543210";
    const run = vi.fn(async (args: string[]) => {
      if (args.includes("list-tabs")) return JSON.stringify([{ tab_id: 7, name: moved }, { tab_id: 8, name: held }]);
      if (args.includes("list-panes")) {
        return JSON.stringify([
          { id: 12, is_plugin: false, tab_id: 7, is_held: false },
          { id: 13, is_plugin: false, tab_id: 8, is_held: true },
        ]);
      }
      return "";
    });
    const adapter = new ZellijCliRuntimeAdapter({ homePath: "/home/matrix", run });

    await expect(adapter.recoverRenamedTabs("matrix-w-0123456789abcdef0123456789abcdef", [
      { internalName: moved, displayName: "agent-a", tabId: 5, paneId: "terminal_12", requireLivePane: true },
      { internalName: held, displayName: "agent-b", tabId: 8, paneId: "terminal_13", requireLivePane: true },
    ])).resolves.toEqual({});
  });

  it("never claims a tab that already carries a managed internal name", async () => {
    const internalName = "matrix-tab-0123456789abcdef0123456789abcdef";
    const run = vi.fn(async (args: string[]) => {
      if (args.includes("list-tabs")) return JSON.stringify([{ tab_id: 7, name: "matrix-tab-fedcba9876543210fedcba9876543210" }]);
      if (args.includes("list-panes")) return JSON.stringify([{ id: 12, is_plugin: false, tab_id: 7 }]);
      return "";
    });
    const adapter = new ZellijCliRuntimeAdapter({ homePath: "/home/matrix", run });

    await expect(adapter.recoverRenamedTabs("matrix-w-0123456789abcdef0123456789abcdef", [{
      internalName,
      displayName: "matrix-tab-fedcba9876543210fedcba9876543210",
      tabId: 7,
      paneId: "terminal_12",
      requireLivePane: false,
    }])).resolves.toEqual({});
    expect(run.mock.calls.some(([args]) => args.includes("rename-tab"))).toBe(false);
  });

  it("promotes a remaining pane through the pinned generation when the primary closes", async () => {
    const logicalName = "matrix-w-0123456789abcdef0123456789abcdef";
    const ownedName = "matrix-rt_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const internalName = "matrix-tab-0123456789abcdef0123456789abcdef";
    const binaryPath = `/opt/matrix/terminal-runtime/generations/gen_${"b".repeat(64)}/zellij`;
    const run = vi.fn(async (args: string[]) => {
      if (args.includes("list-tabs")) return JSON.stringify([{ tab_id: 7, name: internalName }]);
      if (args.includes("list-panes")) {
        return JSON.stringify([
          { id: 14, is_plugin: false, tab_id: 7, pane_title: "later" },
          { id: 13, is_plugin: false, tab_id: 7, pane_title: "shell" },
        ]);
      }
      return "";
    });
    const adapter = new ZellijCliRuntimeAdapter({
      homePath: "/home/matrix",
      run,
      workspaceLifecycle: {
        resolveWorkspaceTarget: vi.fn(async () => ({ sessionName: ownedName, binaryPath })),
        ensureWorkspaceSession: vi.fn(),
        deleteWorkspaceSession: vi.fn(),
      },
    });

    await expect(adapter.findTabByInternalName(logicalName, internalName))
      .resolves.toEqual({ tabId: 7, paneId: "terminal_13" });
    expect(run).toHaveBeenLastCalledWith([
      "--session", ownedName, "action", "rename-pane", "--pane-id", "terminal_13", internalName,
    ], binaryPath);
  });

  it("routes every workspace operation through its systemd-owned Zellij session", async () => {
    const logicalName = "matrix-w-0123456789abcdef0123456789abcdef";
    const ownedName = "matrix-rt_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const binaryPath = `/opt/matrix/terminal-runtime/generations/gen_${"b".repeat(64)}/zellij`;
    const lifecycle = {
      resolveWorkspaceTarget: vi.fn(async () => ({ sessionName: ownedName, binaryPath })),
      ensureWorkspaceSession: vi.fn(async () => ({ sessionName: ownedName, binaryPath })),
      deleteWorkspaceSession: vi.fn(async () => undefined),
    };
    const route = attachmentRouteHarness("terminal_12");
    const run = vi.fn(async (args: string[], _binaryPath?: string) => {
      const clients = route.clientsFor(args);
      if (clients !== undefined) return clients;
      if (args.includes("new-tab")) return "7\n";
      if (args.includes("list-tabs")) return "[]";
      if (args.includes("list-panes")) return JSON.stringify([{ id: 12, is_plugin: false, tab_id: 7 }]);
      return "";
    });
    const spawnPty = vi.fn(() => route.pty);
    const subscription: RuntimeSubscriptionProcess = { close: vi.fn(async () => undefined) };
    const spawnSubscription = vi.fn(() => subscription);
    const adapter = new ZellijCliRuntimeAdapter({
      homePath: "/home/matrix",
      run,
      resolveRealpath: lexicalRealpath,
      spawnPty,
      spawnSubscription,
      workspaceLifecycle: lifecycle,
    });

    await adapter.ensureSession(logicalName, { cols: 120, rows: 36 });
    const created = await adapter.createTab(logicalName, {
      internalName: "matrix-tab-0123456789abcdef0123456789abcdef",
      cwd: "projects/matrix-os",
    });
    const attachment = await adapter.openAttachment(logicalName, {
      paneId: created.paneId,
      size: { cols: 120, rows: 36 },
      onData: () => undefined,
      onExit: () => undefined,
    });
    await attachment.write(new TextEncoder().encode("echo pinned\r"));
    await adapter.subscribeWorkspace(logicalName, {
      paneIds: [created.paneId],
      onEvent: () => undefined,
    });
    await adapter.paneAction(logicalName, created.tabId, created.paneId, { type: "fullscreen" });
    await adapter.deleteSession(logicalName);

    expect(lifecycle.ensureWorkspaceSession).toHaveBeenCalledWith(logicalName, { cols: 120, rows: 36 });
    expect(run.mock.calls.every(([args]) => !args.includes(logicalName))).toBe(true);
    expect(run.mock.calls.some(([args]) => args.includes(ownedName))).toBe(true);
    expect(run.mock.calls.every(([, selectedBinary]) => selectedBinary === binaryPath)).toBe(true);
    expect(spawnPty).toHaveBeenCalledWith(expect.arrayContaining([
      "--config", "attach", "--create",
    ]), expect.objectContaining({ binaryPath }));
    expect(spawnSubscription).toHaveBeenCalledWith(
      expect.arrayContaining(["--session", ownedName, "subscribe"]),
      expect.any(Function),
      expect.any(Function),
      binaryPath,
    );
    expect(lifecycle.deleteWorkspaceSession).toHaveBeenCalledWith(logicalName);
  });

  it("trusts the systemd lifecycle readiness fence when ensuring a workspace", async () => {
    const logicalName = "matrix-w-0123456789abcdef0123456789abcdef";
    const ownedName = "matrix-rt_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const binaryPath = `/opt/matrix/terminal-runtime/generations/gen_${"b".repeat(64)}/zellij`;
    const run = vi.fn(async () => "[]");
    const ensureWorkspaceSession = vi.fn(async () => ({ sessionName: ownedName, binaryPath }));
    const adapter = new ZellijCliRuntimeAdapter({
      homePath: "/home/matrix",
      run,
      workspaceLifecycle: {
        resolveWorkspaceTarget: vi.fn(),
        ensureWorkspaceSession,
        deleteWorkspaceSession: vi.fn(),
      },
    });

    await expect(adapter.ensureSession(logicalName, { cols: 120, rows: 36 }))
      .resolves.toBeUndefined();

    expect(ensureWorkspaceSession).toHaveBeenCalledWith(logicalName, { cols: 120, rows: 36 });
    expect(run).not.toHaveBeenCalled();
  });

  it("skips rollback cleanup for workspace sessions that were never created", async () => {
    const existingSession = "matrix-w-0123456789abcdef0123456789abcdef";
    const missingSession = "matrix-w-fedcba9876543210fedcba9876543210";
    const run = vi.fn(async (args: string[]) => {
      if (args.includes("list-sessions")) return `${existingSession} [Created 1s ago]\n`;
      if (args.includes(missingSession)) throw new Error("session not found");
      return "";
    });
    const adapter = new ZellijCliRuntimeAdapter({ homePath: "/home/matrix", run });

    await expect(adapter.stopWorkspaceSessions([missingSession, existingSession])).resolves.toBeUndefined();
    expect(run).toHaveBeenCalledWith(["delete-session", existingSession, "--force"]);
    expect(run).not.toHaveBeenCalledWith(["delete-session", missingSession, "--force"]);
  });

  it("treats a session that exits between rollback inventory and deletion as already stopped", async () => {
    const sessionName = "matrix-w-0123456789abcdef0123456789abcdef";
    const run = vi.fn(async (args: string[]) => {
      if (args.includes("list-sessions")) return `${sessionName} [Created 1s ago]\n`;
      if (args.includes("delete-session")) {
        throw Object.assign(new Error("zellij exited"), {
          stderr: "No active Zellij sessions found.",
        });
      }
      return "";
    });
    const adapter = new ZellijCliRuntimeAdapter({ homePath: "/home/matrix", run });

    await expect(adapter.stopWorkspaceSessions([sessionName])).resolves.toBeUndefined();
    expect(run).toHaveBeenCalledWith(["delete-session", sessionName, "--force"]);
  });

  it("propagates session enumeration failures during rollback cleanup", async () => {
    const run = vi.fn(async (args: string[]) => {
      if (args.includes("list-sessions")) throw new Error("transient list failure");
      return "";
    });
    const adapter = new ZellijCliRuntimeAdapter({ homePath: "/home/matrix", run });

    await expect(adapter.stopWorkspaceSessions([
      "matrix-w-0123456789abcdef0123456789abcdef",
    ])).rejects.toThrow("transient list failure");
  });

  it("treats Zellij's no-active-sessions response as an empty live set", async () => {
    const run = vi.fn(async (args: string[]) => {
      if (args.includes("list-sessions")) {
        throw Object.assign(new Error("zellij exited"), {
          stderr: "NO ACTIVE ZELLIJ SESSIONS FOUND\n",
        });
      }
      return "";
    });
    const adapter = new ZellijCliRuntimeAdapter({ homePath: "/home/matrix", run });

    await expect(adapter.stopWorkspaceSessions([
      "matrix-w-0123456789abcdef0123456789abcdef",
    ])).resolves.toBeUndefined();
  });

  it("ignores exited sessions during rollback cleanup", async () => {
    const exitedSession = "matrix-w-0123456789abcdef0123456789abcdef";
    const runningSession = "matrix-w-fedcba9876543210fedcba9876543210";
    const run = vi.fn(async (args: string[]) => {
      if (args.includes("list-sessions")) {
        return `${exitedSession} [EXITED - Exit status: 0]\n${runningSession} [Created 1s ago]\n`;
      }
      return "";
    });
    const adapter = new ZellijCliRuntimeAdapter({ homePath: "/home/matrix", run });

    await expect(adapter.stopWorkspaceSessions([
      exitedSession,
      runningSession,
    ])).resolves.toBeUndefined();
    expect(run).not.toHaveBeenCalledWith(["delete-session", exitedSession, "--force"]);
    expect(run).toHaveBeenCalledWith(["delete-session", runningSession, "--force"]);
  });

  it("discovers the structured tab ID when new-tab returns empty stdout", async () => {
    const internalName = "matrix-tab-0123456789abcdef0123456789abcdef";
    let tabReads = 0;
    const run = vi.fn(async (args: string[]) => {
      if (args.includes("new-tab")) return "";
      if (args.includes("list-tabs")) {
        tabReads += 1;
        return JSON.stringify(tabReads === 1 ? [] : [{ tab_id: 7, name: internalName }]);
      }
      if (args.includes("list-panes")) {
        return JSON.stringify([{ id: 12, is_plugin: false, tab_id: 7 }]);
      }
      return "";
    });
    const adapter = new ZellijCliRuntimeAdapter({ homePath: "/home/matrix", run, resolveRealpath: lexicalRealpath });

    await expect(adapter.createTab("matrix-w-0123456789abcdef0123456789abcdef", {
      internalName,
      cwd: "projects/matrix-os",
    })).resolves.toEqual({ tabId: 7, paneId: "terminal_12" });
    expect(tabReads).toBe(2);
  });

  it("reconciles a dense workspace with one pane inventory", async () => {
    const logicalName = "matrix-w-0123456789abcdef0123456789abcdef";
    const ownedName = "matrix-rt_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    const binaryPath = `/opt/matrix/terminal-runtime/generations/gen_${"b".repeat(64)}/zellij`;
    const existingName = "matrix-tab-0123456789abcdef0123456789abcdef";
    const missingName = "matrix-tab-fedcba9876543210fedcba9876543210";
    const run = vi.fn(async (args: string[]) => {
      if (args.includes("list-tabs")) {
        return JSON.stringify([
          { tab_id: 0, name: "matrix-bootstrap" },
          { tab_id: 7, name: existingName },
        ]);
      }
      if (args.includes("new-tab")) return "8\n";
      if (args.includes("list-panes")) {
        return JSON.stringify([
          { id: 12, is_plugin: false, tab_id: 7, pane_title: existingName },
          { id: 13, is_plugin: false, tab_id: 8, pane_title: "shell" },
        ]);
      }
      return "";
    });
    const adapter = new ZellijCliRuntimeAdapter({
      homePath: "/home/matrix",
      run,
      resolveRealpath: lexicalRealpath,
      workspaceLifecycle: {
        resolveWorkspaceTarget: vi.fn(async () => ({ sessionName: ownedName, binaryPath })),
        ensureWorkspaceSession: vi.fn(),
        deleteWorkspaceSession: vi.fn(),
      },
    });

    await expect(adapter.prepareShellTabs(logicalName, [
      { internalName: existingName, cwd: "" },
      { internalName: missingName, cwd: "projects/matrix-os" },
    ])).resolves.toEqual({
      [existingName]: { tabId: 7, paneId: "terminal_12" },
      [missingName]: { tabId: 8, paneId: "terminal_13" },
    });

    expect(run.mock.calls.filter(([args]) => args.includes("list-tabs"))).toHaveLength(1);
    expect(run.mock.calls.filter(([args]) => args.includes("list-panes"))).toHaveLength(1);
    expect(run).toHaveBeenCalledWith([
      "--session", ownedName, "action", "close-tab", "--tab-id", "0",
    ], binaryPath);
    expect(run).toHaveBeenCalledWith([
      "--session", ownedName, "action", "rename-pane", "--pane-id", "terminal_13", missingName,
    ], binaryPath);
  });

  it("resolves tab cwd inside Matrix home and rejects missing or symlink-escaped paths", async () => {
    const root = await mkdtemp(join(tmpdir(), "matrix-runtime-tab-cwd-"));
    const homePath = join(root, "home");
    const internalName = "matrix-tab-0123456789abcdef0123456789abcdef";
    const sessionName = "matrix-w-0123456789abcdef0123456789abcdef";
    try {
      await mkdir(join(homePath, "projects/repo"), { recursive: true });
      await mkdir(join(root, "outside"));
      await symlink(join(root, "outside"), join(homePath, "escape"));
      const run = vi.fn(async (args: string[]) => {
        if (args.includes("list-tabs")) return "[]";
        if (args.includes("new-tab")) return "7\n";
        if (args.includes("list-panes")) {
          return JSON.stringify([{ id: 12, is_plugin: false, tab_id: 7 }]);
        }
        return "";
      });
      const adapter = new ZellijCliRuntimeAdapter({ homePath, run });

      await expect(adapter.createTab(sessionName, {
        internalName,
        cwd: "projects/repo",
      })).resolves.toEqual({ tabId: 7, paneId: "terminal_12" });
      expect(run).toHaveBeenCalledWith(expect.arrayContaining([
        "new-tab", "--cwd", await realpath(join(homePath, "projects/repo")),
      ]));

      run.mockClear();
      for (const cwd of ["escape", "missing", "../outside"]) {
        await expect(adapter.createTab(sessionName, { internalName, cwd })).rejects.toThrow();
      }
      expect(run).not.toHaveBeenCalled();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("keeps polling for a delayed tab ID during dense workspace startup", async () => {
    const internalName = "matrix-tab-0123456789abcdef0123456789abcdef";
    let tabReads = 0;
    const run = vi.fn(async (args: string[]) => {
      if (args.includes("new-tab")) return "";
      if (args.includes("list-tabs")) {
        tabReads += 1;
        return JSON.stringify(tabReads <= 11 ? [] : [{ tab_id: 7, name: internalName }]);
      }
      if (args.includes("list-panes")) {
        return JSON.stringify([{ id: 12, is_plugin: false, tab_id: 7 }]);
      }
      return "";
    });
    const adapter = new ZellijCliRuntimeAdapter({ homePath: "/home/matrix", run, resolveRealpath: lexicalRealpath });

    await expect(adapter.createTab("matrix-w-0123456789abcdef0123456789abcdef", {
      internalName,
      cwd: "projects/matrix-os",
    })).resolves.toEqual({ tabId: 7, paneId: "terminal_12" });
    expect(tabReads).toBe(12);
  });

  it("keeps polling for a delayed pane ID during dense workspace startup", async () => {
    let paneReads = 0;
    const run = vi.fn(async (args: string[]) => {
      if (args.includes("new-tab")) return "7\n";
      if (args.includes("list-tabs")) return "[]";
      if (args.includes("list-panes")) {
        paneReads += 1;
        return JSON.stringify(paneReads <= 10 ? [] : [{ id: 12, is_plugin: false, tab_id: 7 }]);
      }
      return "";
    });
    const adapter = new ZellijCliRuntimeAdapter({ homePath: "/home/matrix", run, resolveRealpath: lexicalRealpath });

    await expect(adapter.createTab("matrix-w-0123456789abcdef0123456789abcdef", {
      internalName: "matrix-tab-0123456789abcdef0123456789abcdef",
      cwd: "projects/matrix-os",
    })).resolves.toEqual({ tabId: 7, paneId: "terminal_12" });
    expect(paneReads).toBe(11);
  });

  it("uses returned tab IDs, structured pane IDs, targeted input, and subscribe output", async () => {
    const commands: string[][] = [];
    let paneReads = 0;
    const route = attachmentRouteHarness("terminal_12");
    const run = vi.fn(async (args: string[]) => {
      commands.push(args);
      const clients = route.clientsFor(args);
      if (clients !== undefined) return clients;
      if (args.includes("new-tab")) return "7\n";
      if (args.includes("list-tabs")) return "[]";
      if (args.includes("list-panes")) {
        paneReads += 1;
        return JSON.stringify(paneReads === 1 ? [] : [
          { id: 12, is_plugin: false, tab_id: 7, pane_cwd: "/home/matrix/projects/matrix-os" },
        ]);
      }
      if (args.includes("dump-screen")) return "history\nready$ ";
      return "";
    });
    let emitSubscription = (_line: string) => undefined;
    const subscription: RuntimeSubscriptionProcess = {
      close: vi.fn(async () => undefined),
    };
    const spawnSubscription = vi.fn((_args: string[], onLine: (line: string) => void) => {
      emitSubscription = onLine;
      return subscription;
    });
    const adapter = new ZellijCliRuntimeAdapter({
      homePath: "/home/matrix",
      run,
      resolveRealpath: lexicalRealpath,
      spawnPty: vi.fn(() => route.pty),
      spawnSubscription,
    });

    const created = await adapter.createTab("matrix-w-0123456789abcdef0123456789abcdef", {
      internalName: "matrix-tab-0123456789abcdef0123456789abcdef",
      cwd: "projects/matrix-os",
      command: ["sh", "-lc", "pnpm test"],
    });
    expect(created).toEqual({ tabId: 7, paneId: "terminal_12" });
    expect(paneReads).toBe(2);
    expect(commands).toContainEqual([
      "--session", "matrix-w-0123456789abcdef0123456789abcdef",
      "action", "new-tab", "--name", "matrix-tab-0123456789abcdef0123456789abcdef",
      "--cwd", "/home/matrix/projects/matrix-os", "--", "sh", "-lc", "pnpm test",
    ]);

    const attachment = await adapter.openAttachment("matrix-w-0123456789abcdef0123456789abcdef", {
      paneId: created.paneId,
      size: { cols: 120, rows: 36 },
      onData: () => undefined,
      onExit: () => undefined,
    });
    await attachment.write(new TextEncoder().encode("echo hi\r"));
    expect(route.write).toHaveBeenCalledTimes(2);
    expect(Buffer.from(route.write.mock.calls[1]![0] as Uint8Array)).toEqual(Buffer.from("echo hi\r"));
    expect(commands.some((args) => args.includes("write-chars"))).toBe(false);

    const events: unknown[] = [];
    await adapter.subscribeWorkspace("matrix-w-0123456789abcdef0123456789abcdef", {
      paneIds: ["terminal_12", "terminal_13"],
      onEvent: (event) => { events.push(event); },
    });
    expect(spawnSubscription).toHaveBeenCalledWith([
      "--session", "matrix-w-0123456789abcdef0123456789abcdef", "subscribe",
      "--pane-id", "terminal_12", "terminal_13", "--format", "json", "--ansi", "--scrollback",
    ], expect.any(Function), expect.any(Function));
    emitSubscription(JSON.stringify({
      event: "pane_update",
      pane_id: "terminal_12",
      viewport: ["ready$ "],
      scrollback: ["history"],
      is_initial: true,
    }));
    emitSubscription(JSON.stringify({
      event: "pane_update",
      pane_id: "terminal_12",
      viewport: ["updated$ "],
    }));
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(events).toEqual([{
      type: "pane-update",
      paneId: "terminal_12",
      ansi: "history\nready$ ",
      viewport: ["ready$ "],
      scrollback: ["history"],
    }, {
      type: "pane-update",
      paneId: "terminal_12",
      ansi: "history\nready$ ",
      viewport: ["updated$ "],
      scrollback: ["history"],
    }]);
  });
});
