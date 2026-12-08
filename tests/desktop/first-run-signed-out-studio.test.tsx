// @vitest-environment jsdom
// Outcome: with no account, Studio on This Mac says so, offers sign-in quietly, and a new terminal opens
// as a tab. Faults detected: "Not signed in" hidden, a healthy-looking status bar with no account, New
// terminal not opening a tab, the checklist fact not recorded from the real event.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const local = vi.hoisted(() => ({ create: vi.fn(async () => "t9") }));
vi.mock("@desktop/renderer/src/lib/operator", () => ({ invoke: vi.fn(async () => ({ value: null })), onEvent: vi.fn(() => () => {}) }));
vi.mock("@desktop/renderer/src/features/terminal/TerminalView", () => ({ default: ({ sessionName }: { sessionName: string }) => <div>{`terminal ${sessionName}`}</div> }));
vi.mock("@desktop/renderer/src/features/terminal/terminal-runtime", () => ({ createPaneAttachManager: () => ({ dispose: vi.fn() }) }));
vi.mock("@desktop/renderer/src/features/terminal-window/use-local-terminals", () => ({
  localSessionName: (id: string) => `local:${id}`,
  useLocalTerminals: () => ({
    state: { status: "ready", terminals: [], facts: [{ id: "t9", title: "zsh", status: "idle", statusAt: null, turn: 0, seenTurn: null, finished: false }] },
    creating: false,
    create: local.create,
  }),
}));
vi.mock("@desktop/renderer/src/features/terminal-window/use-ssh-machines", () => ({ useSshMachines: () => ({ state: { status: "ready", machines: [] } }) }));

import { SignedOutStudio } from "@desktop/renderer/src/features/first-run/SignedOutStudio";
import { useFirstRun } from "@desktop/renderer/src/features/first-run/first-run-store";

beforeEach(() => { vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} }); });
afterEach(cleanup);

describe("signed-out Studio", () => {
  // P0 (Hamed, bugs/electron-signed-out-studio-visual.md): on a Mac the "vibrancy" material made the rail,
  // titlebar and status bar transparent over a window that has no vibrancy (light, while content was dark),
  // and the traffic-light inset was tied to that material.
  it("on a Mac: one flat material, the traffic-light inset, and an open sidebar with a valid width", () => {
    vi.stubGlobal("navigator", { ...navigator, platform: "MacIntel" });
    const { container } = render(<SignedOutStudio onSignIn={vi.fn()} onAddSsh={vi.fn()} />);
    expect(document.documentElement.getAttribute("data-studio-material")).toBe("flat");
    expect(container.querySelector(".st-titlebar")).toHaveAttribute("data-traffic-lights", "native");
    const shell = container.querySelector<HTMLElement>(".st-shell")!;
    expect(shell).toHaveAttribute("data-sidebar", "open");
    expect(shell.style.getPropertyValue("--st-sidebar-w")).toMatch(/^\d+px$/);
    vi.unstubAllGlobals();
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  });

  // P0 (Hamed): nothing responded to clicks. Every primary control must act: sidebar Sign in, Add an SSH
  // server, New terminal, and a computer row.
  it("every primary control responds to a click", async () => {
    const onSignIn = vi.fn();
    const onAddSsh = vi.fn();
    render(<SignedOutStudio onSignIn={onSignIn} onAddSsh={onAddSsh} />);
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(onSignIn).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getAllByRole("button", { name: "Add an SSH server" })[0]!);
    expect(onAddSsh).toHaveBeenCalledTimes(1);
    local.create.mockClear();
    await act(async () => { fireEvent.click(screen.getAllByRole("button", { name: /New terminal/ })[0]!); });
    expect(local.create).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("tab", { name: /zsh/ })).toBeInTheDocument();
  });

  it("says Not signed in, offers sign-in, and opens a new terminal as a tab", async () => {
    const onSignIn = vi.fn();
    render(<SignedOutStudio onSignIn={onSignIn} onAddSsh={vi.fn()} />);
    expect(screen.getAllByText("Not signed in").length).toBeGreaterThan(0);
    expect(screen.getByLabelText("Computers: 1 computer · Not signed in")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));
    expect(onSignIn).toHaveBeenCalled();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: /New terminal/ })); });
    expect(local.create).toHaveBeenCalled();
    expect(screen.getByRole("tab", { name: /zsh/ })).toBeInTheDocument();
    expect(screen.getByText("terminal local:t9")).toBeInTheDocument();
    expect(useFirstRun.getState().state.facts).toEqual(expect.arrayContaining(["computer-connected", "terminal-opened"]));
  });
});
