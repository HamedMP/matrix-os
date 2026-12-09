// @vitest-environment jsdom
// The Electron transport for the Desktops group (spec 2716).
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DESKTOP_LINK_CLIENT_TIMEOUT_MS, desktopLinkWorkspaceId } from "@matrix-os/contracts/desktop-link";
import type { TerminalPaneAction } from "@matrix-os/contracts";
import { desktopLinkRequest } from "@desktop/renderer/src/features/terminal/ElectronDesktopMachines";
import { useDesktopTerminalControls } from "@desktop/renderer/src/features/terminal/use-desktop-terminal-controls";

afterEach(cleanup);

describe("Electron desktop link transport", () => {
  // Fault detected (review): the API client's 10 s default cut a terminal start that
  // waits for the owner's approval on the desktop; the terminal still started there.
  it("lets every desktop link request wait as long as the shared client allows", async () => {
    const seen: Array<{ timeoutMs?: number }> = [];
    const api = {
      getText: vi.fn(async (_path: string, options: { timeoutMs?: number }) => { seen.push(options); return "{}"; }),
      post: vi.fn(async (_path: string, _body: unknown, options: { timeoutMs?: number }) => { seen.push(options); return {}; }),
      delete: vi.fn(async (_path: string, _body: unknown, options: { timeoutMs?: number }) => { seen.push(options); return {}; }),
    };
    const request = desktopLinkRequest(api as never);
    const signal = AbortSignal.timeout(1_000);
    await request("/api/desktop-link/machines", { method: "GET", signal });
    await request("/api/desktop-link/machines/a/terminals", { method: "POST", signal, body: "{}" });
    await request("/api/desktop-pairing/a", { method: "DELETE", signal, body: JSON.stringify({ revision: 1 }) });
    expect(seen.map((options) => options.timeoutMs)).toEqual([DESKTOP_LINK_CLIENT_TIMEOUT_MS, DESKTOP_LINK_CLIENT_TIMEOUT_MS, DESKTOP_LINK_CLIENT_TIMEOUT_MS]);
  });
});

describe("Electron pane controls for a linked desktop terminal", () => {
  function controls(onPaneAction?: (action: TerminalPaneAction) => void) {
    const sessionName = `${desktopLinkWorkspaceId("b".repeat(64))}:tt_${"9".repeat(32)}`;
    const api = { get: vi.fn(async () => ({ preferences: { keyboard: { profile: "mac", overrides: {} } } })), put: vi.fn(), post: vi.fn() };
    const term = { focus: vi.fn(), scrollToTop: vi.fn(), scrollToBottom: vi.fn() };
    const write = vi.fn();
    const attachment = { sessionName, write, writeBinary: vi.fn(), resize: vi.fn(), focus: vi.fn(), facts: vi.fn() };
    const props = {
      api: api as never, sessionName, active: true, socketState: "attached" as const, writable: true, isMac: true,
      attachmentRef: { current: attachment }, termRef: { current: term }, onPaneAction,
    };
    const { result } = renderHook(() => useDesktopTerminalControls(props));
    return { api, term, write, result };
  }

  it("keeps terminal input and disables Matrix pane actions in the main window", async () => {
    const { api, result, write } = controls();
    expect(result.current.enabled).toBe(true);
    await act(async () => {
      await result.current.runAction({ type: "split", direction: "right" });
      await result.current.runAction({ type: "close" });
    });
    expect(api.post).not.toHaveBeenCalled();
    expect(result.current.paneActionsEnabled).toBe(false);
    act(() => {
      result.current.handleKeyEvent(new KeyboardEvent("keydown", { key: "ArrowLeft", metaKey: true, cancelable: true }));
    });
    expect(write).toHaveBeenCalledExactlyOnceWith("\x01");
  });

  it("allows the Terminal window to split its layout and scroll local history", async () => {
    const onPaneAction = vi.fn();
    const { api, result, term } = controls(onPaneAction);
    expect(result.current.paneActionsEnabled).toBe(true);
    await act(async () => { await result.current.runAction({ type: "split", direction: "right" }); });
    await act(async () => { await result.current.runAction({ type: "scroll", edge: "top" }); });
    expect(onPaneAction).toHaveBeenCalledWith({ type: "split", direction: "right" });
    expect(term.scrollToTop).toHaveBeenCalledOnce();
    expect(api.post).not.toHaveBeenCalled();
  });
});
