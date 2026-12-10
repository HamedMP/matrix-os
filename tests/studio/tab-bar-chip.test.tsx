// @vitest-environment jsdom
// Hamed P0 (bugs/electron-studio-hosted-apps.md item 9): the full "Main Computer" chip ate every tab, so
// titles truncated to "Term…". Titles come first: with one computer the chip is an icon only (name in the
// tooltip and accessible name); the named chip shows only when tabs from different computers are open.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TabBar, type TabView } from "@matrix-os/ui/studio";

afterEach(cleanup);

const main = { name: "Main Computer", kind: "matrix" as const, connection: "connected" as const };
const mac = { name: "This Mac", kind: "local" as const, connection: "connected" as const };

function bar(tabs: TabView[]) {
  return render(<TabBar tabs={tabs} activeId={tabs[0]!.id} onActivate={vi.fn()} onClose={vi.fn()} />);
}

describe("tab computer chip", () => {
  // Figma section 89 (Tab · computer, Show mark off): with one computer the tab carries no computer chip at all;
  // the computer is named in the tab's tooltip.
  it("shows no computer chip when every tab is on one computer", () => {
    bar([
      { id: "a", title: "Terminal", kind: "terminal", computer: main },
      { id: "b", title: "Agents", kind: "app", computer: main },
    ]);
    const tab = screen.getByRole("tab", { name: /Terminal/ });
    expect(tab).not.toHaveTextContent("Main Computer");
    expect(tab.querySelector(".st-machine-chip")).toBeNull();
    expect(tab.closest(".st-tab")).toHaveAttribute("title", "Terminal · Main Computer");
  });

  it("names the computer on every tab when tabs come from different computers", () => {
    bar([
      { id: "a", title: "Terminal", kind: "terminal", computer: main },
      { id: "b", title: "zsh", kind: "terminal", computer: mac },
    ]);
    expect(screen.getByRole("tab", { name: /Terminal/ })).toHaveTextContent("Main");
    expect(screen.getByRole("tab", { name: /zsh/ })).toHaveTextContent("This Mac");
  });

  // Visual QA (bugs/visual-rabbits-studio-view.md, Figma 3154:115928): "Rabbits" read "Rab…" beside a long
  // "Main Computer" chip. Figma's tab chip is short ("Main", "This Mac"); the full name stays in the tooltip.
  it("keeps the tab chip short: 'Main Computer' shows as 'Main', the full name stays accessible", () => {
    bar([
      { id: "a", title: "Rabbits", kind: "builtin", computer: main },
      { id: "b", title: "zsh", kind: "terminal", computer: mac },
    ]);
    const chip = screen.getByRole("tab", { name: /Rabbits/ }).querySelector(".st-machine-chip");
    expect(chip).toHaveTextContent(/^Main$/);
    expect(chip).toHaveAttribute("title", expect.stringContaining("Main Computer"));
    expect(screen.getByRole("tab", { name: /Rabbits/ })).toHaveTextContent("Rabbits");
  });

  // Herdr / Figma 3b.1: a terminal tab running an agent shows the agent's mark instead of the terminal glyph.
  it("shows the running agent's mark on a terminal tab", () => {
    const computer = { name: "Main computer", kind: "matrix" as const, connection: "connected" as const };
    render(<TabBar tabs={[{ id: "t1", title: "fix-ci", kind: "terminal", computer, agent: "claude", badge: "working" }]} activeId="t1" onActivate={() => undefined} onClose={() => undefined} />);
    const tab = screen.getByRole("tab", { name: /fix-ci/ });
    expect(tab.querySelector("[role='img'][aria-label='Claude']")).not.toBeNull();
    expect(tab.querySelector("[role='img'][aria-label='Working']")).not.toBeNull();
  });
});
