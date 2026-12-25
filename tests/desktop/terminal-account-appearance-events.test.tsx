// @vitest-environment jsdom
import React from "react";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_TERMINAL_APPEARANCE } from "@matrix-os/contracts/terminal-appearance";
import { BUILTIN_TERMINAL_THEMES } from "@matrix-os/terminal-themes";

// The kernel socket wireKernel() replaces on a runtime switch or re-auth; each one
// announces its connection with RUNTIME_RECONNECTED_EVENT.
const kernel = vi.hoisted(() => {
  function fakeSocket() {
    const handlers = new Set<(message: unknown) => void>();
    return {
      handlers,
      subscribe(handler: (message: unknown) => void) { handlers.add(handler); return () => { handlers.delete(handler); }; },
      emit(message: unknown) { for (const handler of handlers) handler(message); },
    };
  }
  return { fakeSocket, current: null as ReturnType<typeof fakeSocket> | null };
});
vi.mock("../../desktop/src/renderer/src/lib/kernel-wiring", () => ({ getKernelSocket: () => kernel.current }));

const { useDesktopAccountTerminalAppearance } = await import("../../desktop/src/renderer/src/features/terminal/desktop-account-appearance");
const { useTerminalAppearance } = await import("../../desktop/src/renderer/src/stores/terminal-appearance");
const { RUNTIME_RECONNECTED_EVENT } = await import("../../desktop/src/renderer/src/lib/runtime-compatibility");

const server = { background: "#101010", darkThemeId: "my-night", revision: 1 };
const api = {
  get: vi.fn(async (path: string) => (path === "/api/terminal/themes"
    ? { themes: [{ ...BUILTIN_TERMINAL_THEMES[1]!, id: "my-night", name: "My Night", source: "user", background: server.background }], limit: 200 }
    : { revision: server.revision, appearance: { ...DEFAULT_TERMINAL_APPEARANCE, themeSource: "pinned", pinnedThemeId: server.darkThemeId }, updatedAt: "2026-12-08T01:00:00.000Z" })),
  patch: vi.fn(), post: vi.fn(), put: vi.fn(), delete: vi.fn(),
};
const reads = (path: string) => api.get.mock.calls.filter(([called]) => called === path).length;

function Harness() {
  useDesktopAccountTerminalAppearance(api as never);
  return null;
}

beforeEach(() => {
  kernel.current = kernel.fakeSocket();
  Object.assign(server, { background: "#101010", darkThemeId: "my-night", revision: 1 });
  api.get.mockClear();
  useTerminalAppearance.setState({ account: null });
});
afterEach(cleanup);

// Fault detected (Codex review r2 P1-7): Electron missed theme edits entirely, kept listening
// on a replaced kernel socket, and picked up saves made while disconnected only on focus.
describe("Electron account look follows theme events, reconnects and a replaced kernel socket", () => {
  it("terminal-themes:changed reloads the themes and repaints with the edited palette", async () => {
    render(<Harness />);
    await waitFor(() => expect(useTerminalAppearance.getState().account?.xtermTheme.background).toBe("#101010"));
    server.background = "#202020";
    act(() => kernel.current!.emit({ type: "terminal-themes:changed", updatedAt: "2026-12-08T02:00:00.000Z" }));
    await waitFor(() => expect(useTerminalAppearance.getState().account?.xtermTheme.background).toBe("#202020"));
  });

  it("after the kernel socket is replaced, its announcements still arrive and the reconnect reloads the look", async () => {
    render(<Harness />);
    await waitFor(() => expect(useTerminalAppearance.getState().account?.themeId).toBe("my-night"));
    const old = kernel.current!;
    const appearanceBefore = reads("/api/terminal/appearance");

    // Runtime switch: a new socket connects; a save happened while the old one was gone.
    kernel.current = kernel.fakeSocket();
    Object.assign(server, { darkThemeId: "forest", revision: 2 });
    act(() => { window.dispatchEvent(new Event(RUNTIME_RECONNECTED_EVENT)); });
    await waitFor(() => expect(useTerminalAppearance.getState().account?.themeId).toBe("forest"));
    expect(reads("/api/terminal/appearance")).toBe(appearanceBefore + 1);
    expect(old.handlers.size, "the replaced socket is no longer subscribed").toBe(0);

    // A later save announced on the new socket is followed.
    Object.assign(server, { darkThemeId: "matrix-night", revision: 3 });
    act(() => kernel.current!.emit({ type: "terminal-appearance:changed", revision: 3, updatedAt: "2026-12-08T03:00:00.000Z" }));
    await waitFor(() => expect(useTerminalAppearance.getState().account?.themeId).toBe("matrix-night"));
  });
});
