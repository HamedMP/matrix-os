// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SpaceChip } from "../../packages/ui/src/terminal-pane-layout/TerminalTabBar";

// Hamed 2026-12-13: the space chip above a terminal was a label you couldn't click. With a host action it opens
// that space; without one it stays a status label. Faults caught: no way into the space, a dead button.
afterEach(cleanup);

describe("space chip", () => {
  it("opens its space when the host can", () => {
    const onOpen = vi.fn();
    render(<SpaceChip space={{ label: "factory", machine: "ci", color: "#3b82f6", onOpen }} />);
    fireEvent.click(screen.getByRole("button", { name: /^Open .*factory/ }));
    expect(onOpen).toHaveBeenCalledOnce();
  });

  it("stays a label without a host action", () => {
    render(<SpaceChip space={{ label: "factory", machine: "ci", color: "#3b82f6" }} />);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getByRole("status")).toBeInTheDocument();
  });
});
