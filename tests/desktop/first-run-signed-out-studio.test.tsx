// @vitest-environment jsdom
// Outcome: with no account, Studio on This Mac says so, offers sign-in quietly, and a new terminal opens
// as a tab. Faults detected: "Not signed in" hidden, a healthy-looking status bar with no account, New
// terminal not opening a tab, the checklist fact not recorded from the real event.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const local = vi.hoisted(() => ({
  create: vi.fn(async () => "t9" as string | null),
  retry: vi.fn(),
  notice: null as null | "create-failed",
  createFailure: null as null | "timeout",
  status: "ready" as "ready" | "unavailable",
}));
const agents = vi.hoisted(() => ({ value: { claude: true, codex: false, opencode: false, pi: false } as Record<string, boolean> | null }));
vi.mock("@desktop/renderer/src/lib/operator", () => ({
  invoke: vi.fn(async (channel: string) => (channel === "local-terminal:agents"
    ? (agents.value ? { status: "ready", agents: agents.value } : { status: "unavailable" })
    : { value: null })),
  onEvent: vi.fn(() => () => {}),
}));
vi.mock("@desktop/renderer/src/features/terminal/TerminalView", () => ({ default: ({ sessionName, followAppTheme }: { sessionName: string; followAppTheme?: boolean }) => <div data-follow-app={followAppTheme ? "true" : undefined}>{`terminal ${sessionName}`}</div> }));
vi.mock("@desktop/renderer/src/features/terminal/terminal-runtime", () => ({ createPaneAttachManager: () => ({ dispose: vi.fn() }) }));
vi.mock("@desktop/renderer/src/features/terminal-window/use-local-terminals", () => ({
  localSessionName: (id: string) => `local:${id}`,
  useLocalTerminals: () => ({
    state: local.status === "ready"
      ? { status: "ready", terminals: [], facts: [{ id: "t9", title: "zsh", status: "idle", statusAt: null, turn: 0, seenTurn: null, finished: false }] }
      : { status: "unavailable" },
    creating: false,
    create: local.create,
    retry: local.retry,
    notice: local.notice,
    createFailure: local.createFailure,
  }),
}));
import { SignedOutStudio as SignedOutStudioView, useSignedOutTerminalTabs, type SignedOutStudioProps } from "@desktop/renderer/src/features/first-run/SignedOutStudio";
import { useFirstRun } from "@desktop/renderer/src/features/first-run/first-run-store";

