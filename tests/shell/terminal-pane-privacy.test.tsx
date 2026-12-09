// @vitest-environment jsdom
import React from "react";
import { desktopLinkWorkspaceId } from "@matrix-os/contracts/desktop-link";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const originalClipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, "clipboard");
const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(navigator, "platform");

const WORKSPACE_ID = `tws_${"a".repeat(32)}`;
const TAB_ID = `tt_${"b".repeat(32)}`;
const TERMINAL_REF_KEY = `${WORKSPACE_ID}:${TAB_ID}`;
const TERMINAL_REF = { workspaceId: WORKSPACE_ID, tabId: TAB_ID };
let cachedSessionId = TERMINAL_REF_KEY;

const stubTerminal = vi.hoisted(() => ({
  element: null as HTMLElement | null,
  focus: vi.fn(),
  write: vi.fn(),
  refresh: vi.fn(),
  dispose: vi.fn(),
  cols: 80,
  rows: 24,
  options: {} as Record<string, unknown>,
  onData: vi.fn(() => ({ dispose: vi.fn() })),
  onBinary: vi.fn(() => ({ dispose: vi.fn() })),
  onResize: vi.fn(() => ({ dispose: vi.fn() })),
  attachCustomKeyEventHandler: vi.fn(),
  customKeyEventHandler: null as ((event: KeyboardEvent) => boolean) | null,
  clearSelection: vi.fn(),
  getSelection: vi.fn(() => ""),
}));

const stubWs = vi.hoisted(() => ({
  readyState: 1,
  send: vi.fn(),
  close: vi.fn(),
  onopen: null as (() => void) | null,
  onmessage: null as ((event: unknown) => void) | null,
  onclose: null as (() => void) | null,
  onerror: null as (() => void) | null,
}));
const wsAuth = vi.hoisted(() => ({
  buildAuthenticatedWebSocketUrl: vi.fn(async () => "ws://gateway.test/ws/terminal/tab?workspaceId=tws_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa&tabId=tt_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb&client=browser&token=ws-token"),
  getWebSocketAuthToken: vi.fn(async () => "ws-token"),
}));
const BRACKETED_PASTE_OPEN = "\u001b[200~";
const BRACKETED_PASTE_CLOSE = "\u001b[201~";
const MAX_TERMINAL_INPUT = 65_536;

vi.mock("../../shell/src/components/terminal/terminal-cache.js", () => ({
  cacheTerminal: vi.fn(),
  takeCached: vi.fn(() => null),
  removeCached: vi.fn(),
  hasCached: vi.fn(() => false),
}));

vi.mock("../../shell/src/components/terminal/terminal-restore.js", () => ({
  getCachedTerminalRestorePlan: vi.fn(() => ({
    cached: {
      terminal: stubTerminal,
      fitAddon: { fit: vi.fn() },
      webglAddon: null,
      searchAddon: null,
      ws: stubWs,
      lastSeq: 0,
      hasReplayCursor: false,
      sessionId: cachedSessionId,
    },
    reuseTerminal: true,
    reuseSocket: true,
    sessionId: cachedSessionId,
    lastSeq: 0,
    hasReplayCursor: false,
  })),
  discardStaleCachedTerminal: vi.fn(),
  closeStaleCachedSocket: vi.fn(),
}));

vi.mock("../../shell/src/components/terminal/terminal-appearance.js", () => ({
  applyTerminalAppearance: vi.fn(),
}));

vi.mock("@/stores/terminal-settings", () => {
  const state = {
    themeId: "system",
    fontSize: 13,
    fontFamily: "JetBrains Mono",
    ligatures: true,
    cursorStyle: "block",
    smoothScroll: false,
    cursorBlink: true,
  };
  return {
    useTerminalSettings: (selector: (value: typeof state) => unknown) => selector(state),
  };
});

vi.mock("@/lib/websocket-auth", () => wsAuth);

import { TerminalPane } from "../../shell/src/components/terminal/TerminalPane.js";
import { dispatchTerminalPaneAction } from "../../shell/src/components/terminal/terminal-pane-actions.js";

const theme = {
  mode: "dark",
  colors: { background: "#101820", foreground: "#f0efe7", primary: "#33aaff" },
  fonts: {},
} as unknown as Parameters<typeof TerminalPane>[0]["theme"];

class ResizeObserverMock {
  observe() {}
  unobserve() {}
  disconnect() {}
}

