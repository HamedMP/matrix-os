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
});