function SignedOutStudio(props: Omit<SignedOutStudioProps, "sshState" | "terminalTabs">) {
  const terminalTabs = useSignedOutTerminalTabs();
  return <SignedOutStudioView {...props} sshState={{ status: "ready", machines: [] }} terminalTabs={terminalTabs} />;
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  Object.assign(local, { notice: null, createFailure: null, status: "ready" });
  local.retry.mockClear();
  agents.value = { claude: true, codex: false, opencode: false, pi: false };
  useFirstRun.setState({ state: { version: 1, completed: true, choice: "this-mac", facts: [] } });
});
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

  // P0 root cause (bugs/electron-signed-out-studio-visual.md): New terminal failed ("unknown channel") and
  // Studio never showed the hook's notice, so the button looked dead. Failures must say so, with Retry.
  it("a failed start says why and offers Try again, which starts again", async () => {
    local.notice = "create-failed";
    local.createFailure = "timeout";
    render(<SignedOutStudio onSignIn={vi.fn()} onAddSsh={vi.fn()} />);
    expect(screen.getByRole("alert")).toHaveTextContent("this device's terminal service did not answer");
    local.create.mockClear();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Try again" })); });
    expect(local.create).toHaveBeenCalledTimes(1);
  });

  it("an unreachable terminal service says so and Try again watches again", () => {
    local.status = "unavailable";
    render(<SignedOutStudio onSignIn={vi.fn()} onAddSsh={vi.fn()} />);
    expect(screen.getByRole("alert")).toHaveTextContent("Couldn't reach This computer's terminal service");
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(local.retry).toHaveBeenCalledTimes(1);
  });

  // Rail items that need an account did nothing when clicked while signed out; they are not offered.
  it("the signed-out rail offers only Studio", async () => {
    const { registerRailItem, railItems } = await import("@matrix-os/ui/studio");
    const { Bot } = await import("lucide-react");
    railItems.clear();
    const { registerStudioBuiltins } = await import("@matrix-os/ui/studio");
    registerStudioBuiltins();
    registerRailItem({ id: "agents", label: "Agents", icon: Bot });
    render(<SignedOutStudio onSignIn={vi.fn()} onAddSsh={vi.fn()} />);
    const rail = screen.getByRole("navigation", { name: "Studio" });
    expect(within(rail).getAllByRole("button").map((b) => b.getAttribute("aria-label"))).toEqual(["Studio"]);
    railItems.clear();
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
    // D42: the signed-out terminal follows the app Light/Dark mode (WS-1 followAppTheme).
    expect(screen.getByText("terminal local:t9")).toHaveAttribute("data-follow-app", "true");
    expect(useFirstRun.getState().state.facts).toEqual(expect.arrayContaining(["computer-connected", "terminal-opened"]));
  });

  // Figma L3.1 `3183:122875`: after the first terminal opens, a corner card offers the coding agents This Mac
  // can start. Faults detected: Start not launching the agent, an Install button that does nothing, the card
  // returning after the first agent started or after Not now.
  describe("Start your first agent (L3.1)", () => {
    async function openFirstTerminal() {
      render(<SignedOutStudio onSignIn={vi.fn()} onAddSsh={vi.fn()} />);
      expect(screen.queryByRole("region", { name: "Start your first agent" })).not.toBeInTheDocument();
      await act(async () => { fireEvent.click(screen.getAllByRole("button", { name: /New terminal/ })[0]!); });
      return screen.findByRole("region", { name: "Start your first agent" });
    }

    it("Start launches an installed agent in a new tab and records the first agent", async () => {
      const card = await openFirstTerminal();
      expect(within(card).getByText("Installed on This computer")).toBeInTheDocument();
      // Hamed 15:2x: 'This computer' on every OS, in sentence-case copy mid-sentence.
      expect(within(card).getByText("Runs free on this computer. Sign in for cloud sync.")).toBeInTheDocument();
      local.create.mockClear();
      await act(async () => { fireEvent.click(within(card).getByRole("button", { name: "Start Claude Code" })); });
      expect(local.create).toHaveBeenCalledWith({ agent: "claude" });
      expect(useFirstRun.getState().state.facts).toContain("agent-started");
      expect(screen.queryByRole("region", { name: "Start your first agent" })).not.toBeInTheDocument();
    });

    it("agents not found in the shell say so, with no dead button", async () => {
      const card = await openFirstTerminal();
      expect(within(card).getAllByText("Not installed")).toHaveLength(3);
      expect(within(card).queryByRole("button", { name: /Codex/ })).not.toBeInTheDocument();
      expect(within(card).getByText("Or type an agent name in the terminal.")).toBeInTheDocument();
    });

    it("an agent installed meanwhile turns into Start when the window regains focus", async () => {
      const card = await openFirstTerminal();
      expect(within(card).queryByRole("button", { name: "Start Codex" })).not.toBeInTheDocument();
      agents.value = { claude: true, codex: true, opencode: false, pi: false };
      await act(async () => { window.dispatchEvent(new Event("focus")); });
      expect(await within(card).findByRole("button", { name: "Start Codex" })).toBeInTheDocument();
    });

    it("Not now hides it", async () => {
      const card = await openFirstTerminal();
      fireEvent.click(within(card).getByRole("button", { name: "Not now" }));
      expect(screen.queryByRole("region", { name: "Start your first agent" })).not.toBeInTheDocument();
    });

    it("never shows once an agent has started, or when the agent check is unavailable", async () => {
      useFirstRun.setState({ state: { version: 1, completed: true, choice: "this-mac", facts: ["agent-started"] } });
      render(<SignedOutStudio onSignIn={vi.fn()} onAddSsh={vi.fn()} />);
      await act(async () => { fireEvent.click(screen.getAllByRole("button", { name: /New terminal/ })[0]!); });
      expect(screen.queryByRole("region", { name: "Start your first agent" })).not.toBeInTheDocument();
      cleanup();
      useFirstRun.setState({ state: { version: 1, completed: true, choice: "this-mac", facts: [] } });
      agents.value = null;
      render(<SignedOutStudio onSignIn={vi.fn()} onAddSsh={vi.fn()} />);
      await act(async () => { fireEvent.click(screen.getAllByRole("button", { name: /New terminal/ })[0]!); });
      expect(screen.queryByRole("region", { name: "Start your first agent" })).not.toBeInTheDocument();
    });
  });
});
