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
  it("shows only the computer icon when every tab is on one computer", () => {
    bar([
      { id: "a", title: "Terminal", kind: "terminal", computer: main },
      { id: "b", title: "Agents", kind: "app", computer: main },
    ]);
    const tab = screen.getByRole("tab", { name: /Terminal/ });
    expect(tab).not.toHaveTextContent("Main Computer");
    expect(tab.querySelector("[data-icon-only='true']")).not.toBeNull();
    // A tab's children are presentational; the chip's label still names the tab's computer.
    expect(screen.getByRole("tab", { name: /Agents.*Main Computer, connected/i })).toBeInTheDocument();
  });

  it("names the computer on every tab when tabs come from different computers", () => {
    bar([
      { id: "a", title: "Terminal", kind: "terminal", computer: main },
      { id: "b", title: "zsh", kind: "terminal", computer: mac },
    ]);
    expect(screen.getByRole("tab", { name: /Terminal/ })).toHaveTextContent("Main Computer");
    expect(screen.getByRole("tab", { name: /zsh/ })).toHaveTextContent("This Mac");
  });
});
