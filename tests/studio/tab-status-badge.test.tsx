// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Status, TabBar, type TabView } from "@matrix-os/ui/studio";

// Hamed 2026-12-13: a tab's blue dot read like an unread message. Working is Figma Status 3030:9's spinner, not a
// dot, and every status names its state on hover. Faults caught: a static dot for Working, no hover name.
afterEach(cleanup);

describe("status marks", () => {
  it("draws a Working tab as a spinner and names each tab status on hover", () => {
    const computer = { name: "Main computer", kind: "matrix", connection: "connected" } as const;
    const tabs: TabView[] = [
      { id: "a", title: "worker", kind: "terminal", badge: "working", computer },
      { id: "b", title: "review", kind: "terminal", badge: "needs-you", computer },
    ];
    render(<TabBar tabs={tabs} activeId="a" onActivate={vi.fn()} onClose={vi.fn()} />);
    const working = screen.getByRole("img", { name: "Working" });
    expect(working.querySelector(".st-status-dot")).toBeNull();
    expect(working).toHaveAttribute("title", "Working");
    expect(screen.getByRole("img", { name: "Needs you" })).toHaveAttribute("title", "Needs you");
  });

  it("spins Working in compact lists too", () => {
    render(<Status status="working" dot />);
    expect(screen.getByRole("img", { name: "Working" }).querySelector(".st-status-dot")).toBeNull();
  });
});
