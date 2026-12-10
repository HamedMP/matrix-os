// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BUILTIN_TERMINAL_THEMES } from "@matrix-os/terminal-themes";
import { assertSoftResizeLifecycle, installSoftResizeGeometry, type SoftResizeTerminal } from "../helpers/terminal-soft-resize-regression";
import type { ShellSocketEvents } from "@desktop/renderer/src/lib/shell-socket";
import TerminalView from "@desktop/renderer/src/features/terminal/TerminalView";
import { requestDesktopTerminalLineReveal } from "@desktop/renderer/src/features/terminal/terminal-line-reveal";
import { parseTerminalRefKey } from "@desktop/renderer/src/lib/terminal-workspaces";
import { advanceRuntimeGeneration } from "@desktop/renderer/src/stores/runtime-generation";
import { useAppearance } from "@desktop/renderer/src/stores/appearance";
import { useConnection } from "@desktop/renderer/src/stores/connection";
import { useTerminalAppearance } from "@desktop/renderer/src/stores/terminal-appearance";
import { useTabs } from "@desktop/renderer/src/stores/tabs";
import {
  bracketTerminalPaths,
  terminalPasteFiles,
} from "@desktop/renderer/src/features/terminal/terminal-rich-paste";

const originalClipboardDescriptor = Object.getOwnPropertyDescriptor(navigator, "clipboard");
const originalPlatformDescriptor = Object.getOwnPropertyDescriptor(navigator, "platform");
const TERMINAL_REF_KEY = `tws_${"a".repeat(32)}:tt_${"b".repeat(32)}`;
const attachMock = vi.fn();
const attachmentWrite = vi.fn();
const attachmentWriteBinary = vi.fn();
const attachmentResize = vi.fn();

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}
const { createdFitAddons, createdTerminals, resizeObserverCallbacks } = vi.hoisted(() => ({
  createdFitAddons: [] as Array<{ fitCalls: number }>,
  createdTerminals: [] as Array<{
    initialOptions: {
      theme?: unknown;
      macOptionClickForcesSelection?: boolean;
      rightClickSelectsWord?: boolean;
      linkHandler?: {
        activate: (event: Pick<MouseEvent, "button">, text: string) => void;
      };
    };
    options: { theme?: unknown };
    registeredProviders: unknown[];
    dataCallback?: (data: string) => void;
    binaryCallback?: (data: string) => void;
    osc52Handler?: (data: string) => boolean;
    selectionChangeCallback?: () => void;
    modes: { mouseTrackingMode: "none" | "any" };
    element: HTMLElement | null;
    focus: ReturnType<typeof vi.fn>;
    blur: ReturnType<typeof vi.fn>;
    selection: string;
    customKeyEventHandler?: (event: KeyboardEvent) => boolean;
    paste: ReturnType<typeof vi.fn>;
    selectAll: ReturnType<typeof vi.fn>;
    clearSelection: ReturnType<typeof vi.fn>;
    clear: ReturnType<typeof vi.fn>;
    reset: ReturnType<typeof vi.fn>;
    scrollToLine: ReturnType<typeof vi.fn>;
    parsed?: () => void;
    buffer: { active: { length: number; getLine(row: number): { isWrapped: boolean; translateToString(): string } | undefined } };
  }>,
  resizeObserverCallbacks: [] as ResizeObserverCallback[],
}));

vi.mock("@xterm/xterm", () => ({
  Terminal: class FakeTerminal {
    cols = 80;
    rows = 24;
    options: { theme?: unknown } = {};
    element: HTMLElement | null = null;
    parser = {
      registerOscHandler: vi.fn((_identifier: number, handler: (data: string) => boolean) => {
        this.osc52Handler = handler;
        return { dispose: () => {} };
      }),
    };
    buffer = {
      active: {
        viewportY: 0,
        length: 1,
        getLine: (row: number) => row === 0
          ? {
              isWrapped: false,
              translateToString: () => "https://example.org/desktop-terminal",
            }
          : undefined,
      },
    };
    initialOptions: {
      theme?: unknown;
      macOptionClickForcesSelection?: boolean;
      rightClickSelectsWord?: boolean;
      linkHandler?: {
        activate: (event: Pick<MouseEvent, "button">, text: string) => void;
      };
    };
    registeredProviders: unknown[] = [];
    modes: { mouseTrackingMode: "none" | "any" } = { mouseTrackingMode: "none" };
    selection = "";
    customKeyEventHandler?: (event: KeyboardEvent) => boolean;
    paste = vi.fn((text: string) => this.dataCallback?.(text));
    selectAll = vi.fn();
    clearSelection = vi.fn(() => {
      this.selection = "";
    });
    reset = vi.fn();
    scrollToLine = vi.fn();
    parsed?: () => void;

    constructor(options: FakeTerminal["initialOptions"]) {
      this.initialOptions = options;
      createdTerminals.push(this);
    }

    loadAddon(): void {}
    open(host: HTMLElement): void {
      const root = document.createElement("div");
      root.className = "xterm";
      const viewport = document.createElement("div");
      viewport.className = "xterm-viewport";
      const scrollable = document.createElement("div");
      scrollable.className = "xterm-scrollable-element";
      viewport.append(scrollable);
      root.append(viewport);
      host.append(root);
      this.element = root;
    }
    write(): void {}
    clear = vi.fn();
    focus = vi.fn();
    blur = vi.fn();
    dispose(): void {}
    onData(callback: (data: string) => void): { dispose: () => void } {
      this.dataCallback = callback;
      return { dispose: () => {} };
    }
    onBinary(callback: (data: string) => void): { dispose: () => void } {
      this.binaryCallback = callback;
      return { dispose: () => {} };
    }
    onWriteParsed(callback: () => void): { dispose: () => void } {
      this.parsed = callback;
      return { dispose: () => { if (this.parsed === callback) this.parsed = undefined; } };
    }
    onSelectionChange(callback: () => void): { dispose: () => void } {
      this.selectionChangeCallback = callback;
      return { dispose: () => {} };
    }
    attachCustomKeyEventHandler(callback: (event: KeyboardEvent) => boolean): void {
      this.customKeyEventHandler = callback;
    }
    hasSelection(): boolean {
      return this.selection.length > 0;
    }
    getSelection(): string {
      return this.selection;
    }
    registerLinkProvider(provider: unknown): { dispose: () => void } {
      this.registeredProviders.push(provider);
      return { dispose: () => {} };
    }
  },
}));

vi.mock("@xterm/addon-fit", () => ({
  FitAddon: class FakeFitAddon {
    fitCalls = 0;

    constructor() {
      createdFitAddons.push(this);
    }

    fit(): void {
      this.fitCalls += 1;
    }
  },
}));

vi.mock("@xterm/addon-serialize", () => ({
  SerializeAddon: class FakeSerializeAddon {
    serialize(): string {
      return "";
    }
  },
}));

vi.mock("@xterm/addon-webgl", () => ({
  WebglAddon: class FakeWebglAddon {},
}));

vi.mock("@desktop/renderer/src/features/terminal/terminal-runtime", () => ({
  getAttachManager: () => ({
    activeSessionName: null,
    attach: attachMock,
    cacheBuffer: vi.fn(),
    detachActive: vi.fn(),
    getCachedBuffer: vi.fn(() => null),
  }),
}));

