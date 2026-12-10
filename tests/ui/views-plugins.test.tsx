// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BUILTIN_VIEW_SUMMARIES, type ViewList } from "@matrix-os/contracts/view-registry";
import { InstalledViews, viewDetailLine } from "../../packages/ui/src/views-plugins";

const list: ViewList = {
  items: BUILTIN_VIEW_SUMMARIES.map((view) => ({ ...view, enabled: true, isDefault: view.id === "studio", state: "ready" as const })),
  excluded: [],
};
afterEach(cleanup);

describe("Views & plugins · installed (21.2)", () => {
  it("shows Default on the default view and a switch on the others", () => {
    render(<InstalledViews views={list} onToggle={vi.fn(async () => undefined)} />);
    expect(screen.getByText("Default")).toBeTruthy();
    expect(screen.getAllByRole("switch").map((s) => s.getAttribute("aria-label"))).toEqual([
      "Canvas: enabled", "Desktop: enabled", "XP Classic: enabled", "Win11: enabled",
    ]);
    expect(screen.getByText("No installed views from other publishers yet")).toBeTruthy();
  });

  // Fault: a failed toggle silently snaps back, or the UI waits for the server before reacting.
  it("toggles optimistically and keeps the choice visible with the error on failure", async () => {
    let reject!: (error: Error) => void;
    const onToggle = vi.fn(() => new Promise<void>((_resolve, fail) => { reject = fail; }));
    render(<InstalledViews views={list} onToggle={onToggle} />);
    fireEvent.click(screen.getByLabelText("Win11: enabled"));
    expect(onToggle).toHaveBeenCalledWith("view:matrix.win11", false);
    expect(screen.getByLabelText("Win11: disabled")).toBeTruthy();
    await act(async () => { reject(new Error("Can't reach this computer")); });
    expect(screen.getByRole("alert").textContent).toBe("Can't reach this computer");
    expect(screen.getByLabelText("Win11: disabled")).toBeTruthy();
  });

  it("writes detail lines that never hide an empty count", () => {
    const sandboxed = { ...list.items[0]!, id: "view:acme.x", tier: "sandboxed" as const, publisher: "acme", version: "1.1", permissions: [] };
    expect(viewDetailLine(sandboxed)).toBe("acme (verified) · v1.1 · 0 permissions · up to date");
    expect(viewDetailLine(list.items[0]!)).toBe("Built-in");
  });
});
