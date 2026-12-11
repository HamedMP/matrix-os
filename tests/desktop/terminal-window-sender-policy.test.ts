import { describe, expect, it } from "vitest";
import { createSenderPolicy } from "@desktop/main/ipc/sender-policy";
import { EVENT_CHANNELS, INVOKE_CHANNELS } from "@desktop/shared/ipc-contract";
import { createOperatorBridge } from "@desktop/shared/operator-bridge";
import {
  TERMINAL_WINDOW_EVENT_CHANNELS,
  TERMINAL_WINDOW_INVOKE_CHANNELS,
  TERMINAL_WINDOW_ONLY_INVOKE_CHANNELS,
} from "@desktop/shared/terminal-window";

const MAIN_URL = "file:///app/out/renderer/index.html";
const TERMINAL_URL = "file:///app/out/renderer/index.html?window=terminal";

function fakeWindow(url: string) {
  const mainFrame = { name: "main" };
  const webContents = { isDestroyed: () => false, getURL: () => url, mainFrame };
  return { isDestroyed: () => false, webContents };
}

function setup() {
  const main = fakeWindow(MAIN_URL);
  const terminal = fakeWindow(TERMINAL_URL);
  const authorize = createSenderPolicy({
    mainWindow: () => main,
    terminalWindow: () => terminal,
    mainUrl: MAIN_URL,
    terminalUrl: TERMINAL_URL,
  });
  const from = (win: ReturnType<typeof fakeWindow>) => ({ sender: win.webContents, senderFrame: win.webContents.mainFrame });
  return { main, terminal, authorize, from };
}

