// @vitest-environment jsdom
// Live Figma 3b.13 `3038:3943` (empty) and 3a.9 `3096:51410` (with checklist): one shared Studio home for
// Electron and Web. The checklist card sits above the empty state; each row carries its action on the right;
// the empty state reads "Nothing open in <place>", "Start a chat or terminal.", with Add project on its own row
// and the shortcut hints under it (not inside the card).
import { afterEach, describe, expect, it, vi } from "vitest";
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { StudioHome } from "@matrix-os/ui/studio";

const userEvent = { click: async (el: Element) => { fireEvent.click(el); } };

describe("StudioHome", () => {
  afterEach(cleanup);
  it("renders the redesigned empty state with actions", async () => {
    const onNewChat = vi.fn();
    const onNewTerminal = vi.fn();
    const onAddProject = vi.fn();
    render(<StudioHome place="matrix-os" onNewChat={onNewChat} onNewTerminal={onNewTerminal} onAddProject={onAddProject} />);
    const empty = screen.getByRole("region", { name: "Nothing open in matrix-os" });
    expect(empty).toHaveTextContent("Start a chat or terminal.");
    await userEvent.click(within(empty).getByRole("button", { name: "New chat" }));
    await userEvent.click(within(empty).getByRole("button", { name: "New terminal" }));
    await userEvent.click(within(empty).getByRole("button", { name: "Add project" }));
    expect([onNewChat, onNewTerminal, onAddProject].map((fn) => fn.mock.calls.length)).toEqual([1, 1, 1]);
    expect(screen.getByText("everything else")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Set up Matrix" })).toBeNull();
  });

  it("puts the checklist above the empty state, with each row's action on the right", async () => {
    const manage = vi.fn();
    const openTerminal = vi.fn();
    render(<StudioHome place="This Mac" onNewChat={vi.fn()} onNewTerminal={vi.fn()} checklist={{
      facts: ["computer-connected"],
      actions: { "computer-connected": { label: "Manage", onClick: manage }, "terminal-opened": { label: "Open terminal", onClick: openTerminal } },
    }} />);
    const card = screen.getByRole("region", { name: "Set up Matrix" });
    const empty = screen.getByRole("region", { name: "Nothing open in This Mac" });
    expect(card.compareDocumentPosition(empty) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(card).queryByText("everything else")).toBeNull();
    const computers = within(card).getByText("Computers").closest("li")!;
    await userEvent.click(within(computers).getByRole("button", { name: "Manage" }));
    const terminal = within(card).getByText("First terminal").closest("li")!;
    expect(within(terminal).getByRole("button", { name: "Open terminal" })).toHaveAttribute("data-variant", "primary");
    await userEvent.click(within(terminal).getByRole("button", { name: "Open terminal" }));
    expect(manage).toHaveBeenCalledTimes(1);
    expect(openTerminal).toHaveBeenCalledTimes(1);
    expect(within(computers).getByRole("button", { name: "Manage" })).toHaveAttribute("data-variant", "ghost");
  });

  // Shared pane focus (reviews/ui-ws3-electron-owner-115dfee5ae.md item 3): Studio navigation is marked
  // semantically, so the focus hook never takes focus back from a home action or checklist row.
  it("marks the home and its actions as Studio navigation", () => {
    render(<StudioHome place="This Mac" onNewChat={vi.fn()} onNewTerminal={vi.fn()} checklist={{ facts: [], actions: {} }} />);
    const empty = screen.getByRole("region", { name: "Nothing open in This Mac" });
    expect(within(empty).getByRole("button", { name: "New chat" }).closest("[data-studio-nav]")).not.toBeNull();
    expect(screen.getByRole("region", { name: "Set up Matrix" }).closest("[data-studio-nav]")).not.toBeNull();
  });

  // fid-team: Web cannot receive Mod+T/Mod+N (the browser keeps them), so its hint row names Alt+Shift+T/N.
  it("shows the keys the host passes", () => {
    render(<StudioHome place="Main computer" onNewChat={() => undefined} onNewTerminal={() => undefined} keys={{ terminal: "Alt+Shift+T", chat: "Alt+Shift+N" }} />);
    const mac = /mac/i.test(navigator.platform);
    expect(screen.getByText(mac ? "⌥⇧T" : "Alt+Shift+T")).toBeInTheDocument();
    expect(screen.getByText(mac ? "⌥⇧N" : "Alt+Shift+N")).toBeInTheDocument();
  });
});
