// @vitest-environment jsdom
// D14 option B: Electron Studio reaches the renderer stores through the host adapter. Faults detected: Stop agent
// posting to the wrong path or while signed out, a failed interrupt rejecting into the menu, a pin while signed out.
import { afterEach, describe, expect, it, vi } from "vitest";
import { useConnection } from "@desktop/renderer/src/stores/connection";
import { useShellSessions } from "@desktop/renderer/src/stores/shell-sessions";
import { findStudioSession, interruptStudioTerminal, patchStudioSessionUiState } from "@desktop/renderer/src/lib/studio-terminal-host";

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
});
