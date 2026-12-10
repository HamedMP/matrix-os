// @vitest-environment jsdom
// D14 option B: Electron Studio reaches the renderer stores through the host adapter. Faults detected: Stop agent
// posting to the wrong path or while signed out, a failed interrupt rejecting into the menu, a pin while signed out.
import { afterEach, describe, expect, it, vi } from "vitest";
import { useConnection } from "@desktop/renderer/src/stores/connection";
import { useShellSessions } from "@desktop/renderer/src/stores/shell-sessions";
import { createStudioTerminalInFolder, findStudioSession, interruptStudioTerminal, mkdirStudioFolder, patchStudioSessionUiState, readStudioTerminalLogs, restartStudioTerminalTab } from "@desktop/renderer/src/lib/studio-terminal-host";
import { AppError } from "@desktop/renderer/src/lib/errors";
import { studioComputerIdForSlot } from "@matrix-os/contracts/studio";

afterEach(() => { useConnection.setState({ api: null }); vi.restoreAllMocks(); });

describe("studio terminal host adapter (Electron)", () => {
  it("interrupts with POST …/tabs/:tab/interrupt on the signed-in computer only", async () => {
    const api = { post: vi.fn().mockResolvedValue({}) };
    await interruptStudioTerminal("tws_a:tt_1");
    expect(api.post).not.toHaveBeenCalled();
    useConnection.setState({ api: api as never });
    await interruptStudioTerminal("tws_a:tt/1");
    expect(api.post).toHaveBeenCalledWith("/api/terminal/workspaces/tws_a/tabs/tt%2F1/interrupt", {});
    await interruptStudioTerminal("not-a-ref");
    expect(api.post).toHaveBeenCalledTimes(1);
  });

  it("logs a failed interrupt instead of rejecting", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    useConnection.setState({ api: { post: vi.fn().mockRejectedValue(new TypeError("offline")) } as never });
    await expect(interruptStudioTerminal("tws_a:tt_1")).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith("[studio] stop agent failed:", "TypeError");
  });

  it("finds sessions in the session store and pins only while signed in", async () => {
    useShellSessions.setState({ sessions: [{ name: "tws_a:tt_1", workspaceId: "tws_a", tabId: "tt_1", revision: 3, pinned: false } as never] });
    expect(findStudioSession("tws_a:tt_1")?.tabId).toBe("tt_1");
    expect(findStudioSession("tws_a:tt_9")).toBeUndefined();
    await expect(patchStudioSessionUiState("tws_a:tt_1", { pinned: true })).resolves.toBe(false);
    const api = { patch: vi.fn().mockResolvedValue({}) };
    useConnection.setState({ api: api as never });
    await patchStudioSessionUiState("tws_a:tt_1", { pinned: true });
    expect(api.patch).toHaveBeenCalledWith("/api/terminal/workspaces/tws_a/tabs/tt_1/ui-state", { pinned: true, baseRevision: 3 });
  });

  // Slice 1d inline New folder: the mkdir New project uses, on the row's Matrix computer. Faults: This Mac/SSH sent to a
  // gateway, home sent as an empty parent, the abort signal dropped, a non-canonical answer or raw error reaching the row.
  it("makes a folder with mkdir on the row's Matrix computer only, and returns the route's code on refusal", async () => {
    const signal = new AbortController().signal;
    await expect(mkdirStudioFolder({ computerId: "local", name: "x", parent: "", requestId: "req_folder_1" }, signal)).resolves.toEqual({ ok: false, code: "other_computer" });
    const api = { post: vi.fn().mockResolvedValueOnce({ path: "code/pantry-ai" }).mockResolvedValueOnce({ path: "/etc" }).mockRejectedValueOnce(new AppError("server", { detail: "folder_conflict" })) };
    useConnection.setState({ api: api as never, runtimeSlot: "primary" } as never);
    const id = studioComputerIdForSlot("primary");
    await expect(mkdirStudioFolder({ computerId: id, name: "pantry-ai", parent: "code", requestId: "req_folder_2" }, signal)).resolves.toEqual({ ok: true, folder: "code/pantry-ai" });
    expect(api.post).toHaveBeenCalledWith("/api/projects/mkdir", { name: "pantry-ai", parent: "code", clientRequestId: "req_folder_2" }, expect.objectContaining({ signal }));
    await expect(mkdirStudioFolder({ computerId: id, name: "x", parent: "", requestId: "req_folder_3" }, signal)).resolves.toEqual({ ok: false, code: null });
    expect(api.post.mock.calls[1]![1]).toEqual({ name: "x", clientRequestId: "req_folder_3" });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await expect(mkdirStudioFolder({ computerId: id, name: "x", parent: "code", requestId: "req_folder_4" }, signal)).resolves.toEqual({ ok: false, code: "folder_conflict" });
    await expect(mkdirStudioFolder({ computerId: "ssh:box", name: "x", parent: "", requestId: "req_folder_5" }, signal)).resolves.toEqual({ ok: false, code: "other_computer" });
  });

  // fid-team's folder page "Open terminal here" and the inline row's Terminal mode on Electron: a terminal that starts
  // in a home-relative folder on the window's Matrix computer (the same create the split path uses). Faults: This
  // computer/SSH sent to a gateway; an unsafe folder sent; the new terminal missing from the sidebar list; a failure
  // rejecting instead of resolving null.
  it("starts a terminal in a folder on the window's Matrix computer only", async () => {
    await expect(createStudioTerminalInFolder("local", "code/kiki")).resolves.toBeNull();
    const api = { post: vi.fn()
      .mockResolvedValueOnce({ workspace: { id: "tws_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" } })
      .mockResolvedValueOnce({ tab: { id: "tt_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", name: "kiki" } }) };
    useConnection.setState({ api: api as never, runtimeSlot: "primary" } as never);
    useShellSessions.setState({ sessions: [] });
    const id = studioComputerIdForSlot("primary");
    await expect(createStudioTerminalInFolder(id, "/etc")).resolves.toBeNull();
    expect(api.post).not.toHaveBeenCalled();
    await expect(createStudioTerminalInFolder(id, "code/kiki")).resolves.toBe("tws_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa:tt_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb");
    expect(api.post).toHaveBeenNthCalledWith(1, "/api/terminal/workspaces/ensure", {});
    expect(api.post).toHaveBeenNthCalledWith(2, "/api/terminal/workspaces/tws_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/tabs", { name: "kiki", cwd: "code/kiki" });
    expect(useShellSessions.getState().sessions.some((session) => session.name === "tws_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa:tt_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb")).toBe(true);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    api.post.mockRejectedValueOnce(new AppError("offline"));
    await expect(createStudioTerminalInFolder(id, "code/kiki")).resolves.toBeNull();
    await expect(createStudioTerminalInFolder("ssh:box", "code")).resolves.toBeNull();
  });

  // Inbox item 2 (WS-1 logs + restart) on the row's own computer. Faults: the logs read without the exact incarnation;
  // another runtime slot's terminal sent to this computer; the restart missing its requestId; This computer reached.
  it("reads logs and restarts on the row's Matrix computer, another runtime slot through its own client", async () => {
    const target = { workspaceId: "tws_a", tabId: "tt_1", incarnation: `ti_${"a".repeat(32)}` };
    const other = { get: vi.fn().mockResolvedValue({ screen: "" }), post: vi.fn() };
    const api = { get: vi.fn().mockResolvedValue({ screen: "$" }), post: vi.fn().mockResolvedValue({ tab: { id: "tt_2" } }), forRuntime: vi.fn(() => other) };
    useConnection.setState({ api: api as never, runtimeSlot: "primary" } as never);
    const { useRuntimeComputers } = await import("@desktop/renderer/src/stores/runtime-computers");
    useRuntimeComputers.setState({ computers: [{ runtimeSlot: "laptop", label: "Laptop" }] } as never);
    const signal = new AbortController().signal;
    await readStudioTerminalLogs(studioComputerIdForSlot("primary"), target, signal);
    expect(api.get).toHaveBeenCalledWith(`/api/terminal/workspaces/tws_a/tabs/tt_1/logs?incarnation=${target.incarnation}&lines=200`, expect.objectContaining({ signal }));
    await restartStudioTerminalTab(studioComputerIdForSlot("primary"), target, "11111111-1111-4111-8111-111111111111");
    expect(api.post).toHaveBeenCalledWith("/api/terminal/workspaces/tws_a/tabs/tt_1/restart", { expectedIncarnation: target.incarnation, requestId: "11111111-1111-4111-8111-111111111111" }, expect.anything());
    await readStudioTerminalLogs(studioComputerIdForSlot("laptop"), target, signal);
    expect(api.forRuntime).toHaveBeenCalledWith("laptop");
    expect(other.get).toHaveBeenCalledTimes(1);
    await expect(readStudioTerminalLogs("local", target, signal)).rejects.toThrow();
    useRuntimeComputers.setState({ computers: [] } as never);
  });
});
