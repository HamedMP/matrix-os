// @vitest-environment jsdom
import React from "react";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_TERMINAL_APPEARANCE } from "@matrix-os/contracts/terminal-appearance";
import { BUILTIN_TERMINAL_THEMES } from "@matrix-os/terminal-themes";

// The shared /ws, reduced to what the Terminal app reads: message subscription and the connection epoch.
const socket = vi.hoisted(() => {
  const handlers = new Set<(message: unknown) => void>();
  const epochListeners = new Set<() => void>();
  let epoch = 1;
  return {
    handlers,
    emit(message: unknown) { for (const handler of handlers) handler(message); },
    reconnect() { epoch += 1; for (const listener of epochListeners) listener(); },
    epoch: () => epoch,
    onEpoch(listener: () => void) { epochListeners.add(listener); return () => { epochListeners.delete(listener); }; },
    reset() { handlers.clear(); epochListeners.clear(); epoch = 1; },
  };
});

vi.mock("@/hooks/useSocket", async () => {
  const { useSyncExternalStore } = await import("react");
  const subscribe = (handler: (message: unknown) => void) => {
    socket.handlers.add(handler);
    return () => { socket.handlers.delete(handler); };
  };
  return {
    useSocket: () => ({
      connected: true,
      connectionEpoch: useSyncExternalStore(socket.onEpoch, socket.epoch, socket.epoch),
      subscribe,
      send: () => undefined,
    }),
  };
});
vi.mock("@/hooks/useTheme", () => ({ useTheme: () => ({ mode: "dark" }) }));
vi.mock("@/lib/gateway", () => ({ getGatewayUrl: () => "http://gateway.test" }));

const { TerminalAccountAppearanceSync } = await import("../../shell/src/components/terminal/TerminalAccountAppearance");
const { useTerminalSettings } = await import("../../shell/src/stores/terminal-settings");

const server = { background: "#101010", darkThemeId: "my-night", revision: 1 };
const myNight = () => ({ ...BUILTIN_TERMINAL_THEMES[1]!, id: "my-night", name: "My Night", source: "user", background: server.background });
const fetchMock = vi.fn(async (url: string) => new Response(JSON.stringify(url.endsWith("/api/terminal/themes")
  ? { themes: [myNight()], limit: 200 }
  : { revision: server.revision, appearance: { ...DEFAULT_TERMINAL_APPEARANCE, darkThemeId: server.darkThemeId }, updatedAt: "2026-12-08T01:00:00.000Z" }), { status: 200 }));
const reads = (path: string) => fetchMock.mock.calls.filter(([url]) => url.endsWith(path)).length;

beforeEach(() => {
  socket.reset();
  Object.assign(server, { background: "#101010", darkThemeId: "my-night", revision: 1 });
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
  useTerminalSettings.setState({ account: null });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

// Fault detected (Codex review r2 P1-7): an edited palette never reached other open windows,
// and a save made while the socket was down was picked up only by a later focus event.
describe("Web Terminal account look follows theme events and reconnects", () => {
  it("terminal-themes:changed on /ws reloads the themes and repaints with the edited palette", async () => {
    render(<TerminalAccountAppearanceSync />);
    await waitFor(() => expect(useTerminalSettings.getState().account?.xtermTheme.background).toBe("#101010"));
    const before = reads("/api/terminal/themes");

    server.background = "#202020";
    act(() => socket.emit({ type: "terminal-themes:changed", updatedAt: "2026-12-08T02:00:00.000Z" }));
    await waitFor(() => expect(useTerminalSettings.getState().account?.xtermTheme.background).toBe("#202020"));
    expect(reads("/api/terminal/themes")).toBe(before + 1);
  });

  it("a reconnected /ws reloads the look and the themes", async () => {
    render(<TerminalAccountAppearanceSync />);
    await waitFor(() => expect(useTerminalSettings.getState().account?.themeId).toBe("my-night"));
    const appearanceBefore = reads("/api/terminal/appearance");

    // Saved on another device while this browser was offline.
    Object.assign(server, { darkThemeId: "forest", revision: 2 });
    act(() => socket.reconnect());
    await waitFor(() => expect(useTerminalSettings.getState().account?.themeId).toBe("forest"));
    expect(reads("/api/terminal/appearance")).toBe(appearanceBefore + 1);
  });
});
