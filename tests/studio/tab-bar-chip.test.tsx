// @vitest-environment jsdom
// Studio tabs reserve the same close slot whether selected or hovered and
// keep one leading mark even when the open tabs span computers.
import React from "react";
import { readFileSync } from "node:fs";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TabBar, type TabView } from "@matrix-os/ui/studio";

afterEach(cleanup);

const main = { name: "Main Computer", kind: "matrix" as const, connection: "connected" as const };
const mac = { name: "This Mac", kind: "local" as const, connection: "connected" as const };

function bar(tabs: TabView[]) {
  return render(<TabBar tabs={tabs} activeId={tabs[0]!.id} onActivate={vi.fn()} onClose={vi.fn()} />);
}

describe("compact Studio tabs", () => {
  it("keeps one keyboard entry when the main area owns selection", () => {
    const activate = vi.fn();
    render(<TabBar tabs={[
      { id: "a", title: "Build", kind: "terminal", computer: main },
      { id: "b", title: "Review", kind: "terminal", computer: main },
      { id: "c", title: "Logs", kind: "terminal", computer: main },
    ]} activeId={null} onActivate={activate} onClose={vi.fn()} />);

    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((tab) => tab.tabIndex)).toEqual([0, -1, -1]);
    expect(screen.queryByRole("tab", { selected: true })).toBeNull();
    tabs[0]!.focus();
    expect(activate).not.toHaveBeenCalled();
    fireEvent.keyDown(tabs[0]!, { key: "ArrowLeft" });
    expect(activate).toHaveBeenLastCalledWith("c");
    expect(tabs[2]).toHaveFocus();
    fireEvent.keyDown(tabs[2]!, { key: "Enter" });
    expect(activate.mock.calls).toEqual([["c"], ["c"]]);
  });

  it("reserves the inactive close button's space and keeps the active close visible", () => {
    const sheet = document.createElement("style");
    const shellCss = readFileSync("packages/ui/src/studio/shell/shell.css", "utf8");
    sheet.textContent = shellCss.slice(shellCss.indexOf("/* Tab bar"), shellCss.indexOf("@keyframes st-pulse"));
    document.head.append(sheet);
    try {
      bar([
        { id: "a", title: "Build", kind: "terminal", computer: main },
        { id: "b", title: "Review", kind: "terminal", computer: main },
      ]);
      const active = screen.getByRole("button", { name: "Close Build" });
      const inactive = document.querySelector('[aria-label="Close Review"]')!;
      expect(getComputedStyle(inactive).display).toBe("inline-flex");
      expect(getComputedStyle(inactive).visibility).toBe("hidden");
      expect(getComputedStyle(active).visibility).toBe("visible");
    } finally {
      sheet.remove();
    }
  });

  it("keeps one leading mark and title when two computers have named color identities", () => {
    bar([
      { id: "a", title: "Rabbits", kind: "builtin", computer: { ...main, identity: { emoji: "🐇", color: "violet" } } },
      { id: "b", title: "zsh", kind: "terminal", computer: { ...mac, identity: { emoji: "🍎", color: "lime" } } },
    ]);
    for (const name of ["Rabbits", "zsh"]) {
      const tab = screen.getByRole("tab", { name });
      expect(tab).toHaveTextContent(new RegExp(`^${name}$`));
      expect(tab.closest(".st-tab")).not.toHaveAttribute("data-accent");
      expect(tab.querySelectorAll(":scope > svg, :scope > [data-herdr-agent]")).toHaveLength(1);
      expect(tab.lastElementChild).toHaveClass("st-tab-badge");
    }
  });

  // Herdr / Figma 3b.1: a terminal tab running an agent shows the agent's mark instead of the terminal glyph.
  it("shows the running agent's mark on a terminal tab", () => {
    const computer = { name: "Main computer", kind: "matrix" as const, connection: "connected" as const };
    render(<TabBar tabs={[{ id: "t1", title: "fix-ci", kind: "terminal", computer, agent: "claude", badge: "working" }]} activeId="t1" onActivate={() => undefined} onClose={() => undefined} />);
    const tab = screen.getByRole("tab", { name: /fix-ci/ });
    expect(tab.firstElementChild).toHaveAttribute("data-herdr-agent", "claude");
    expect(tab.lastElementChild).toHaveClass("st-tab-badge");
    expect(tab.lastElementChild!.querySelector('[role="img"][aria-label="Working"]')).not.toBeNull();
  });
});
