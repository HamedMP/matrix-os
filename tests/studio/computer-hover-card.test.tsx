// @vitest-environment jsdom
// The simplified Studio strip keeps tab identity and keyboard activation without per-tab computer chrome.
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

describe("Studio tab strip", () => {
  it("keeps mixed-computer tabs free of computer marks and hover tooltips", () => {
    vi.useFakeTimers();
    render(<TabBar tabs={tabs} activeId="a" onActivate={vi.fn()} onClose={vi.fn()} />);
    const tab = screen.getByRole("tab", { name: "deploy-check · codexNeeds you" });
    expect(tab).not.toHaveTextContent("🐙");
    expect(screen.getByRole("tab", { name: "warp-fix · claudeWorking" })).not.toHaveTextContent("🐇");
    fireEvent.pointerEnter(tab.closest(".st-tab")!);
    act(() => { vi.advanceTimersByTime(500); });
    expect(screen.queryByRole("tooltip")).toBeNull();
    expect(tab).not.toHaveAttribute("aria-describedby");
  });

  it("focuses and activates a mixed-computer tab from the keyboard without showing a tooltip", () => {
    const onActivate = vi.fn();
    render(<TabBar tabs={tabs} activeId="a" onActivate={onActivate} onClose={vi.fn()} />);
    const active = screen.getByRole("tab", { name: "warp-fix · claudeWorking" });
    act(() => { active.focus(); });
    fireEvent.keyDown(active, { key: "ArrowRight" });
    expect(onActivate).toHaveBeenCalledWith("b");
    const next = screen.getByRole("tab", { name: "deploy-check · codexNeeds you" });
    expect(next).toHaveFocus();
    expect(next).not.toHaveAttribute("aria-describedby");
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("is not offered with one computer (no marks)", () => {
    render(<TabBar tabs={[tabs[0]!, { ...tabs[1]!, computer: main }]} activeId="a" onActivate={vi.fn()} onClose={vi.fn()} />);
    fireEvent.focus(screen.getByRole("tab", { name: /warp-fix/ }));
    expect(screen.queryByRole("tooltip")).toBeNull();
  });
});