describe("TerminalView session switching", () => {
  beforeEach(() => {
    Object.defineProperty(navigator, "platform", {
      configurable: true,
      value: "MacIntel",
    });
    createdFitAddons.length = 0;
    createdTerminals.length = 0;
    resizeObserverCallbacks.length = 0;
    attachMock.mockReset();
    attachMock.mockImplementation((_sessionName: string, _events: ShellSocketEvents) => ({
      resize: attachmentResize,
      write: attachmentWrite,
      writeBinary: attachmentWriteBinary,
      focus: vi.fn(),
      facts: vi.fn(),
    }));
    attachmentResize.mockReset();
    attachmentWrite.mockReset();
    attachmentWriteBinary.mockReset();
    useAppearance.setState({ mode: "light", resolvedMode: "light", themeId: "operator", hydrated: true });
    useTerminalAppearance.setState({
      ...useTerminalAppearance.getInitialState(),
      themeId: "dark",
      hydrated: true,
    }, true);
    useConnection.setState({
      status: "signed-in",
      handle: "operator",
      platformHost: "https://platform.test",
      runtimeSlot: "primary",
      authGeneration: 1,
      api: null,
    });
    useTabs.setState(useTabs.getInitialState(), true);
    vi.stubGlobal(
      "ResizeObserver",
      class FakeResizeObserver {
        constructor(callback: ResizeObserverCallback) {
          resizeObserverCallbacks.push(callback);
        }
        observe(): void {}
        disconnect(): void {}
      },
    );
  });

  afterEach(() => {
    window.getSelection()?.removeAllRanges();
    cleanup();
    vi.unstubAllGlobals();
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

  it("reveals a queued search result only in the attached Studio pane for its computer", () => {
    const ref = parseTerminalRefKey(TERMINAL_REF_KEY)!;
    const text = "deploy result";
    expect(requestDesktopTerminalLineReveal({ runtimeSlot: "other", ref, text })).toBe(false);
    expect(requestDesktopTerminalLineReveal({ runtimeSlot: "primary", ref, text })).toBe(true);
    render(<TerminalView sessionName={TERMINAL_REF_KEY} revealSearchHits />);
    const events = attachMock.mock.calls[0]![1] as ShellSocketEvents;
    const terminal = createdTerminals[0]!;
    expect(terminal.scrollToLine).not.toHaveBeenCalled();
    act(() => events.onState("attached"));
    terminal.buffer.active = { length: 60, getLine: (row) => row === 45
      ? { isWrapped: false, translateToString: () => text } : undefined };
    act(() => {
      vi.spyOn(Date, "now").mockReturnValue(Date.now() + 300);
      terminal.parsed?.();
      vi.restoreAllMocks();
    });
    expect(terminal.scrollToLine).toHaveBeenCalledExactlyOnceWith(33);
  });

  it("cannot use a pending reveal from a prior runtime generation", () => {
    const ref = parseTerminalRefKey(TERMINAL_REF_KEY)!;
    const { rerender } = render(<TerminalView sessionName={TERMINAL_REF_KEY} revealSearchHits focused={false} />);
    const events = attachMock.mock.calls[0]![1] as ShellSocketEvents;
    act(() => events.onState("attached"));
    expect(requestDesktopTerminalLineReveal({ runtimeSlot: "primary", ref, text: "https://example.org/desktop-terminal" })).toBe(true);
    advanceRuntimeGeneration();
    rerender(<TerminalView sessionName={TERMINAL_REF_KEY} revealSearchHits focused />);
    expect(createdTerminals[0]!.scrollToLine).not.toHaveBeenCalled();
  });

  it("insets terminal glyphs while keeping the xterm surface fitted and theme-matched", () => {
    const { container } = render(<TerminalView sessionName="alpha" />);
    const host = container.querySelector<HTMLElement>("[data-terminal-viewport]")!;
    const frame = host.parentElement!;
    const root = host.querySelector<HTMLElement>(".xterm")!;
    const viewport = host.querySelector<HTMLElement>(".xterm-viewport")!;
    const scrollable = host.querySelector<HTMLElement>(".xterm-scrollable-element")!;
    const background = "#0C0C0C";
    const colorProbe = document.createElement("div");
    colorProbe.style.backgroundColor = background;

    expect(host.className).not.toMatch(/\b(?:px-2|pt-1\.5)\b/);
    expect(host.className).toContain("overflow-hidden");
    expect(frame.getAttribute("data-terminal-surface")).not.toBeNull();
    expect(frame.className).toContain("p-4");
    expect(frame.className).not.toContain("p-2");
    expect(frame.className).not.toContain("pl-3");
    expect(frame.className).not.toContain("pl-4");
    expect(frame.className).toContain("overflow-hidden");
    expect(frame.style.backgroundColor).toBe(colorProbe.style.backgroundColor);
    expect(root.style.width).toBe("100%");
    expect(root.style.height).toBe("100%");
    expect(root.style.backgroundColor).toBe(colorProbe.style.backgroundColor);
    expect(viewport.style.backgroundColor).toBe(colorProbe.style.backgroundColor);
    expect(viewport.style.overscrollBehavior).toBe("none");
    expect(scrollable.style.backgroundColor).toBe(colorProbe.style.backgroundColor);
    expect(scrollable.style.overscrollBehavior).toBe("none");
  });

  it("keeps the last canonical row accessible after soft viewport resizing", async () => {
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => setTimeout(() => callback(0), 0));
    vi.stubGlobal("cancelAnimationFrame", clearTimeout);
    const { container } = render(<TerminalView sessionName={TERMINAL_REF_KEY} active />);
    const terminal = createdTerminals.at(-1)! as unknown as SoftResizeTerminal;
    const host = container.querySelector<HTMLElement>("[data-terminal-viewport]")!;
    const geometry = installSoftResizeGeometry(terminal, host);
    geometry.setHostSize(1_600, 900);
    const events = attachMock.mock.calls.at(-1)![1] as ShellSocketEvents;
    act(() => events.onCanonicalSize?.({ cols: 120, rows: 36 }));
    await assertSoftResizeLifecycle({
      terminal, host, geometry,
      resizeHost: () => resizeObserverCallbacks.at(-1)!([], {} as ResizeObserver),
    });
  });

  const accountLook = {
    themeId: "matrix-night", xtermTheme: { background: "#020A02", foreground: "#39FF6A" } as never,
    font: { family: "Fira Code", size: 15, lineHeight: 1.5, ligatures: false },
    cursor: { style: "underline" as const, blink: false }, scrollback: 20_000, optionAsMeta: true,
  };

  it("repaints a Studio terminal with the app mode until an account look is available", () => {
    const light = BUILTIN_TERMINAL_THEMES.find((theme) => theme.id === "matrix-light")!;
    const dark = BUILTIN_TERMINAL_THEMES.find((theme) => theme.id === "matrix-night")!;
    render(<TerminalView sessionName="local:alpha" followAppTheme />);

    const terminal = createdTerminals.at(-1)!;
    expect(terminal.initialOptions.theme).toMatchObject({ background: light.background });
    act(() => { useAppearance.setState({ resolvedMode: "dark" }); });
    expect(terminal.options.theme).toMatchObject({ background: dark.background });

    act(() => { useTerminalAppearance.getState().setAccount(accountLook); });
    expect(terminal.options.theme).toMatchObject({ background: accountLook.xtermTheme.background });
    expect(createdTerminals).toHaveLength(1);
  });

  it("returns to the desktop font, cursor, scrollback and Option-as-Meta when the account look goes away", () => {
    render(<TerminalView sessionName="alpha" />);
    const terminal = createdTerminals.at(-1)! as unknown as { options: Record<string, unknown> };
    act(() => { useTerminalAppearance.getState().setAccount(accountLook); });
    expect(terminal.options).toMatchObject({ fontSize: 15, lineHeight: 1.5, cursorStyle: "underline", cursorBlink: false, scrollback: 20_000, macOptionIsMeta: true });

    // The flag turned off or the account route became unavailable.
    act(() => { useTerminalAppearance.getState().setAccount(null); });
    expect(terminal.options).toMatchObject({ fontSize: 13, lineHeight: 1.25, cursorStyle: "block", cursorBlink: true, scrollback: 5_000, macOptionIsMeta: false });
    expect(String(terminal.options.fontFamily)).toContain("JetBrains Mono");
  });

  it("a terminal created for a switched session takes the account look already loaded", () => {
    useTerminalAppearance.getState().setAccount(accountLook);
    const { rerender } = render(<TerminalView sessionName="alpha" />);
    rerender(<TerminalView sessionName="beta" />);
    expect(createdTerminals).toHaveLength(2);
    expect((createdTerminals.at(-1)! as unknown as { options: Record<string, unknown> }).options)
      .toMatchObject({ fontSize: 15, lineHeight: 1.5, cursorStyle: "underline", scrollback: 20_000, macOptionIsMeta: true });
  });

  it("the grid presentation keeps the account font size instead of fitting back to 13px", async () => {
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => setTimeout(() => callback(0), 0));
    vi.stubGlobal("cancelAnimationFrame", clearTimeout);
    const { container } = render(<TerminalView sessionName={TERMINAL_REF_KEY} active />);
    const terminal = createdTerminals.at(-1)! as unknown as SoftResizeTerminal;
    const host = container.querySelector<HTMLElement>("[data-terminal-viewport]")!;
    const geometry = installSoftResizeGeometry(terminal, host);
    geometry.setHostSize(1_600, 900);
    const events = attachMock.mock.calls.at(-1)![1] as ShellSocketEvents;
    act(() => events.onCanonicalSize?.({ cols: 120, rows: 36 }));
    act(() => { useTerminalAppearance.getState().setAccount(accountLook); });
    await act(async () => {
      resizeObserverCallbacks.at(-1)!([], {} as ResizeObserver);
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(terminal.options.fontSize, "a 15px grid fits 1600x900 unscaled").toBe(15);
  });

  it("proposes a new grid to the authority without locally refitting after a host resize", () => {
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      callback(0);
      return 1;
    });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    render(<TerminalView sessionName="alpha" />);
    const fit = createdFitAddons.at(-1)!;
    const fitCallsBeforeResize = fit.fitCalls;
    attachmentResize.mockClear();

    // A host change that keeps the grid sends nothing.
    act(() => {
      resizeObserverCallbacks.at(-1)?.([], {} as ResizeObserver);
    });
    expect(attachmentResize).not.toHaveBeenCalled();

    const terminal = createdTerminals.at(-1)! as unknown as { cols: number; rows: number };
    terminal.cols = 100;
    terminal.rows = 30;
    act(() => {
      resizeObserverCallbacks.at(-1)?.([], {} as ResizeObserver);
      resizeObserverCallbacks.at(-1)?.([], {} as ResizeObserver);
    });

    expect(fit.fitCalls).toBe(fitCallsBeforeResize);
    expect(attachmentResize).toHaveBeenCalledOnce();
    expect(attachmentResize).toHaveBeenCalledWith(100, 30);
  });

  // Fault detected (Hamed, 2026-11-22): clicking between panes redrew the prompt each time,
  // because a focus change reached the program as a resize.
  it("sends no resize and no input when focus moves between live panes", () => {
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => { callback(0); return 1; });
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    const { rerender } = render(<TerminalView sessionName="alpha" active focused={false} />);
    attachmentResize.mockClear();
    attachmentWrite.mockClear();
    const attaches = attachMock.mock.calls.length;
    for (let round = 0; round < 10; round += 1) {
      rerender(<TerminalView sessionName="alpha" active focused={round % 2 === 0} />);
      act(() => { resizeObserverCallbacks.at(-1)?.([], {} as ResizeObserver); });
    }
    expect(attachmentResize).not.toHaveBeenCalled();
    expect(attachmentWrite).not.toHaveBeenCalled();
    expect(attachMock.mock.calls.length).toBe(attaches);
  });

  it("keeps xterm mounted and asks the authority for its grid when it becomes active again", () => {
    const { rerender } = render(<TerminalView sessionName="alpha" active />);
    const terminal = createdTerminals.at(-1)!;
    const fit = createdFitAddons.at(-1)!;
    const fitCallsBeforeNavigation = fit.fitCalls;

    rerender(<TerminalView sessionName="alpha" active={false} />);
    rerender(<TerminalView sessionName="alpha" active />);

    expect(createdTerminals).toHaveLength(1);
    expect(fit.fitCalls).toBe(fitCallsBeforeNavigation);
    expect(terminal.focus).toHaveBeenCalledTimes(2);
    expect(attachMock).toHaveBeenCalledTimes(2);
    expect(attachmentResize).toHaveBeenCalledTimes(2);
  });

  // Fault detected: Herdr terminals have the same session name on every computer
  // (one workspace id, ids derived from herdr's own), so Terminal window panes of
  // two computers shared one saved screen and showed each other's output.
  it("saves and restores a pane's screen under its own snapshot key, not the shared session name", async () => {
    const { AttachManager } = await vi.importActual<typeof import("@desktop/renderer/src/features/terminal/attach-manager")>(
      "@desktop/renderer/src/features/terminal/attach-manager",
    );
    const screens = new Map<string, string>();
    const socket = () => ({ connect() {}, sendInput() {}, sendBinary() {}, resize() {}, detach() {}, dispose() {} });
    const manager = (seen: string[]) => new AttachManager({ createSocket: (name) => { seen.push(name); return socket(); }, sharedBuffers: screens });
    const attached: string[] = [];
    const first = render(<TerminalView sessionName="tws_shared:tt_shared" snapshotKey="computer:primary|tws_shared:tt_shared" attachManager={manager(attached)} active />);
    first.unmount();
    expect([...screens.keys()]).toEqual(["computer:primary|tws_shared:tt_shared"]);
    render(<TerminalView sessionName="tws_shared:tt_shared" snapshotKey="computer:extra|tws_shared:tt_shared" attachManager={manager(attached)} active />);
    expect(screens.has("tws_shared:tt_shared")).toBe(false);
    // The socket still addresses the terminal by its session name.
    expect(attached).toEqual(["tws_shared:tt_shared", "tws_shared:tt_shared"]);
  });

  it("clears the ended banner before the next session emits state", () => {
    const { rerender } = render(<TerminalView sessionName="alpha" />);
    const alphaEvents = attachMock.mock.calls[0]?.[1] as ShellSocketEvents;
    act(() => {
      alphaEvents.onExit(7);
    });

    expect(screen.getByText("Session exited (code 7).")).toBeTruthy();

    rerender(<TerminalView sessionName="beta" />);

    expect(screen.queryByText("Session exited (code 7).")).toBeNull();
    expect(screen.getByText(/Connecting/)).toBeTruthy();
  });

  it("forwards terminal input without updating navigation state", () => {
    render(<TerminalView sessionName="alpha" />);
    const terminal = createdTerminals.at(-1)!;
    const navigationUpdates = vi.fn();
    const unsubscribe = useTabs.subscribe(navigationUpdates);
    act(() => terminal.dataCallback?.("pwd\r"));
    act(() => terminal.dataCallback?.("ls\r"));

    expect(attachmentWrite).toHaveBeenCalledWith("pwd\r");
    expect(attachmentWrite).toHaveBeenCalledWith("ls\r");
    expect(navigationUpdates).not.toHaveBeenCalled();
    unsubscribe();
  });

  it("forwards binary mouse reports to the active terminal attachment", () => {
    render(<TerminalView sessionName="alpha" />);
    const terminal = createdTerminals.at(-1)!;
    const mouseReport = "\u001b[<64;15;5M";

    act(() => terminal.binaryCallback?.(mouseReport));

    expect(attachmentWriteBinary).toHaveBeenCalledWith(mouseReport);
    expect(attachmentWrite).not.toHaveBeenCalled();
  });

  it("copies a valid OSC 52 payload without reading clipboard contents", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    render(<TerminalView sessionName="alpha" />);
    const terminal = createdTerminals.at(-1)!;

    expect(terminal.osc52Handler?.(`c;${btoa("zellij edge selection")}`)).toBe(true);

    await waitFor(() => expect(writeText).toHaveBeenCalledWith("zellij edge selection"));
  });

  it("never publishes Chat-bound input as a standalone Terminal tab", () => {
    render(<TerminalView sessionName="chat-shell" chatId="chat_selected" />);
    const terminal = createdTerminals.at(-1)!;
    const initialTabs = useTabs.getState().tabs;
    const navigationUpdates = vi.fn();
    const unsubscribe = useTabs.subscribe(navigationUpdates);

    act(() => terminal.dataCallback?.("pnpm test\r"));

    expect(attachmentWrite).toHaveBeenCalledWith("pnpm test\r");
    expect(useTabs.getState().tabs).toEqual(initialTabs);
    expect(navigationUpdates).not.toHaveBeenCalled();
    unsubscribe();
  });

  it("preserves the ended banner when re-activating an ended terminal", () => {
    const { rerender } = render(<TerminalView sessionName="alpha" active />);
    const alphaEvents = attachMock.mock.calls[0]?.[1] as ShellSocketEvents;
    act(() => {
      alphaEvents.onExit(7);
    });
    expect(screen.getByText("Session exited (code 7).")).toBeTruthy();

    rerender(<TerminalView sessionName="alpha" active={false} />);
    rerender(<TerminalView sessionName="alpha" active />);

    expect(screen.getByText("Session exited (code 7).")).toBeTruthy();
    expect(screen.queryByText(/Connecting/)).toBeNull();
    expect(attachMock).toHaveBeenCalledTimes(1);
  });

  it("claims its profile's keys from the main process while focused, so window arrangement keys reach pane focus", async () => {
    const invoke = vi.fn(async () => ({ ok: true }));
    vi.stubGlobal("operator", { invoke, on: vi.fn(() => () => undefined) });
    const get = vi.fn(async () => ({ preferences: { keyboard: { profile: "standard", overrides: {} } } }));
    useConnection.setState({ api: { get, put: vi.fn(), post: vi.fn() } as never });
    const { container, unmount } = render(<TerminalView sessionName="alpha" active />);
    const events = attachMock.mock.calls.at(-1)![1] as ShellSocketEvents;
    act(() => events.onState("attached"));
    await waitFor(() => expect(get).toHaveBeenCalled());
    const textarea = document.createElement("textarea");
    container.querySelector<HTMLElement>("[data-terminal-viewport] .xterm")!.append(textarea);
    const claimCalls = () => invoke.mock.calls.filter(([channel]) => channel === "shortcuts:set-terminal-claims") as unknown as
      Array<[string, { bindings: string[] }]>;

    act(() => textarea.focus());
    await waitFor(() => expect(claimCalls().at(-1)?.[1].bindings).toContain("Ctrl+Shift+Left"));
    expect(claimCalls().at(-1)![1].bindings).toContain("Ctrl+Shift+Enter");
    act(() => textarea.blur());
    expect(claimCalls().at(-1)![1].bindings).toEqual([]);
    act(() => textarea.focus());
    unmount();
    expect(claimCalls().at(-1)![1].bindings).toEqual([]);
  });

  // Spec 2706: every Terminal window pane stays live, and only the focused one takes the keyboard.
  // Fault detected (Greptile, #3569): clicking a pane's open Find field focused the pane, which pulled
  // the keyboard back to the terminal, so Find text went to the program.
  it("leaves the keyboard on its own control when its pane becomes focused", () => {
    const { container, rerender } = render(<TerminalView sessionName="alpha" active focused={false} />);
    const terminal = createdTerminals.at(-1)!;
    const field = document.createElement("input");
    container.querySelector("[data-terminal-surface]")!.appendChild(field);
    field.focus();
    rerender(<TerminalView sessionName="alpha" active focused />);
    expect(terminal.focus).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(field);
  });

  it("keeps a live pane unfocused until it becomes the focused pane", () => {
    const { rerender } = render(<TerminalView sessionName="alpha" active focused={false} />);
    const terminal = createdTerminals.at(-1)!;
    expect(attachMock).toHaveBeenCalledOnce();
    expect(terminal.focus).not.toHaveBeenCalled();
    rerender(<TerminalView sessionName="alpha" active focused />);
    expect(terminal.focus).toHaveBeenCalledOnce();
    expect(attachMock).toHaveBeenCalledOnce();
  });

  it("releases keyboard focus when a retained terminal becomes inactive", () => {
    const { rerender } = render(<TerminalView sessionName="alpha" active />);
    const terminal = createdTerminals.at(-1)!;

    expect(terminal.focus).toHaveBeenCalledOnce();
    expect(terminal.blur).not.toHaveBeenCalled();

    rerender(<TerminalView sessionName="alpha" active={false} />);

    expect(terminal.blur).toHaveBeenCalledOnce();

    rerender(<TerminalView sessionName="alpha" active />);

    expect(terminal.focus).toHaveBeenCalledTimes(2);
    expect(terminal.blur).toHaveBeenCalledOnce();
  });

  it("announces reconnecting, disconnected, and ended lifecycle states", () => {
    render(<TerminalView sessionName="alpha" />);
    const events = attachMock.mock.calls[0]?.[1] as ShellSocketEvents;

    act(() => events.onState("reconnecting"));
    expect(screen.getByRole("status").textContent).toContain("Reconnecting…");

    act(() => events.onState("connection-lost"));
    expect(screen.getByRole("status").textContent).toContain("Connection lost. Reconnecting…");

    act(() => events.onState("fatal"));
    expect(screen.getByRole("status").textContent).toContain("This session has ended on your computer.");
  });

  it("offers to continue locally when another device becomes the writer", () => {
    render(<TerminalView sessionName="alpha" />);
    const events = attachMock.mock.calls[0]?.[1] as ShellSocketEvents;

    act(() => events.onOwnershipChange?.("observer"));

    expect(screen.getByRole("status").textContent).toContain("Live on another device.");
    fireEvent.click(screen.getByRole("button", { name: "Continue here" }));
    expect(attachMock).toHaveBeenCalledTimes(2);

    const resumedEvents = attachMock.mock.calls[1]?.[1] as ShellSocketEvents;
    act(() => resumedEvents.onOwnershipChange?.("writer"));
    expect(screen.queryByText("Live on another device.")).toBeNull();
  });

  it("clears xterm before rendering an authoritative replacement snapshot", () => {
    render(<TerminalView sessionName="alpha" />);
    const terminal = createdTerminals.at(-1)!;
    const events = attachMock.mock.calls[0]?.[1] as ShellSocketEvents;

    act(() => events.onGap());

    expect(terminal.clear).toHaveBeenCalledOnce();
  });

  it("re-themes the right-hand shell without changing or following Desktop appearance", () => {
    render(<TerminalView sessionName="alpha" />);
    const terminal = createdTerminals.at(-1)!;
    expect(terminal.initialOptions.theme).toMatchObject({ background: "#0C0C0C" });

    act(() => {
      useAppearance.setState({ mode: "dark", themeId: "dracula" });
    });
    expect(terminal.options.theme).toMatchObject({ background: "#0C0C0C" });

    act(() => {
      useTerminalAppearance.setState({ themeId: "matrix" });
    });
    const colorProbe = document.createElement("div");
    colorProbe.style.backgroundColor = "#020A02";
    expect(terminal.options.theme).toMatchObject({ background: "#020A02", cursor: "#39FF6A" });
    expect(terminal.element?.style.backgroundColor).toBe(colorProbe.style.backgroundColor);
    expect(terminal.element?.querySelector<HTMLElement>(".xterm-viewport")?.style.backgroundColor)
      .toBe(colorProbe.style.backgroundColor);
  });

  it("recreates a switched session with the current Terminal theme", () => {
    const { rerender } = render(<TerminalView sessionName="alpha" />);

    act(() => {
      useTerminalAppearance.setState({ themeId: "powerlevel10k-pure" });
    });
    rerender(<TerminalView sessionName="beta" />);

    expect(createdTerminals).toHaveLength(2);
    expect(createdTerminals.at(-1)?.initialOptions.theme).toMatchObject({ background: "#1B1D1E" });
  });

  it("overrides xterm OSC activation and registers plain-text URL detection", () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    render(<TerminalView sessionName="alpha" />);
    const terminal = createdTerminals.at(-1)!;

    terminal.initialOptions.linkHandler?.activate(
      { button: 2 },
      "https://example.org/final-check",
    );

    expect(open).not.toHaveBeenCalled();
    expect(terminal.initialOptions.linkHandler).toBeDefined();
    expect(terminal.registeredProviders).toHaveLength(1);
  });

  it("intercepts primary and secondary link mouseup before xterm can activate it", () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    const { container } = render(<TerminalView sessionName={TERMINAL_REF_KEY} />);
    const terminal = createdTerminals.at(-1)!;
    const provider = terminal.registeredProviders[0] as {
      provideLinks: (
        line: number,
        callback: (links: Array<{ hover?: () => void }> | undefined) => void,
      ) => void;
    };
    let links: Array<{ hover?: () => void }> | undefined;
    provider.provideLinks(1, (provided) => {
      links = provided;
    });
    links?.[0]?.hover?.();

    const host = container.querySelector<HTMLElement>("[data-selectable]");
    expect(host).toBeTruthy();
    const primaryAllowed = fireEvent.mouseUp(host!, { button: 0 });
    const secondaryAllowed = fireEvent.mouseUp(host!, { button: 2 });

    expect(primaryAllowed).toBe(false);
    expect(secondaryAllowed).toBe(false);
    expect(open).toHaveBeenCalledOnce();
    expect(open).toHaveBeenCalledWith(
      "https://example.org/desktop-terminal",
      "_blank",
      "noopener,noreferrer",
    );
  });

  it.each([
    { label: "Command+C", metaKey: true, ctrlKey: false, shiftKey: false },
    { label: "Command+Shift+C", metaKey: true, ctrlKey: false, shiftKey: true },
    { label: "Ctrl+Shift+C", metaKey: false, ctrlKey: true, shiftKey: true },
  ])("copies the exact xterm selection once with $label", async ({ metaKey, ctrlKey, shiftKey }) => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    render(<TerminalView sessionName="alpha" />);
    const terminal = createdTerminals.at(-1)!;
    terminal.selection = "HTTP/1.1 401 Unauthorized\nλ-value: 👩🏽‍💻";
    const preventDefault = vi.fn();

    const handled = terminal.customKeyEventHandler?.({
      type: "keydown",
      key: "c",
      metaKey,
      ctrlKey,
      shiftKey,
      altKey: false,
      repeat: false,
      isComposing: false,
      preventDefault,
    } as unknown as KeyboardEvent);

    expect(handled).toBe(false);
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(writeText).toHaveBeenCalledOnce();
    expect(writeText).toHaveBeenCalledWith("HTTP/1.1 401 Unauthorized\nλ-value: 👩🏽‍💻");
    expect(attachmentWrite).not.toHaveBeenCalled();
  });

  it("leaves copy unhandled without a selection and ignores repeated shortcuts", () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    render(<TerminalView sessionName="alpha" />);
    const terminal = createdTerminals.at(-1)!;

    const withoutSelection = terminal.customKeyEventHandler?.({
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
    terminal.selection = "do not duplicate";
    const repeated = terminal.customKeyEventHandler?.({
      type: "keydown",
      key: "c",
      metaKey: true,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      repeat: true,
      isComposing: false,
      preventDefault: vi.fn(),
    } as unknown as KeyboardEvent);

    expect(withoutSelection).toBe(true);
    expect(repeated).toBe(true);
    expect(writeText).not.toHaveBeenCalled();
  });

  it("selects all terminal scrollback with Command+A", () => {
    render(<TerminalView sessionName="alpha" />);
    const terminal = createdTerminals.at(-1)!;
    const preventDefault = vi.fn();

    const handled = terminal.customKeyEventHandler?.({
      type: "keydown",
      key: "a",
      metaKey: true,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      repeat: false,
      isComposing: false,
      preventDefault,
    } as unknown as KeyboardEvent);

    expect(handled).toBe(false);
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(terminal.selectAll).toHaveBeenCalledOnce();
  });

  it("does not treat Meta+C as a macOS shortcut on non-Mac platforms", () => {
    Object.defineProperty(navigator, "platform", {
      configurable: true,
      value: "Linux x86_64",
    });
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    render(<TerminalView sessionName="alpha" />);
    const terminal = createdTerminals.at(-1)!;
    terminal.selection = "leave this selection alone";
    const preventDefault = vi.fn();

    const handled = terminal.customKeyEventHandler?.({
      type: "keydown",
      key: "c",
      metaKey: true,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      repeat: false,
      isComposing: false,
      preventDefault,
    } as unknown as KeyboardEvent);

    expect(handled).toBe(true);
    expect(preventDefault).not.toHaveBeenCalled();
    expect(writeText).not.toHaveBeenCalled();
  });

  it.each([
    { label: "Command+V", metaKey: true, ctrlKey: false, shiftKey: false },
    { label: "Ctrl+Shift+V", metaKey: false, ctrlKey: true, shiftKey: true },
  ])("pastes clipboard text once without Enter with $label", async ({ metaKey, ctrlKey, shiftKey }) => {
    const readText = vi.fn().mockResolvedValue("printf 'λ 👩🏽‍💻'");
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { readText },
    });
    render(<TerminalView sessionName="alpha" />);
    const terminal = createdTerminals.at(-1)!;
    const preventDefault = vi.fn();

    const handled = terminal.customKeyEventHandler?.({
      type: "keydown",
      key: "v",
      metaKey,
      ctrlKey,
      shiftKey,
      altKey: false,
      repeat: false,
      isComposing: false,
      preventDefault,
    } as unknown as KeyboardEvent);

    expect(handled).toBe(false);
    expect(preventDefault).toHaveBeenCalledOnce();
    await waitFor(() => expect(terminal.paste).toHaveBeenCalledWith("printf 'λ 👩🏽‍💻'"));
    expect(readText).toHaveBeenCalledOnce();
    expect(terminal.paste).toHaveBeenCalledOnce();
    expect(attachmentWrite).toHaveBeenCalledOnce();
    expect(attachmentWrite).toHaveBeenCalledWith("printf 'λ 👩🏽‍💻'");
    expect(attachmentWrite.mock.calls[0]?.[0]).not.toMatch(/[\r\n]$/);
  });

  it("writes a pasted image beside a local terminal without a cloud gateway", async () => {
    const invoke = vi.fn(async () => ({ ok: true, path: "/Users/neo/.matrix-paste/evidence.png" }));
    const previous = window.operator;
    window.operator = { invoke, on: () => () => undefined } as typeof window.operator;
    try {
      const { container } = render(<TerminalView sessionName="local:t7" />);
      fireEvent.paste(container.querySelector("[data-terminal-viewport]")!, {
        clipboardData: { files: [new File(["image"], "evidence.png", { type: "image/png" })] },
      });
      await waitFor(() => expect(invoke).toHaveBeenCalledWith("local-terminal:put", {
        id: "t7", name: "evidence.png", dataBase64: "aW1hZ2U=",
      }));
      await waitFor(() => expect(attachmentWrite).toHaveBeenCalledWith(
        "\x1b[200~/Users/neo/.matrix-paste/evidence.png\x1b[201~"));
    } finally { window.operator = previous; }
  });

  it("keeps a pending local paste when only the cloud API changes", async () => {
    const upload = deferred<{ ok: true; path: string }>();
    const invoke = vi.fn(() => upload.promise);
    const previous = window.operator;
    window.operator = { invoke, on: () => () => undefined };
    try {
      const { container } = render(<TerminalView sessionName="local:t7" />);
      fireEvent.paste(container.querySelector("[data-terminal-viewport]")!, { clipboardData: { files: [new File(["image"], "evidence.png", { type: "image/png" })] } });
      await waitFor(() => expect(invoke).toHaveBeenCalled());
      act(() => useConnection.setState({ api: { post: vi.fn() } as never }));
      await act(async () => { upload.resolve({ ok: true, path: "/Users/neo/evidence.png" }); });
      await waitFor(() => expect(attachmentWrite).toHaveBeenCalledWith("\x1b[200~/Users/neo/evidence.png\x1b[201~"));
    } finally { window.operator = previous; }
  });

  it("explains the local 8 MB limit before encoding or invoking file IPC", async () => {
    const invoke = vi.fn();
    const previous = window.operator;
    window.operator = { invoke, on: () => () => undefined };
    try {
      const { container } = render(<TerminalView sessionName="local:t7" />);
      fireEvent.paste(container.querySelector("[data-terminal-viewport]")!, { clipboardData: {
        files: [new File([new Uint8Array(9 * 1024 * 1024)], "large.png", { type: "image/png" })],
      } });
      await screen.findByText("Images are limited to 8 MB.");
      expect(invoke).not.toHaveBeenCalled();
      expect(attachmentWrite).not.toHaveBeenCalled();
    } finally { window.operator = previous; }
  });

  it("keeps rich image paste precedence for Command+V", async () => {
    const blob = new Blob(["image"], { type: "image/png" });
    const readText = vi.fn().mockResolvedValue("text fallback");
    const read = vi.fn().mockResolvedValue([{
      types: ["image/png"],
      getType: vi.fn().mockResolvedValue(blob),
    }]);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { read, readText },
    });
    const post = vi.fn(async () => ({
      assets: [{ terminalPath: "/home/matrix/home/data/terminal-paste/clipboard.png" }],
    }));
    useConnection.setState({ api: { post } as never });
    render(<TerminalView sessionName={TERMINAL_REF_KEY} />);
    const terminal = createdTerminals.at(-1)!;

    terminal.customKeyEventHandler?.({
      type: "keydown",
      key: "v",
      metaKey: true,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      repeat: false,
      isComposing: false,
      preventDefault: vi.fn(),
    } as unknown as KeyboardEvent);

    await waitFor(() => expect(attachmentWrite).toHaveBeenCalledWith(
      "\x1b[200~/home/matrix/home/data/terminal-paste/clipboard.png\x1b[201~",
    ));
    expect(read).toHaveBeenCalledOnce();
    expect(readText).not.toHaveBeenCalled();
    expect(terminal.paste).not.toHaveBeenCalled();
    expect(post).toHaveBeenCalledWith(
      `/api/terminal/workspaces/tws_${"a".repeat(32)}/tabs/tt_${"b".repeat(32)}/paste-assets`,
      { assets: [{ name: "clipboard-image", mimeType: "image/png", dataBase64: "aW1hZ2U=" }] },
      { timeoutMs: 30_000 },
    );
  });

  it("keeps clipboard shortcuts pane-local when multiple terminals exist", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    render(
      <>
        <TerminalView sessionName="alpha" active={false} />
        <TerminalView sessionName="beta" />
      </>,
    );
    const first = createdTerminals[0]!;
    const focused = createdTerminals[1]!;
    first.selection = "wrong pane";
    focused.selection = "focused pane";

    focused.customKeyEventHandler?.({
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

    expect(writeText).toHaveBeenCalledOnce();
    expect(writeText).toHaveBeenCalledWith("focused pane");
  });

  it("keeps denied copy selected and exposes only generic feedback", async () => {
    const selection = "token=clipboard-secret /Users/operator/private.txt session-alpha";
    const rawFailure = "OpenAI clipboard provider rejected private.txt";
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: vi.fn().mockRejectedValue(new Error(rawFailure)) },
    });
    Object.defineProperty(document, "execCommand", {
      configurable: true,
      value: vi.fn(() => false),
    });
    render(<TerminalView sessionName="alpha" />);
    const terminal = createdTerminals.at(-1)!;
    terminal.selection = selection;

    terminal.customKeyEventHandler?.({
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
    expect(terminal.selection).toBe(selection);
    expect(document.body.textContent).not.toContain(selection);
    const diagnostics = JSON.stringify(warn.mock.calls);
    expect(diagnostics).not.toContain(selection);
    expect(diagnostics).not.toContain(rawFailure);
    expect(diagnostics).not.toContain("OpenAI");
    expect(diagnostics).not.toContain("private.txt");
    expect(diagnostics).not.toContain("session-alpha");
  });

  it("cancels a delayed clipboard paste when its initiating session is replaced", async () => {
    const pendingRead = deferred<string>();
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { readText: vi.fn(() => pendingRead.promise) },
    });
    const { rerender } = render(<TerminalView sessionName="alpha" />);
    const initiatingTerminal = createdTerminals.at(-1)!;

    initiatingTerminal.customKeyEventHandler?.({
      type: "keydown",
      key: "v",
      metaKey: true,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      repeat: false,
      isComposing: false,
      preventDefault: vi.fn(),
    } as unknown as KeyboardEvent);
    rerender(<TerminalView sessionName="beta" />);
    pendingRead.resolve("must not reach beta");
    await act(async () => pendingRead.promise);

    expect(attachmentWrite).not.toHaveBeenCalledWith("must not reach beta");
  });

  it("does not cancel an in-flight paste when the user copies", async () => {
    const pendingRead = deferred<string>();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { readText: vi.fn(() => pendingRead.promise), writeText },
    });
    render(<TerminalView sessionName="alpha" />);
    const terminal = createdTerminals.at(-1)!;
    terminal.selection = "copy while pasting";
    const shortcut = (key: "c" | "v") => terminal.customKeyEventHandler?.({
      type: "keydown",
      key,
      metaKey: true,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      repeat: false,
      isComposing: false,
      preventDefault: vi.fn(),
    } as unknown as KeyboardEvent);

    shortcut("v");
    shortcut("c");
    pendingRead.resolve("paste survives copy");
    await act(async () => pendingRead.promise);

    expect(writeText).toHaveBeenCalledWith("copy while pasting");
    expect(attachmentWrite).toHaveBeenCalledWith("paste survives copy");
  });

  it("shows an older paste failure after a newer copy succeeds", async () => {
    const pendingUpload = deferred<{ assets: Array<{ terminalPath: string }> }>();
    const post = vi.fn(() => pendingUpload.promise);
    const writeText = vi.fn().mockResolvedValue(undefined);
    useConnection.setState({ api: { post } as never });
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    const { container } = render(<TerminalView sessionName={TERMINAL_REF_KEY} />);
    const host = container.querySelector("[data-terminal-viewport]") as HTMLElement;
    const terminal = createdTerminals.at(-1)!;
    terminal.selection = "copy while upload is pending";

    fireEvent.paste(host, {
      clipboardData: { files: [new File(["png"], "failed.png", { type: "image/png" })] },
    });
    await waitFor(() => expect(post).toHaveBeenCalledOnce());

    terminal.customKeyEventHandler?.({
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
    await waitFor(() => expect(writeText).toHaveBeenCalledOnce());

    pendingUpload.resolve({ assets: [{ terminalPath: "invalid" }] });
    expect(await screen.findByText("Image paste failed. Try again.")).toBeTruthy();
  });

  it("keeps a newer copy failure visible when an older paste completes", async () => {
    const pendingRead = deferred<string>();
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        readText: vi.fn(() => pendingRead.promise),
        writeText: vi.fn().mockRejectedValue(new DOMException("denied", "NotAllowedError")),
      },
    });
    Object.defineProperty(document, "execCommand", {
      configurable: true,
      value: vi.fn(() => false),
    });
    render(<TerminalView sessionName="alpha" />);
    const terminal = createdTerminals.at(-1)!;
    terminal.selection = "copy failure remains visible";
    const shortcut = (key: "c" | "v") => terminal.customKeyEventHandler?.({
      type: "keydown",
      key,
      metaKey: true,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      repeat: false,
      isComposing: false,
      preventDefault: vi.fn(),
    } as unknown as KeyboardEvent);

    shortcut("v");
    shortcut("c");
    expect(await screen.findByText("Clipboard copy failed. Try again.")).toBeTruthy();

    pendingRead.resolve("paste still completes");
    await act(async () => pendingRead.promise);

    expect(attachmentWrite).toHaveBeenCalledWith("paste still completes");
    expect(screen.getByText("Clipboard copy failed. Try again.")).toBeTruthy();
  });

  it("clears an older copy failure when a newer paste succeeds", async () => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        readText: vi.fn().mockResolvedValue("newer paste recovered"),
        writeText: vi.fn().mockRejectedValue(new DOMException("denied", "NotAllowedError")),
      },
    });
    Object.defineProperty(document, "execCommand", {
      configurable: true,
      value: vi.fn(() => false),
    });
    render(<TerminalView sessionName="alpha" />);
    const terminal = createdTerminals.at(-1)!;
    terminal.selection = "older copy failure";
    const shortcut = (key: "c" | "v") => terminal.customKeyEventHandler?.({
      type: "keydown",
      key,
      metaKey: true,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      repeat: false,
      isComposing: false,
      preventDefault: vi.fn(),
    } as unknown as KeyboardEvent);

    shortcut("c");
    expect(await screen.findByText("Clipboard copy failed. Try again.")).toBeTruthy();

    shortcut("v");
    await waitFor(() => expect(attachmentWrite).toHaveBeenCalledWith("newer paste recovered"));
    await waitFor(() => expect(screen.queryByText("Clipboard copy failed. Try again.")).toBeNull());
  });

  it("shows a newer paste failure instead of an older copy failure", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        readText: vi.fn().mockRejectedValue(new DOMException("denied", "NotAllowedError")),
        writeText: vi.fn().mockRejectedValue(new DOMException("denied", "NotAllowedError")),
      },
    });
    Object.defineProperty(document, "execCommand", {
      configurable: true,
      value: vi.fn(() => false),
    });
    render(<TerminalView sessionName="alpha" />);
    const terminal = createdTerminals.at(-1)!;
    terminal.selection = "older copy failure";
    const shortcut = (key: "c" | "v") => terminal.customKeyEventHandler?.({
      type: "keydown",
      key,
      metaKey: true,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      repeat: false,
      isComposing: false,
      preventDefault: vi.fn(),
    } as unknown as KeyboardEvent);

    shortcut("c");
    expect(await screen.findByText("Clipboard copy failed. Try again.")).toBeTruthy();

    shortcut("v");
    expect(await screen.findByText("Clipboard paste failed. Try again.")).toBeTruthy();
    expect(screen.queryByText("Clipboard copy failed. Try again.")).toBeNull();
  });

  it("cancels delayed clipboard work on unmount and retries exactly once after denial", async () => {
    const unmountedRead = deferred<string>();
    const readText = vi.fn()
      .mockImplementationOnce(() => unmountedRead.promise)
      .mockRejectedValueOnce(new DOMException("denied", "NotAllowedError"))
      .mockResolvedValueOnce("retry payload");
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { readText },
    });
    const first = render(<TerminalView sessionName="alpha" />);
    createdTerminals.at(-1)!.customKeyEventHandler?.({
      type: "keydown",
      key: "v",
      metaKey: true,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      repeat: false,
      isComposing: false,
      preventDefault: vi.fn(),
    } as unknown as KeyboardEvent);
    await waitFor(() => expect(readText).toHaveBeenCalledOnce());
    first.unmount();
    unmountedRead.resolve("after unmount");
    await act(async () => unmountedRead.promise);
    expect(attachmentWrite).not.toHaveBeenCalledWith("after unmount");

    render(<TerminalView sessionName="beta" />);
    const retryTerminal = createdTerminals.at(-1)!;
    const paste = () => retryTerminal.customKeyEventHandler?.({
      type: "keydown",
      key: "v",
      metaKey: true,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      repeat: false,
      isComposing: false,
      preventDefault: vi.fn(),
    } as unknown as KeyboardEvent);
    paste();
    expect(await screen.findByText("Clipboard paste failed. Try again.")).toBeTruthy();
    attachmentWrite.mockClear();
    paste();
    await waitFor(() => expect(attachmentWrite).toHaveBeenCalledWith("retry payload"));
    expect(attachmentWrite).toHaveBeenCalledTimes(1);
  });

  it("opens terminal actions on right click and copies the xterm selection", () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    const { container } = render(<TerminalView sessionName={TERMINAL_REF_KEY} />);
    const terminal = createdTerminals.at(-1)!;
    terminal.selection = "content-type: application/json";
    const host = container.querySelector<HTMLElement>("[data-terminal-viewport]")!;

    expect(fireEvent.contextMenu(host, { clientX: 120, clientY: 80 })).toBe(false);
    expect(screen.getByRole("menu", { name: "Terminal actions" })).toBeTruthy();

    fireEvent.click(screen.getByRole("menuitem", { name: "Copy" }));

    expect(writeText).toHaveBeenCalledWith("content-type: application/json");
  });

  it("captures the immutable multiline selection before an inner xterm context listener", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    const { container } = render(<TerminalView sessionName="alpha" />);
    const terminal = createdTerminals.at(-1)!;
    const root = terminal.element!;
    terminal.selection = "first row\nλ second row 👩🏽‍💻";
    terminal.focus.mockClear();
    root.addEventListener("contextmenu", () => {
      terminal.selection = "hovered";
    });

    expect(terminal.initialOptions.rightClickSelectsWord).toBe(false);
    expect(terminal.initialOptions.macOptionClickForcesSelection).toBe(true);
    expect(fireEvent.contextMenu(root, { clientX: 120, clientY: 80 })).toBe(false);
    const copy = screen.getByRole("menuitem", { name: "Copy" }) as HTMLButtonElement;
    expect(copy.disabled).toBe(false);
    fireEvent.click(copy);

    expect(writeText).toHaveBeenCalledOnce();
    expect(writeText).toHaveBeenCalledWith("first row\nλ second row 👩🏽‍💻");
    expect(terminal.selection).toBe("first row\nλ second row 👩🏽‍💻");
    await waitFor(() => expect(terminal.focus).toHaveBeenCalledOnce());
    expect(container.querySelector("[role=menu]")).toBeNull();
  });

  it("converts drags into forced selections while a TUI has mouse reporting enabled", () => {
    render(<TerminalView sessionName="alpha" />);
    const terminal = createdTerminals.at(-1)!;
    const root = terminal.element!;
    terminal.modes.mouseTrackingMode = "any";
    const delivered: MouseEvent[] = [];
    for (const type of ["mousedown", "mousemove", "mouseup"] as const) {
      root.addEventListener(type, (event) => {
        if ((event as MouseEvent & { _xtermScaleCorrected?: boolean })._xtermScaleCorrected) {
          delivered.push(event);
        }
      });
    }

    fireEvent.mouseDown(root, { button: 0, buttons: 1, clientX: 20, clientY: 20 });
    expect(delivered).toEqual([]);
    fireEvent.mouseMove(root, { button: 0, buttons: 1, clientX: 40, clientY: 30 });
    fireEvent.mouseUp(root, { button: 0, buttons: 0, clientX: 50, clientY: 30 });

    expect(delivered.map((event) => event.type)).toEqual(["mousedown", "mousemove", "mouseup"]);
    expect(delivered.every((event) => event.altKey && !event.shiftKey)).toBe(true);
  });

  it("copies the last confirmed mouse selection across a transient empty xterm read", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    const { container } = render(<TerminalView sessionName="alpha" />);
    const terminal = createdTerminals.at(-1)!;
    const confirmedSelection = "first row\nλ second row 👩🏽‍💻";
    terminal.selection = confirmedSelection;
    terminal.selectionChangeCallback?.();
    terminal.selection = "";

    const preventDefault = vi.fn();
    let handled: boolean | undefined;
    await act(async () => {
      handled = terminal.customKeyEventHandler?.({
        type: "keydown",
        key: "c",
        metaKey: true,
        ctrlKey: false,
        shiftKey: false,
        altKey: false,
        repeat: false,
        isComposing: false,
        preventDefault,
      } as unknown as KeyboardEvent);
      await Promise.resolve();
    });
    expect(handled).toBe(false);
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(writeText).toHaveBeenLastCalledWith(confirmedSelection);

    writeText.mockClear();
    const host = container.querySelector<HTMLElement>("[data-terminal-viewport]")!;
    fireEvent.contextMenu(host, { clientX: 120, clientY: 80 });
    const copy = screen.getByRole("menuitem", { name: "Copy" }) as HTMLButtonElement;
    expect(copy.disabled).toBe(false);
    await act(async () => {
      fireEvent.click(copy);
      await Promise.resolve();
    });
    expect(writeText).toHaveBeenCalledWith(confirmedSelection);

    writeText.mockClear();
    fireEvent.mouseDown(terminal.element!, { button: 0, buttons: 1 });
    const afterDeliberateClear = terminal.customKeyEventHandler?.({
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
    expect(afterDeliberateClear).toBe(true);
    expect(writeText).not.toHaveBeenCalled();
  });

  it("copies a visible DOM selection owned by this terminal when xterm is empty or stale", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    const { container } = render(<TerminalView sessionName="alpha" visualScale={0.75} />);
    const terminal = createdTerminals.at(-1)!;
    const root = terminal.element!;
    const visibleText = document.createElement("span");
    visibleText.textContent = "PASTE-TARGET-ONLY";
    root.append(visibleText);
    const range = document.createRange();
    range.selectNodeContents(visibleText);
    const domSelection = window.getSelection()!;
    domSelection.removeAllRanges();
    domSelection.addRange(range);
    terminal.selection = "";

    const preventDefault = vi.fn();
    let handled: boolean | undefined;
    await act(async () => {
      handled = terminal.customKeyEventHandler?.({
        type: "keydown",
        key: "c",
        metaKey: true,
        ctrlKey: false,
        shiftKey: false,
        altKey: false,
        repeat: false,
        isComposing: false,
        preventDefault,
      } as unknown as KeyboardEvent);
      await Promise.resolve();
    });
    expect(handled).toBe(false);
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(writeText).toHaveBeenLastCalledWith("PASTE-TARGET-ONLY");

    writeText.mockClear();
    terminal.selection = "stale xterm selection";
    const host = container.querySelector<HTMLElement>("[data-terminal-viewport]")!;
    fireEvent.contextMenu(host, { clientX: 120, clientY: 80 });
    const copy = screen.getByRole("menuitem", { name: "Copy" }) as HTMLButtonElement;
    expect(copy.disabled).toBe(false);
    await act(async () => {
      fireEvent.click(copy);
      await Promise.resolve();
    });
    expect(writeText).toHaveBeenCalledWith("PASTE-TARGET-ONLY");

    writeText.mockClear();
    const accessibilityTree = document.createElement("div");
    accessibilityTree.className = "xterm-accessibility-tree";
    const accessibilityText = document.createElement("span");
    accessibilityText.textContent = "visual row text";
    accessibilityTree.append(accessibilityText);
    root.append(accessibilityTree);
    const accessibilityRange = document.createRange();
    accessibilityRange.selectNodeContents(accessibilityText);
    domSelection.removeAllRanges();
    domSelection.addRange(accessibilityRange);
    terminal.selection = "current xterm selection";
    act(() => terminal.selectionChangeCallback?.());
    terminal.customKeyEventHandler?.({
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
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("current xterm selection"));

    writeText.mockClear();
    const foreignText = document.createElement("span");
    foreignText.textContent = "OTHER-PANE";
    document.body.append(foreignText);
    const foreignRange = document.createRange();
    foreignRange.selectNodeContents(foreignText);
    domSelection.removeAllRanges();
    domSelection.addRange(foreignRange);
    document.dispatchEvent(new Event("selectionchange"));
    const foreignSelectionHandled = terminal.customKeyEventHandler?.({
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
    expect(foreignSelectionHandled).toBe(true);
    expect(writeText).not.toHaveBeenCalled();
  });

  it("shields a completed selection from passive and secondary TUI mouse reports", () => {
    render(<TerminalView sessionName="alpha" />);
    const terminal = createdTerminals.at(-1)!;
    const root = terminal.element!;
    const reports: string[] = [];
    for (const type of ["mousemove", "mousedown", "mouseup"] as const) {
      root.addEventListener(type, () => {
        reports.push(type);
        terminal.selection = "";
      });
    }
    terminal.selection = "first row\nλ second row 👩🏽‍💻";

    for (let index = 0; index < 20; index += 1) {
      fireEvent.mouseMove(root, { button: 0, buttons: 0 });
    }
    fireEvent.mouseDown(root, { button: 2, buttons: 2 });
    fireEvent.mouseUp(root, { button: 2, buttons: 0 });

    expect(reports).toEqual([]);
    expect(terminal.selection).toBe("first row\nλ second row 👩🏽‍💻");

    fireEvent.mouseDown(root, { button: 0, buttons: 1 });
    expect(reports).toEqual(["mousedown"]);
    expect(terminal.selection).toBe("");

    fireEvent.mouseMove(root, { button: 0, buttons: 0 });
    expect(reports).toEqual(["mousedown", "mousemove"]);
  });

  it.each([0.5, 1, 2])(
    "maps xterm cell events through native Canvas scale %s while keeping context menus in screen space",
    (visualScale) => {
      const { container } = render(
        <TerminalView sessionName="alpha" visualScale={visualScale} />,
      );
      const terminal = createdTerminals.at(-1)!;
      const root = terminal.element!;
      const host = container.querySelector<HTMLElement>("[data-terminal-viewport]")!;
      vi.spyOn(root, "getBoundingClientRect").mockReturnValue({
        left: 100,
        top: 50,
        right: 500,
        bottom: 350,
        width: 400,
        height: 300,
        x: 100,
        y: 50,
        toJSON: () => ({}),
      });
      const xtermCoordinates: Array<[number, number]> = [];
      root.addEventListener("mousedown", (event) => {
        xtermCoordinates.push([event.clientX, event.clientY]);
        event.preventDefault();
      });

      const original = new MouseEvent("mousedown", {
        bubbles: true, cancelable: true,
        button: 0,
        buttons: 1,
        clientX: 100 + 36 * visualScale,
        clientY: 50 + 24 * visualScale,
      });
      fireEvent(root, original);
      expect(original.defaultPrevented).toBe(true);

      expect(xtermCoordinates).toEqual([[136, 74]]);

      fireEvent.contextMenu(root, { clientX: 320, clientY: 210 });
      const menu = screen.getByRole("menu", { name: "Terminal actions" });
      expect(menu.style.left).toBe("320px");
      expect(menu.style.top).toBe("210px");
      expect(host.contains(root)).toBe(true);
    },
  );

  it("keeps correcting a scaled selection drag outside Electron Desktop", () => {
    const { container } = render(<TerminalView sessionName="alpha" visualScale={0.5} />);
    const terminal = createdTerminals.at(-1)!;
    const root = terminal.element!;
    const host = container.querySelector<HTMLElement>("[data-terminal-viewport]")!;
    vi.spyOn(root, "getBoundingClientRect").mockReturnValue({
      left: 100,
      top: 50,
      right: 500,
      bottom: 350,
      width: 400,
      height: 300,
      x: 100,
      y: 50,
      toJSON: () => ({}),
    });
    const delivered: Array<[string, number, number]> = [];
    const record = (event: MouseEvent) => {
      if ((event as MouseEvent & { _xtermScaleCorrected?: boolean })._xtermScaleCorrected) {
        delivered.push([event.type, event.clientX, event.clientY]);
      }
    };
    document.addEventListener("mousemove", record);
    document.addEventListener("mouseup", record);

    fireEvent.mouseDown(root, {
      button: 0,
      buttons: 1,
      clientX: 118,
      clientY: 62,
    });
    const outsideMove = new MouseEvent("mousemove", {
      bubbles: true,
      cancelable: true,
      button: 0,
      buttons: 1,
      clientX: 140,
      clientY: 20,
    });
    fireEvent(document.body, outsideMove);
    const outsideUp = new MouseEvent("mouseup", {
      bubbles: true,
      cancelable: true,
      button: 0,
      buttons: 0,
      clientX: 140,
      clientY: 20,
    });
    fireEvent(document.body, outsideUp);

    expect(delivered).toEqual([
      ["mousemove", 100, -10],
      ["mouseup", 100, -10],
    ]);
    expect(outsideMove.defaultPrevented).toBe(true);
    expect(outsideUp.defaultPrevented).toBe(true);
    expect(host.contains(root)).toBe(true);
    document.removeEventListener("mousemove", record);
    document.removeEventListener("mouseup", record);
  });

  it("updates native Canvas scale without recreating xterm", () => {
    const { rerender } = render(<TerminalView sessionName="alpha" visualScale={0.5} />);
    const terminal = createdTerminals.at(-1)!;

    rerender(<TerminalView sessionName="alpha" visualScale={1} />);
    rerender(<TerminalView sessionName="alpha" visualScale={2} />);

    expect(createdTerminals).toHaveLength(1);
    expect(createdTerminals[0]).toBe(terminal);
  });

  it.each([0.5, 1])("pastes from the right-click menu at presentation scale %s without submitting", async (visualScale) => {
    const payload = "λ pasted 👩🏽‍💻";
    const readText = vi.fn().mockResolvedValue(payload);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { readText } });
    const { container } = render(<TerminalView sessionName="alpha" visualScale={visualScale} />);
    const terminal = createdTerminals.at(-1)!;
    fireEvent.contextMenu(container.querySelector("[data-terminal-viewport]")!, { clientX: 120, clientY: 80 });
    fireEvent.click(screen.getByRole("menuitem", { name: "Paste" }));
    await waitFor(() => expect(terminal.paste).toHaveBeenCalledWith(payload));
    expect(readText).toHaveBeenCalledOnce();
    expect(attachmentWrite.mock.calls).toEqual([[payload]]);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("reports denied menu paste safely and retries once", async () => {
    const readText = vi.fn().mockRejectedValueOnce(new DOMException("private provider token", "NotAllowedError"))
      .mockResolvedValueOnce("retry");
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { readText } });
    const { container } = render(<TerminalView sessionName="alpha" />);
    const paste = () => {
      fireEvent.contextMenu(container.querySelector("[data-terminal-viewport]")!, { clientX: 120, clientY: 80 });
      fireEvent.click(screen.getByRole("menuitem", { name: "Paste" }));
    };
    paste();
    expect(await screen.findByText("Clipboard paste failed. Try again.")).toBeTruthy();
    expect(document.body.textContent).not.toContain("private provider token");
    expect(attachmentWrite).not.toHaveBeenCalled();
    paste();
    await waitFor(() => expect(attachmentWrite.mock.calls).toEqual([["retry"]]));
    expect(readText).toHaveBeenCalledTimes(2);
  });

  it("opens terminal actions without a selection and can select the buffer", async () => {
    const { container } = render(<TerminalView sessionName="alpha" />);
    const terminal = createdTerminals.at(-1)!;
    const host = container.querySelector<HTMLElement>("[data-terminal-viewport]")!;
    terminal.focus.mockClear();

    expect(fireEvent.contextMenu(host, { clientX: 120, clientY: 80 })).toBe(false);
    expect((screen.getByRole("menuitem", { name: "Copy" }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getByRole("menuitem", { name: "Select All" }));

    expect(terminal.selectAll).toHaveBeenCalledOnce();
    await waitFor(() => expect(terminal.focus).toHaveBeenCalledOnce());
  });

  it("selects xterm scrollback with Command+A and preserves Copy parity", () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    const { container } = render(<TerminalView sessionName="alpha" />);
    const terminal = createdTerminals.at(-1)!;
    const selectedScrollback = "old scrollback row\nvisible λ row 👩🏽‍💻";
    terminal.selectAll.mockImplementation(() => {
      terminal.selection = selectedScrollback;
    });
    const preventDefault = vi.fn();

    const handled = terminal.customKeyEventHandler?.({
      type: "keydown",
      key: "a",
      metaKey: true,
      ctrlKey: false,
      shiftKey: false,
      altKey: false,
      repeat: false,
      isComposing: false,
      preventDefault,
    } as unknown as KeyboardEvent);

    expect(handled).toBe(false);
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(terminal.selectAll).toHaveBeenCalledOnce();
    fireEvent.mouseMove(terminal.element!, { button: 0, buttons: 0 });
    expect(terminal.selection).toBe(selectedScrollback);

    terminal.customKeyEventHandler?.({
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
    const host = container.querySelector<HTMLElement>("[data-terminal-viewport]")!;
    fireEvent.contextMenu(host, { clientX: 120, clientY: 80 });
    fireEvent.click(screen.getByRole("menuitem", { name: "Copy" }));

    expect(writeText).toHaveBeenCalledTimes(2);
    expect(writeText.mock.calls).toEqual([[selectedScrollback], [selectedScrollback]]);
  });

  it("quotes local paste paths and rejects control characters", () => {
    expect(bracketTerminalPaths(["/Users/neo/a b.png", "/Users/neo/quote'file.png", "/Users/neo/$(touch nope).png", "/tmp/bad\nname"], "local"))
      .toBe("\x1b[200~'/Users/neo/a b.png' '/Users/neo/quote'\\''file.png' '/Users/neo/$(touch nope).png'\x1b[201~");
  });

  it("filters terminal files to supported image formats and strips nested paste markers", () => {
    const png = new File(["png"], "screen.png", { type: "image/png" });
    const extensionFallback = new File(["jpeg"], "photo.JPG", { type: "" });
    const text = new File(["text"], "notes.txt", { type: "text/plain" });
    expect(terminalPasteFiles({ files: [png, extensionFallback, text] } as unknown as DataTransfer)).toEqual([
      { file: png, mimeType: "image/png" },
      { file: extensionFallback, mimeType: "image/jpeg" },
    ]);
    expect(bracketTerminalPaths(["/home/matrix/home/a\u001b[200~.png\u001b[201~"])).toBe(
      "\u001b[200~/home/matrix/home/a.png\u001b[201~",
    );
  });

  it("pastes uploaded images into the active terminal once, in order, without Enter", async () => {
    const paths = [
      "/home/matrix/home/projects/.matrix-terminal-pastes/first.png",
      "/home/matrix/home/projects/.matrix-terminal-pastes/second.png",
    ];
    let resolveFirst!: (value: { assets: Array<{ terminalPath: string }> }) => void;
    let resolveSecond!: (value: { assets: Array<{ terminalPath: string }> }) => void;
    const firstUpload = new Promise<{ assets: Array<{ terminalPath: string }> }>((resolve) => { resolveFirst = resolve; });
    const secondUpload = new Promise<{ assets: Array<{ terminalPath: string }> }>((resolve) => { resolveSecond = resolve; });
    const post = vi.fn()
      .mockReturnValueOnce(firstUpload)
      .mockReturnValueOnce(secondUpload);
    useConnection.setState({ api: { post } as never });
    const { container } = render(<TerminalView sessionName={TERMINAL_REF_KEY} />);
    const host = container.querySelector("[data-terminal-viewport]") as HTMLElement;
    const first = new File(["first"], "first.png", { type: "image/png" });
    const second = new File(["second"], "second.png", { type: "image/png" });

    fireEvent.paste(host, { clipboardData: { files: [first, second] } });

    // Multiple clipboard images start together, while Promise.all preserves
    // their original clipboard order even when the second upload settles first.
    await waitFor(() => expect(post).toHaveBeenCalledTimes(2));
    resolveSecond({ assets: [{ terminalPath: paths[1]! }] });
    resolveFirst({ assets: [{ terminalPath: paths[0]! }] });
    expect(post).toHaveBeenNthCalledWith(
      1,
      `/api/terminal/workspaces/tws_${"a".repeat(32)}/tabs/tt_${"b".repeat(32)}/paste-assets`,
      { assets: [{ name: "first.png", mimeType: "image/png", dataBase64: "Zmlyc3Q=" }] },
      { timeoutMs: 30_000 },
    );
    await waitFor(() => expect(attachmentWrite).toHaveBeenCalledWith(
      `\u001b[200~${paths.join(" ")}\u001b[201~`,
    ));
    expect(attachmentWrite).toHaveBeenCalledTimes(1);
    expect(attachmentWrite.mock.calls[0]?.[0]).not.toMatch(/\r|\n/);
  });

  it("supports drop but leaves unsupported and inactive terminal paste untouched", async () => {
    const post = vi.fn(async () => ({ assets: [{ terminalPath: "/home/matrix/home/projects/drop.webp" }] }));
    useConnection.setState({ api: { post } as never });
    const { container, rerender } = render(<TerminalView sessionName={TERMINAL_REF_KEY} />);
    const host = container.querySelector("[data-terminal-viewport]") as HTMLElement;
    const unsupported = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(unsupported, "clipboardData", {
      value: { files: [new File(["text"], "notes.txt", { type: "text/plain" })] },
    });
    host.dispatchEvent(unsupported);
    expect(unsupported.defaultPrevented).toBe(false);
    expect(post).not.toHaveBeenCalled();

    fireEvent.drop(host, {
      dataTransfer: { files: [new File(["webp"], "drop.webp", { type: "image/webp" })] },
    });
    await waitFor(() => expect(attachmentWrite).toHaveBeenCalledTimes(1));

    rerender(<TerminalView sessionName={TERMINAL_REF_KEY} active={false} />);
    const inactivePaste = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(inactivePaste, "clipboardData", {
      value: { files: [new File(["png"], "inactive.png", { type: "image/png" })] },
    });
    host.dispatchEvent(inactivePaste);
    expect(inactivePaste.defaultPrevented).toBe(false);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it("logs terminal image upload failures while keeping the user error generic", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const post = vi.fn().mockRejectedValue(new Error("preview gateway offline"));
    useConnection.setState({ api: { post } as never });
    const { container } = render(<TerminalView sessionName={TERMINAL_REF_KEY} />);
    const host = container.querySelector("[data-terminal-viewport]") as HTMLElement;

    fireEvent.paste(host, {
      clipboardData: { files: [new File(["png"], "failed.png", { type: "image/png" })] },
    });

    expect(await screen.findByText("Image paste failed. Try again.")).toBeTruthy();
    expect(warn).toHaveBeenCalledWith("[terminal] image paste failed", {
      category: "terminal-paste-error",
    });
    expect(JSON.stringify(warn.mock.calls)).not.toContain("preview gateway offline");
    expect(attachmentWrite).not.toHaveBeenCalled();
  });

  it("shows a safe error and does not upload an image over 10 MB", async () => {
    const post = vi.fn();
    useConnection.setState({ api: { post } as never });
    const { container } = render(<TerminalView sessionName="alpha" />);
    const host = container.querySelector("[data-terminal-viewport]") as HTMLElement;
    const large = new File([new Uint8Array(10 * 1024 * 1024 + 1)], "large.png", { type: "image/png" });
    fireEvent.paste(host, { clipboardData: { files: [large] } });

    expect(await screen.findByText("Images are limited to 10 MB.")).toBeTruthy();
    expect(post).not.toHaveBeenCalled();
    expect(attachmentWrite).not.toHaveBeenCalled();
  });
});
