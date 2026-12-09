// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const originalClipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, "clipboard");
const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(navigator, "platform");

const WORKSPACE_ID = `tws_${"a".repeat(32)}`;
const TAB_ID = `tt_${"b".repeat(32)}`;
const TERMINAL_REF_KEY = `${WORKSPACE_ID}:${TAB_ID}`;
const TERMINAL_REF = { workspaceId: WORKSPACE_ID, tabId: TAB_ID };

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
  onBell: vi.fn(() => ({ dispose: vi.fn() })),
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
      sessionId: "tws_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa:tt_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    },
    reuseTerminal: true,
    reuseSocket: true,
    sessionId: "tws_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa:tt_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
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
    account: null,
    setAccount: () => undefined,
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

  it("detaches an imported pane without deleting its original tab when its binding is removed during close", async () => {
    const props = { paneId: "imported-closing", cwd: "", isFocused: true, sessionId: TERMINAL_REF_KEY, theme,
      shouldCacheOnUnmount: () => false, shouldDestroyOnUnmount: () => TERMINAL_REF_KEY };
    const adoption = { sessionId: TERMINAL_REF_KEY, multiplexer: "tmux" as const, cwd: "",
      computerName: "This Mac", onMove: vi.fn(), onDetach: vi.fn() };
    const { rerender, unmount } = render(<TerminalPane {...props} adoption={adoption} />);
    await waitFor(() => expect(stubTerminal.customKeyEventHandler).toBeTypeOf("function"));
    rerender(<TerminalPane {...props} />);
    unmount();
    expect(fetch).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ method: "DELETE" }));
    await waitFor(() => expect(stubWs.send).toHaveBeenCalledWith(JSON.stringify({ type: "detach", terminalRef: TERMINAL_REF })));
  });

  it("mounts the imported pane's actions above xterm and keeps ordinary panes clear", () => {
    const onDetach = vi.fn();
    const onMove = vi.fn();
    const binding = { sessionId: TERMINAL_REF_KEY, multiplexer: "tmux" as const,
      computerName: "This Mac", cwd: "~/projects/billing-api", onDetach, onMove };
    const props = { paneId: "imported-billing", cwd: "", isFocused: true, sessionId: TERMINAL_REF_KEY, theme };
    const { container, rerender } = render(<TerminalPane {...props} />);
    expect(screen.queryByText("Attached · tmux")).toBeNull();
    rerender(<TerminalPane {...props} adoption={binding} />);
    const header = screen.getByTestId("adopted-pane-header");
    expect(header.compareDocumentPosition(container.querySelector("[data-terminal-viewport]")!))
      .toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    fireEvent.click(screen.getByRole("button", { name: "Move engine" }));
    expect(onMove).toHaveBeenCalledOnce();
    expect(onDetach).not.toHaveBeenCalled();
    rerender(<TerminalPane {...props} adoption={{ ...binding, busy: true }} />);
    expect((screen.getByRole("button", { name: "Detach" }) as HTMLButtonElement).disabled).toBe(true);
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
