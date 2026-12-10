// @vitest-environment jsdom
// Inbox per-row actions, item 2 (WS-1 5055689f80 logs, d54e98962d restart): a failed gateway terminal with an
// incarnation offers Open logs and Restart on its own computer. Open logs shows the retained lines read-only (out of
// session replay) with the exit code, or says no logs were kept; Restart opens the new tab and says where it restarted.
// Faults detected: actions on native (This computer/SSH) or incarnation-less terminals; logs read without the exact
// incarnation; replayable log text; a missing "no logs" state; a new requestId on a retry of the same restart (a second
// shell); the new tab not opened; server text reaching the person.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { StudioInboxContext, StudioInboxSurface, type InboxTerminalOps, type SidebarSources } from "@matrix-os/ui/studio";

beforeAll(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close ??= function close(this: HTMLDialogElement) { this.removeAttribute("open"); };
});
afterEach(cleanup);

const NOW = Date.parse("2026-12-10T12:00:00Z");
const INC = `ti_${"a".repeat(32)}`;
const at = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
const SOURCES: SidebarSources = {
  computers: [
    { id: "computer:main", label: "Main", kind: "matrix", connection: "connected", projects: [], terminals: [
      { id: "tws_a:tt_build", title: "build", status: "failed", incarnation: INC, exitCode: 2, updatedAt: at(5) },
      { id: "tws_a:tt_old", title: "no-incarnation", status: "failed", updatedAt: at(6) },
    ] },
    { id: "local", label: "This computer", kind: "local", connection: "connected", projects: [], terminals: [
      { id: "t7", title: "native", status: "failed", exitCode: 1, updatedAt: at(7) },
    ] },
  ],
  now: NOW,
};

function setup(ops: Partial<InboxTerminalOps>) {
  const notify = { message: vi.fn(), error: vi.fn() };
  const full: InboxTerminalOps = { logs: vi.fn(), restart: vi.fn(), openTab: vi.fn(), ...ops };
  const terminalOps = vi.fn((computerId: string) => (computerId === "computer:main" ? full : null));
  render(<StudioInboxContext.Provider value={{ sources: SOURCES, onOpen: vi.fn(), notify, terminalOps }}><StudioInboxSurface /></StudioInboxContext.Provider>);
  return { notify, ops: full, terminalOps };
}

const row = (name: RegExp) => screen.getByRole("listitem", { name });

describe("Inbox failed terminal actions", () => {
  it("offers Open logs and Restart only on a gateway terminal with an incarnation", () => {
    setup({});
    expect(within(row(/^build/)).getByRole("button", { name: "Open logs" })).toBeInTheDocument();
    expect(within(row(/^build/)).getByRole("button", { name: "Restart" })).toBeInTheDocument();
    expect(within(row(/^build/)).getByRole("button", { name: "Open" })).toBeInTheDocument();
    expect(within(row(/no-incarnation/)).queryByRole("button", { name: "Open logs" })).toBeNull();
    expect(within(row(/^native/)).queryByRole("button", { name: "Restart" })).toBeNull();
  });

  it("Open logs reads the exact incarnation and shows the lines read-only with the exit code, out of replay", async () => {
    const logs = vi.fn(async () => ({ screen: "$ ", history: "error: build failed\nnpm ERR! code 2", lines: 2, exitCode: 2 }));
    setup({ logs });
    await act(async () => { fireEvent.click(within(row(/^build/)).getByRole("button", { name: "Open logs" })); });
    expect(logs).toHaveBeenCalledWith({ workspaceId: "tws_a", tabId: "tt_build", incarnation: INC }, expect.any(AbortSignal));
    const dialog = await screen.findByRole("dialog");
    const text = await within(dialog).findByText(/error: build failed/);
    expect(text.closest(".ph-no-capture")).not.toBeNull();
    expect(within(dialog).getByText("Exited with code 2")).toBeInTheDocument();
  });

  it("says no logs were kept when the runtime retained none", async () => {
    setup({ logs: vi.fn(async () => ({ screen: "", history: "", lines: 0, incomplete: true, why: "unavailable", exitCode: null })) });
    await act(async () => { fireEvent.click(within(row(/^build/)).getByRole("button", { name: "Open logs" })); });
    expect(await within(screen.getByRole("dialog")).findByText("No logs were kept for this terminal.")).toBeInTheDocument();
  });

  it("Restart keeps one requestId across retries, opens the new tab and says where it restarted", async () => {
    const restart = vi.fn()
      .mockRejectedValueOnce(new Error("Request failed (502): upstream zellij"))
      .mockResolvedValueOnce({ tab: { id: "tt_new", workspaceId: "tws_a", cwd: "code/app" } });
    const { notify, ops } = setup({ restart });
    await act(async () => { fireEvent.click(within(row(/^build/)).getByRole("button", { name: "Restart" })); });
    expect(notify.error).toHaveBeenLastCalledWith("Couldn't restart this terminal. Try again.");
    await act(async () => { fireEvent.click(within(row(/^build/)).getByRole("button", { name: "Restart" })); });
    expect(restart).toHaveBeenCalledTimes(2);
    const [first, second] = restart.mock.calls;
    expect(first![0]).toEqual({ workspaceId: "tws_a", tabId: "tt_build", incarnation: INC });
    expect(first![1]).toMatch(/^[0-9a-f-]{36}$/);
    expect(second![1]).toBe(first![1]);
    await waitFor(() => expect(ops.openTab).toHaveBeenCalledWith({ workspaceId: "tws_a", tabId: "tt_new" }));
    expect(notify.message).toHaveBeenCalledWith("Restarted in code/app");
    expect(JSON.stringify(notify.error.mock.calls)).not.toMatch(/zellij|502/);
  });
});