describe("TerminalPane session replay privacy", () => {
  beforeEach(() => {
    cachedSessionId = TERMINAL_REF_KEY;
    Object.defineProperty(navigator, "platform", {
      configurable: true,
      value: "MacIntel",
    });
    stubTerminal.element = document.createElement("div");
    stubWs.readyState = 1;
    stubWs.send.mockClear();
    stubWs.close.mockClear();
    wsAuth.buildAuthenticatedWebSocketUrl.mockClear();
    wsAuth.getWebSocketAuthToken.mockClear();
    wsAuth.getWebSocketAuthToken.mockResolvedValue("ws-token");
    stubTerminal.customKeyEventHandler = null;
    stubTerminal.attachCustomKeyEventHandler.mockImplementation((handler) => {
      stubTerminal.customKeyEventHandler = handler;
    });
    stubTerminal.getSelection.mockReturnValue("");
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      assets: [{
        path: "projects/.matrix-terminal-pastes/2026-07-07/upload.png",
        terminalPath: "/home/matrix/home/projects/.matrix-terminal-pastes/2026-07-07/upload.png",
        size: 12,
        mimeType: "image/png",
      }],
    }))));
    globalThis.ResizeObserver = ResizeObserverMock as unknown as typeof ResizeObserver;
    if (typeof globalThis.requestAnimationFrame !== "function") {
      globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) =>
        setTimeout(() => cb(0), 0)) as typeof requestAnimationFrame;
    }
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    if (originalClipboardDescriptor) {
      Object.defineProperty(navigator, "clipboard", originalClipboardDescriptor);
    } else {
      Reflect.deleteProperty(navigator, "clipboard");
    }
    if (originalPlatformDescriptor) {
      Object.defineProperty(navigator, "platform", originalPlatformDescriptor);
    } else {
      Reflect.deleteProperty(navigator, "platform");
    }
  });

  it("does not issue a second DELETE when a linked tab is removed after closing", async () => {
    const workspaceId = desktopLinkWorkspaceId("a".repeat(64));
    let closing = false;
    const { unmount } = render(<TerminalPane paneId="close-linked" cwd="" theme={theme}
      isFocused sessionId={`${workspaceId}:${TAB_ID}`} isClosing={false}
      shouldCacheOnUnmount={() => false} shouldDestroyOnUnmount={() => closing ? `${workspaceId}:${TAB_ID}` : false}
      onFocus={() => {}} />);
    closing = true;
    unmount();
    await Promise.resolve();
    expect(vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === "DELETE")).toBe(false);
  });

  it.each([
    { linked: false, workspaceId: WORKSPACE_ID },
    { linked: true, workspaceId: desktopLinkWorkspaceId("c".repeat(64)) },
  ])("only sends Matrix pane actions for a supported session (linked=$linked)", async ({ linked, workspaceId }) => {
    cachedSessionId = `${workspaceId}:${TAB_ID}`;
    const paneId = "pane-action-target";
    render(<TerminalPane paneId={paneId} cwd="" theme={theme} isFocused
      sessionId={cachedSessionId} isClosing={false} shouldCacheOnUnmount={() => false}
      shouldDestroyOnUnmount={() => false} onFocus={() => {}} />);
    await waitFor(() => expect(stubWs.onmessage).toBeTypeOf("function"));
    act(() => stubWs.onmessage?.({ data: JSON.stringify({
      type: "attached", terminalRef: { workspaceId, tabId: TAB_ID }, revision: 1, nextSeq: 0,
    }) }));
    const attachment = screen.queryByRole("button", { name: "Attach files" });
    if (linked) expect(attachment).toBeNull();
    else expect(attachment).toHaveProperty("disabled", false);
    expect(screen.getByRole("button", { name: "Split right" })).toHaveProperty("disabled", linked);
    act(() => dispatchTerminalPaneAction(paneId, { type: "close" }));
    const calls = vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes("/pane-actions"));
    expect(calls).toHaveLength(linked ? 0 : 1);
  });

  it("preserves linked Desktop text paste and blocks file clipboard and drop uploads", async () => {
    const workspaceId = desktopLinkWorkspaceId("c".repeat(64));
    cachedSessionId = `${workspaceId}:${TAB_ID}`;
    const file = new File(["image"], "desktop.png", { type: "image/png" });
    const read = vi.fn().mockResolvedValue([{ types: [file.type], getType: async () => file }]);
    const readText = vi.fn().mockResolvedValue("linked text");
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { read, readText } });
    const { container } = render(<TerminalPane paneId="linked-paste" cwd="" theme={theme}
      isFocused sessionId={cachedSessionId} isClosing={false}
      shouldCacheOnUnmount={() => false} shouldDestroyOnUnmount={() => false} onFocus={() => {}} />);
    await waitFor(() => expect(stubTerminal.customKeyEventHandler).toBeTypeOf("function"));
    const viewport = container.querySelector("[data-terminal-viewport]")!;
    const clipboardData = { files: [file], types: ["Files", "text/plain"], getData: () => "linked text" };
    expect(fireEvent.paste(viewport, { clipboardData })).toBe(true);
    const dragPayload = { files: [file], types: ["Files"], dropEffect: "copy" };
    expect(fireEvent.dragOver(viewport, { dataTransfer: dragPayload })).toBe(false);
    expect(dragPayload.dropEffect).toBe("none");
    expect(fireEvent.drop(viewport, { dataTransfer: { files: [file] } })).toBe(false);
    fireEvent.contextMenu(viewport, { clientX: 120, clientY: 80 });
    fireEvent.click(screen.getByRole("menuitem", { name: "Paste" }));

    await waitFor(() => expect(stubWs.send).toHaveBeenCalledWith(JSON.stringify({
      type: "input", terminalRef: { workspaceId, tabId: TAB_ID },
      data: `${BRACKETED_PASTE_OPEN}linked text${BRACKETED_PASTE_CLOSE}`,
    })));
    expect(read).not.toHaveBeenCalled();
    expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url).endsWith("/paste-assets"))).toHaveLength(0);
  });

  it.each([1, 0.5])("pastes through the right-click menu at Canvas zoom %s into the current socket without submitting", async (canvasZoom) => {
    const payload = "λ pasted 👩🏽‍💻";
    const readText = vi.fn().mockResolvedValue(payload);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { readText } });
    const { container } = render(<TerminalPane paneId="paste-menu" cwd="" theme={theme} canvasZoom={canvasZoom}
      isFocused sessionId={TERMINAL_REF_KEY} isClosing={false}
      shouldCacheOnUnmount={() => false} shouldDestroyOnUnmount={() => false} onFocus={() => {}} />);
    await waitFor(() => expect(stubTerminal.customKeyEventHandler).toBeTypeOf("function"));
    fireEvent.contextMenu(container.querySelector("[data-terminal-viewport]")!, { clientX: 120, clientY: 80 });
    fireEvent.click(screen.getByRole("menuitem", { name: "Paste" }));
    await waitFor(() => expect(readText).toHaveBeenCalledOnce());
    await waitFor(() => expect(stubWs.send).toHaveBeenCalled());
    const messages = stubWs.send.mock.calls.map(([message]) => JSON.parse(message));
    expect(messages.filter((message) => message.type === "input").map((message) => message.data).join("")).toBe(`${BRACKETED_PASTE_OPEN}${payload}${BRACKETED_PASTE_CLOSE}`);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("reports denied menu paste safely and retries once without sending Enter", async () => {
    const readText = vi.fn().mockRejectedValueOnce(new DOMException("private provider token", "NotAllowedError"))
      .mockResolvedValueOnce("retry");
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { readText } });
    const { container } = render(<TerminalPane paneId="denied-menu" cwd="" theme={theme}
      isFocused sessionId={TERMINAL_REF_KEY} isClosing={false}
      shouldCacheOnUnmount={() => false} shouldDestroyOnUnmount={() => false} onFocus={() => {}} />);
    await waitFor(() => expect(stubTerminal.customKeyEventHandler).toBeTypeOf("function"));
    const paste = () => {
      fireEvent.contextMenu(container.querySelector("[data-terminal-viewport]")!, { clientX: 120, clientY: 80 });
      fireEvent.click(screen.getByRole("menuitem", { name: "Paste" }));
    };
    paste();
    expect(await screen.findByText(/Clipboard paste failed/)).toBeTruthy();
    expect(document.body.textContent).not.toContain("private provider token");
    expect(stubWs.send.mock.calls.filter(([message]) => JSON.parse(message).type === "input")).toEqual([]);
    paste();
    await waitFor(() => expect(stubWs.send.mock.calls.filter(([message]) => JSON.parse(message).type === "input")).toHaveLength(1));
    expect(readText).toHaveBeenCalledTimes(2);
  });

  it("shows only generic clipboard failures and keeps private values out of diagnostics", async () => {
    const selection = "token=clipboard-secret /Users/operator/private.txt session-main";
    const rawFailure = "OpenAI provider rejected private.txt";
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: vi.fn().mockRejectedValue(new Error(rawFailure)) },
    });
    stubTerminal.getSelection.mockReturnValue(selection);
    render(
      <TerminalPane
        paneId="pane-private-copy"
        cwd=""
        theme={theme}
        isFocused
        sessionId="main"
        isClosing={false}
        shouldCacheOnUnmount={() => false}
        shouldDestroyOnUnmount={() => false}
        onFocus={() => {}}
      />,
    );
    await waitFor(() => expect(stubTerminal.customKeyEventHandler).toBeTypeOf("function"));

    stubTerminal.customKeyEventHandler?.({
      type: "keydown",
      key: "c",
      metaKey: true,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      repeat: false,
      isComposing: false,
      preventDefault: vi.fn(),
    } as unknown as KeyboardEvent);

    expect(await screen.findByText("Clipboard copy failed. Try again.")).toBeTruthy();
    expect(document.body.textContent).not.toContain(selection);
    const diagnostics = JSON.stringify(warn.mock.calls);
    expect(diagnostics).not.toContain(selection);
    expect(diagnostics).not.toContain(rawFailure);
    expect(diagnostics).not.toContain("OpenAI");
    expect(diagnostics).not.toContain("private.txt");
    expect(diagnostics).not.toContain("session-main");
  });

  it("marks the xterm container with ph-no-capture so recordings never include terminal output", () => {
    const { container } = render(
      <TerminalPane
        paneId="pane-privacy-test"
        cwd=""
        theme={theme}
        isFocused={false}
        sessionId={TERMINAL_REF_KEY}
        isClosing={false}
        shouldCacheOnUnmount={() => true}
        shouldDestroyOnUnmount={() => false}
        onFocus={() => {}}
      />,
    );

    const root = container.firstElementChild;
    expect(root).not.toBeNull();
    expect(root?.classList.contains("ph-no-capture")).toBe(true);
  });

  it("captures pasted image files before the browser can navigate and pastes the uploaded terminal path", async () => {
    const host = document.createElement("div");
    document.body.appendChild(host);
    const bubbleSpy = vi.fn();
    host.addEventListener("paste", bubbleSpy);
    const file = new File([Uint8Array.from([0x89, 0x50, 0x4e, 0x47])], "screen shot.png", {
      type: "image/png",
    });
    const { container, unmount } = render(
      <TerminalPane
        paneId="pane-image-paste"
        cwd="projects"
        theme={theme}
        isFocused={false}
        sessionId={TERMINAL_REF_KEY}
        isClosing={false}
        shouldCacheOnUnmount={() => true}
        shouldDestroyOnUnmount={() => false}
        onFocus={() => {}}
      />,
      { container: host },
    );
    await Promise.resolve();
    const root = container.querySelector("[data-terminal-viewport]") as HTMLElement;
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", {
      value: {
        items: [{ kind: "file", type: "image/png", getAsFile: () => file }],
        files: [file],
        types: ["Files"],
        getData: vi.fn(() => ""),
      },
    });

    const dispatchResult = root.dispatchEvent(event);

    expect(dispatchResult).toBe(false);
    expect(event.defaultPrevented).toBe(true);
    expect(bubbleSpy).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(fetch).toHaveBeenCalledWith(
        expect.stringContaining("/api/terminal/workspaces/tws_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/tabs/tt_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb/paste-assets"),
        expect.objectContaining({
          method: "POST",
          headers: expect.objectContaining({
            Authorization: "Bearer ws-token",
            "Content-Type": "application/json",
          }),
          credentials: "same-origin",
          signal: expect.any(AbortSignal),
        }),
      );
    });
    expect(wsAuth.getWebSocketAuthToken).toHaveBeenCalled();
    await waitFor(() => {
      expect(stubWs.send).toHaveBeenCalledWith(JSON.stringify({
        type: "input",
        terminalRef: TERMINAL_REF,
        data: `${BRACKETED_PASTE_OPEN}/home/matrix/home/projects/.matrix-terminal-pastes/2026-07-07/upload.png${BRACKETED_PASTE_CLOSE}`,
      }));
    });
    unmount();
    host.remove();
  });

  it("lets text-only paste continue through xterm without uploading", async () => {
    const { container } = render(
      <TerminalPane
        paneId="pane-text-paste"
        cwd="projects"
        theme={theme}
        isFocused={false}
        sessionId={TERMINAL_REF_KEY}
        isClosing={false}
        shouldCacheOnUnmount={() => true}
        shouldDestroyOnUnmount={() => false}
        onFocus={() => {}}
      />,
    );
    await Promise.resolve();
    const root = container.querySelector("[data-terminal-viewport]") as HTMLElement;
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", {
      value: {
        items: [],
        files: [],
        types: ["text/plain"],
        getData: vi.fn(() => "hello"),
      },
    });

    const dispatchResult = root.dispatchEvent(event);

    expect(dispatchResult).toBe(true);
    expect(event.defaultPrevented).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("splits uploaded terminal paths into bounded bracketed paste frames", async () => {
    const longA = `/home/matrix/home/projects/.matrix-terminal-pastes/2026-07-07/${"a".repeat(40_000)}.png`;
    const longB = `/home/matrix/home/projects/.matrix-terminal-pastes/2026-07-07/${"b".repeat(40_000)}.png`;
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ assets: [{
        path: "projects/.matrix-terminal-pastes/2026-07-07/a.png",
        terminalPath: longA,
        size: 12,
        mimeType: "image/png",
      }] })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ assets: [{
        path: "projects/.matrix-terminal-pastes/2026-07-07/b.png",
        terminalPath: longB,
        size: 12,
        mimeType: "image/png",
      }] }))));
    const files = [
      new File([Uint8Array.from([0x89, 0x50, 0x4e, 0x47])], "a.png", { type: "image/png" }),
      new File([Uint8Array.from([0x89, 0x50, 0x4e, 0x47])], "b.png", { type: "image/png" }),
    ];
    const { container } = render(
      <TerminalPane
        paneId="pane-image-chunked-paste"
        cwd="projects"
        theme={theme}
        isFocused={false}
        sessionId={TERMINAL_REF_KEY}
        isClosing={false}
        shouldCacheOnUnmount={() => true}
        shouldDestroyOnUnmount={() => false}
        onFocus={() => {}}
      />,
    );
    await Promise.resolve();
    const root = container.querySelector("[data-terminal-viewport]") as HTMLElement;
    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", {
      value: {
        items: files.map((file) => ({ kind: "file", type: file.type, getAsFile: () => file })),
        files,
        types: ["Files"],
        getData: vi.fn(() => ""),
      },
    });

    root.dispatchEvent(event);

    await waitFor(() => {
      const inputFrames = stubWs.send.mock.calls
        .map(([frame]) => JSON.parse(String(frame)) as { type?: string })
        .filter((frame) => frame.type === "input");
      expect(inputFrames.length).toBeGreaterThan(1);
    });
    const frames = stubWs.send.mock.calls
      .map(([frame]) => JSON.parse(String(frame)) as { type?: string; data?: string })
      .filter((frame): frame is { type: "input"; data: string } => frame.type === "input");
    expect(frames.every((frame) => frame.data.length <= MAX_TERMINAL_INPUT)).toBe(true);
    const pasted = frames
      .map((frame) => frame.data.replace(BRACKETED_PASTE_OPEN, "").replace(BRACKETED_PASTE_CLOSE, ""))
      .join("");
    expect(pasted).toBe(`${longA} ${longB}`);
  });

  it("captures dropped image files and does not close or reconnect the terminal socket on upload failure", async () => {
    const rawFailure = "OpenAI /home/matrix/home/private/photo.jpg session-main";
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error(rawFailure)));
    const file = new File([Uint8Array.from([0xff, 0xd8, 0xff])], "photo.jpg", {
      type: "image/jpeg",
    });
    const { container } = render(
      <TerminalPane
        paneId="pane-image-drop"
        cwd="projects"
        theme={theme}
        isFocused={false}
        sessionId={TERMINAL_REF_KEY}
        isClosing={false}
        shouldCacheOnUnmount={() => true}
        shouldDestroyOnUnmount={() => false}
        onFocus={() => {}}
      />,
    );
    await Promise.resolve();
    const root = container.querySelector("[data-terminal-viewport]") as HTMLElement;
    const event = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", {
      value: {
        items: [{ kind: "file", type: "image/jpeg", getAsFile: () => file }],
        files: [file],
        types: ["Files"],
      },
    });

    const dispatchResult = root.dispatchEvent(event);

    expect(dispatchResult).toBe(false);
    expect(event.defaultPrevented).toBe(true);
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    expect(stubWs.close).not.toHaveBeenCalled();
    expect(stubWs.send).not.toHaveBeenCalledWith(expect.stringContaining("photo.jpg"));
    expect(await screen.findByText("File upload failed. Try again.")).toBeTruthy();
    const diagnostics = JSON.stringify(warn.mock.calls);
    expect(diagnostics).not.toContain(rawFailure);
    expect(diagnostics).not.toContain("OpenAI");
    expect(diagnostics).not.toContain("photo.jpg");
    expect(diagnostics).not.toContain("session-main");
  });
});
