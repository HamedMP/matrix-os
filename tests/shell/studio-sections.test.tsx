// @vitest-environment jsdom
import React from "react";
import { cleanup, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const flags = new Set<string>();
vi.mock("@/components/studio/use-shell-studio-flags", () => ({
  useShellFlagLookup: () => (flag: string) => flags.has(flag),
}));

const { useCommandStore } = await import("@/stores/commands");
const { SECTION_DESKTOP_COMMANDS, useStudioSectionCommands } = await import("@/components/studio-sections/section-desktop-commands");
const { SectionWindow } = await import("@/components/studio-sections/SectionWindow");
const { builtinSurfaceFor } = await import("@/components/desktop/ws9-builtins");
await import("@/components/desktop/builtin-surface-mounts");
const { isRestorableBuiltInAppPath } = await import("@/lib/builtin-apps");

beforeEach(() => {
  flags.clear();
  useCommandStore.setState({ commands: new Map() });
});
afterEach(cleanup);

describe("Studio v2 section skeletons on Web Desktop / Web Canvas", () => {
  // Fault: a section's ⌘K entry (and so its window) appears before its flag is on.
  it("registers a section's ⌘K entry only while its flag is on, and it opens the built-in window", () => {
    const open = vi.fn();
    const { rerender } = renderHook(() => useStudioSectionCommands(open));
    expect(useCommandStore.getState().commands.size).toBe(0);
    flags.add("browser_agent_runs");
    rerender();
    const command = useCommandStore.getState().commands.get("app:__browser-runs__");
    expect(command?.label).toBe("Browser runs");
    command!.execute();
    expect(open).toHaveBeenCalledWith("__browser-runs__", "Browser runs");
  });

  it("mounts every section path as a restorable built-in window", () => {
    for (const command of SECTION_DESKTOP_COMMANDS) {
      expect(builtinSurfaceFor(command.path), command.path).not.toBeNull();
      expect(isRestorableBuiltInAppPath(command.path), command.path).toBe(true);
    }
  });

  it("shows a notice instead of the surface when a restored window's flag is off", () => {
    render(<SectionWindow flag="browser_agent_runs" title="Browser runs"><p>surface</p></SectionWindow>);
    expect(screen.getByText("Browser runs is off")).toBeTruthy();
    expect(screen.queryByText("surface")).toBeNull();
    cleanup();
    flags.add("browser_agent_runs");
    render(<SectionWindow flag="browser_agent_runs" title="Browser runs"><p>surface</p></SectionWindow>);
    expect(screen.getByText("surface")).toBeTruthy();
  });
});
