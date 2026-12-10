// @vitest-environment jsdom
// Figma Studio/Computer hover card `3432:237297` (requests/computer-identity-tabs.md): hovering a tab for ~400 ms
// or focusing it shows the computer's name, kind and connection, and this tab's status pill (Working is blue).
// Escape closes it. CPU/memory bars wait for a resource producer.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TabBar, type TabView } from "@matrix-os/ui/studio";

afterEach(() => { cleanup(); vi.useRealTimers(); });

const main = { name: "Main computer", kind: "matrix" as const, connection: "connected" as const, identity: { emoji: "🐇", color: "violet" as const } };
const build = { name: "build-server", kind: "ssh" as const, connection: "reconnecting" as const, identity: { emoji: "🐙", color: "pink" as const } };
const tabs: TabView[] = [
  { id: "a", title: "warp-fix · claude", kind: "terminal", computer: main, badge: "working" },
  { id: "b", title: "deploy-check · codex", kind: "terminal", computer: build, badge: "needs-you" },
];

describe("computer hover card", () => {
  it("opens after hovering a tab, names the computer and shows the tab's status; Escape closes it", () => {
    vi.useFakeTimers();
    render(<TabBar tabs={tabs} activeId="a" onActivate={vi.fn()} onClose={vi.fn()} />);
    const tab = screen.getByRole("tab", { name: /deploy-check/ });
    fireEvent.pointerEnter(tab.closest(".st-tab")!);
    expect(screen.queryByRole("tooltip")).toBeNull();
    act(() => { vi.advanceTimersByTime(400); });
    const card = screen.getByRole("tooltip");
    expect(card).toHaveTextContent("build-server");
    expect(card).toHaveTextContent("SSH");
    expect(card).toHaveTextContent("Reconnecting");
    expect(card).toHaveTextContent("deploy-check · codex");
    expect(card).toHaveTextContent("Needs you");
    expect(tab).toHaveAttribute("aria-describedby", card.id);
    fireEvent.keyDown(tab, { key: "Escape" });
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("opens on keyboard focus, and Working uses the working (blue) tone", () => {
    render(<TabBar tabs={tabs} activeId="a" onActivate={vi.fn()} onClose={vi.fn()} />);
    fireEvent.focus(screen.getByRole("tab", { name: /warp-fix/ }));
    const card = screen.getByRole("tooltip");
    expect(card).toHaveTextContent("Main computer");
    expect(card).toHaveTextContent("Online");
    expect(card.querySelector(".st-pill[data-tone='working']")).toHaveTextContent("Working");
  });

  it("is not offered with one computer (no marks)", () => {
    render(<TabBar tabs={[tabs[0]!, { ...tabs[1]!, computer: main }]} activeId="a" onActivate={vi.fn()} onClose={vi.fn()} />);
    fireEvent.focus(screen.getByRole("tab", { name: /warp-fix/ }));
    expect(screen.queryByRole("tooltip")).toBeNull();
  });
});