describe("IPC sender policy", () => {
  const allChannels = Object.keys(INVOKE_CHANNELS);
  const terminalAllowed = new Set<string>(TERMINAL_WINDOW_INVOKE_CHANNELS);
  const terminalOnly = new Set<string>(TERMINAL_WINDOW_ONLY_INVOKE_CHANNELS);

  it("routes native folder listings only through the trusted Studio preload", async () => {
    const calls: unknown[] = [];
    const ipc = {
      async invoke(channel: string, payload: unknown) { calls.push([channel, payload]); return { status: "ok" }; },
      on() { return undefined; },
      removeListener() { return undefined; },
    };
    const channel = "studio:list-folders";
    const request = { computerId: "local", path: "projects" };
    const studio = createOperatorBridge(ipc, "main");
    const terminal = createOperatorBridge(ipc, "terminal");
    await expect(studio.invoke(channel, request)).resolves.toEqual({ status: "ok" });
    await expect(studio.invoke(channel, { ...request, computerId: "ssh:ci" })).resolves.toEqual({ status: "ok" });
    await expect(studio.invoke(channel, { ...request, computerId: "computer:primary" })).rejects.toThrow("invalid request");
    await expect(studio.invoke(channel, { ...request, home: "/tmp" })).rejects.toThrow("invalid request");
    await expect(terminal.invoke(channel, request)).rejects.toThrow("unknown channel");
    expect(calls).toEqual([[channel, request], [channel, { ...request, computerId: "ssh:ci" }]]);
  });

  it("lets the Terminal window use exactly these channels", () => {
    // Written out here on purpose: widening the window's surface must be a
    // reviewed change to this list, not a silent edit to the allowlist.
    const expected = [
      "app:get-version", "app:get-zoom", "app:set-zoom", "auth:status", "runtime:list-computers",
      "shortcuts:get", "shortcuts:set-terminal-claims", "terminal:read-clipboard-files", "terminal-window:focus-main",
      "local-terminal:agents", "local-terminal:attach", "local-terminal:create", "local-terminal:detach",
      "local-terminal:kill", "local-terminal:list", "local-terminal:put", "local-terminal:remove",
      "local-terminal:machines", "local-terminal:machine-add", "local-terminal:machine-remove", "local-terminal:machine-connect",
      "local-terminal:ssh-login", "local-terminal:tailscale-peers", "local-terminal:machine-login",
      "local-terminal:machine-install", "local-terminal:machine-update",
      "local-terminal:read", "local-terminal:rename", "local-terminal:resize", "local-terminal:seen", "local-terminal:watch",
    ].sort();
    const { terminal, authorize, from } = setup();
    expect(allChannels.filter((channel) => authorize(from(terminal), channel)).sort()).toEqual(expected);
  });

  // P0: Studio v2 runs local terminals in the main window. Only focus-main stays
  // Terminal-window-only; the main window passes the same local-terminal checks.
  it("lets the main window use every local terminal channel, and keeps focus-main for the Terminal window", () => {
    const { main, authorize, from } = setup();
    const localTerminalChannels = allChannels.filter((channel) => channel.startsWith("local-terminal:"));
    expect(localTerminalChannels.length).toBeGreaterThan(10);
    for (const channel of localTerminalChannels) expect(authorize(from(main), channel), channel).toBe(true);
    expect(authorize(from(main), "terminal-window:focus-main")).toBe(false);
    expect([...terminalOnly]).toEqual(["terminal-window:focus-main"]);
  });

  it("lets only the main window recolour the native title bar overlay", () => {
    const { main, terminal, authorize, from } = setup();
    const colors = { color: "#fafafa", symbolColor: "#242323" };
    expect(authorize(from(main), "window:set-titlebar-overlay", colors)).toBe(true);
    expect(authorize(from(terminal), "window:set-titlebar-overlay", colors)).toBe(false);
  });

  it("lets the Terminal window read its appearance and no other saved state", () => {
    const { main, terminal, authorize, from } = setup();
    expect(authorize(from(terminal), "state:get", { key: "appearance" })).toBe(true);
    for (const payload of [{ key: "recents" }, { key: "panelLayouts" }, { key: "terminalWindowBounds" }, {}, null, undefined, "appearance", { key: ["appearance"] }]) {
      expect(authorize(from(terminal), "state:get", payload), JSON.stringify(payload)).toBe(false);
    }
    expect(authorize(from(terminal), "state:set", { key: "appearance", value: {} })).toBe(false);
    expect(authorize(from(main), "state:get", { key: "recents" })).toBe(true);
  });

  it("lets the Terminal window listen to exactly these events", () => {
    expect([...TERMINAL_WINDOW_EVENT_CHANNELS].sort()).toEqual(
      ["auth:changed", "local-terminal:facts", "shortcuts:changed", "terminal-window:command", "window:focus-changed"],
    );
    for (const channel of TERMINAL_WINDOW_EVENT_CHANNELS) expect(Object.keys(EVENT_CHANNELS), channel).toContain(channel);
  });

  it("lets the main window use every channel except Terminal-window-only ones", () => {
    const { main, authorize, from } = setup();
    for (const channel of allChannels) {
      expect(authorize(from(main), channel), channel).toBe(!terminalOnly.has(channel));
    }
  });

  it("keeps privileged channels away from the Terminal window", () => {
    for (const channel of ["auth:sign-out", "runtime:select", "runtime:cancel-selection", "state:set", "embed:open", "shell:open-external",
      "runtime:save-file-content", "terminal-window:open"]) {
      expect(terminalAllowed.has(channel), channel).toBe(false);
    }
    for (const channel of terminalAllowed) expect(allChannels, channel).toContain(channel);
  });

  it("rejects unknown senders, subframes, navigated windows and destroyed windows", () => {
    const { main, terminal, authorize, from } = setup();
    const stranger = fakeWindow(MAIN_URL);
    expect(authorize(from(stranger), "auth:status")).toBe(false);
    expect(authorize({ sender: main.webContents, senderFrame: { name: "subframe" } }, "auth:status")).toBe(false);
    expect(authorize(null, "auth:status")).toBe(false);
    expect(authorize({}, "auth:status")).toBe(false);

    terminal.webContents.getURL = () => "https://untrusted.example/";
    expect(authorize(from(terminal), "auth:status")).toBe(false);
    main.webContents.isDestroyed = () => true;
    expect(authorize(from(main), "auth:status")).toBe(false);
  });

  it("lets only the two windows' own top-level frames claim Terminal keys", () => {
    const { main, terminal, authorize, from } = setup();
    const claims = { bindings: ["Ctrl+Shift+Left"] };
    expect(authorize(from(main), "shortcuts:set-terminal-claims", claims)).toBe(true);
    expect(authorize(from(terminal), "shortcuts:set-terminal-claims", claims)).toBe(true);
    // An embedded app view is neither window's web contents.
    const appView = fakeWindow("https://app.example/");
    expect(authorize(from(appView), "shortcuts:set-terminal-claims", claims)).toBe(false);
    expect(authorize({ sender: main.webContents, senderFrame: { name: "subframe" } }, "shortcuts:set-terminal-claims", claims))
      .toBe(false);
  });

  it("rejects everything when the windows are absent", () => {
    const authorize = createSenderPolicy({
      mainWindow: () => null, terminalWindow: () => null, mainUrl: MAIN_URL, terminalUrl: TERMINAL_URL,
    });
    expect(authorize({ sender: {}, senderFrame: {} }, "auth:status")).toBe(false);
  });
});
