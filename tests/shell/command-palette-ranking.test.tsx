// @vitest-environment jsdom
// Outcome: typing "Agents" in Web ⌘K selects "Open Agents", so Enter opens Agents.
// Fault detected (integrator bug ws3-cmdk-agents-query-ranks-game-center-first): cmdk's default fuzzy
// scorer ranked "Game Center" (letters a-g-e-n-t-s scattered) first; Enter opened Game Center.
import React from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CommandPalette } from "../../shell/src/components/CommandPalette";
import { useCommandStore } from "../../shell/src/stores/commands";

describe("web CommandPalette ranking", () => {
  const openGameCenter = vi.fn();
  const openAgents = vi.fn();

  beforeEach(() => {
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    window.HTMLElement.prototype.scrollIntoView = vi.fn();
    window.HTMLElement.prototype.scrollTo = vi.fn() as unknown as typeof window.HTMLElement.prototype.scrollTo;
    openGameCenter.mockReset();
    openAgents.mockReset();
    useCommandStore.setState({ commands: new Map() });
    useCommandStore.getState().register([
      { id: "app:apps/games/index.html", label: "Game Center", group: "Apps", keywords: ["apps/games/index.html"], execute: openGameCenter },
      { id: "studio:agents", label: "Open Agents", group: "Actions", execute: openAgents },
      { id: "studio:rabbits", label: "Open Rabbits", group: "Actions", execute: vi.fn() },
    ]);
  });

  it("puts the whole-word match first, so Enter opens Agents", async () => {
    render(<CommandPalette open onOpenChange={vi.fn()} />);
    const input = screen.getByPlaceholderText("Type a command or search…");
    fireEvent.change(input, { target: { value: "Agents" } });
    await waitFor(() => expect(document.querySelector("[cmdk-item][data-selected='true']")?.textContent).toContain("Open Agents"));
    fireEvent.keyDown(input, { key: "Enter" });
    expect(openAgents).toHaveBeenCalled();
    expect(openGameCenter).not.toHaveBeenCalled();
  });

  // Fault (QA :3890, fid-mc k1/k2): "Board" left the Apps group (Whiteboard, a substring match) above Actions
  // ("Open Board", a whole word), because cmdk never re-sorts groups; Enter opened Whiteboard.
  it("an exact word match in a later group ranks first, so Enter opens Board, not Whiteboard", async () => {
    const openWhiteboard = vi.fn();
    const openBoard = vi.fn();
    useCommandStore.getState().register([
      { id: "app:apps/whiteboard/index.html", label: "Whiteboard", group: "Apps", execute: openWhiteboard },
      { id: "studio:board", label: "Open Board", group: "Actions", execute: openBoard },
    ]);
    render(<CommandPalette open onOpenChange={vi.fn()} />);
    const input = screen.getByPlaceholderText("Type a command or search…");
    fireEvent.change(input, { target: { value: "Board" } });
    await waitFor(() => expect(document.querySelector("[cmdk-item][data-selected='true']")?.textContent).toContain("Open Board"));
    fireEvent.keyDown(input, { key: "Enter" });
    expect(openBoard).toHaveBeenCalled();
    expect(openWhiteboard).not.toHaveBeenCalled();
  });

  // Fault (QA :3890): the hint chip read ⌘K on Linux while the status bar read Ctrl+K.
  it("the hint chip shows the platform's modifier", () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (X11; Linux x86_64)");
    const { unmount } = render(<CommandPalette open onOpenChange={vi.fn()} />);
    expect(screen.getByText("Ctrl+K")).toBeTruthy();
    expect(screen.queryByText("⌘K")).toBeNull();
    unmount();
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)");
    render(<CommandPalette open onOpenChange={vi.fn()} />);
    expect(screen.getByText("⌘K")).toBeTruthy();
  });
});
