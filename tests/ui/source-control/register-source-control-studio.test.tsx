// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  resolveTabSurface, RightPanelHost, rightPanelTabs, studioCommands, tabSurfaces, visibleEntries,
} from "../../../packages/ui/src/studio/index.js";
import { registerWebSourceControlStudio } from "../../../shell/src/components/source-control/register-source-control-studio.js";
import { registerDesktopSourceControlStudio } from "../../../desktop/src/renderer/src/features/source-control/register-source-control-studio.js";

afterEach(() => { cleanup(); rightPanelTabs.clear(); tabSurfaces.clear(); studioCommands.clear(); });

const context = { computerId: "local", projectPath: null, activeTab: null, openFile: vi.fn() };
const ref = { kind: "builtin" as const, computerId: "local", path: "__source-control__" };

// Fault: a host misses the Changes panel or Source control tab, registers twice, or shows them with studio_v2_chat off.
it.each([
  ["Web", registerWebSourceControlStudio],
  ["Electron", registerDesktopSourceControlStudio],
] as const)("registers Changes, the Source control tab and ⌘K once on %s, behind studio_v2_chat", async (_host, register) => {
  const host = { openTab: vi.fn(), openSettings: vi.fn() };
  register(host);
  register(host);
  expect(resolveTabSurface(ref)?.id).toBe("builtin:__source-control__");
  const command = studioCommands.list().filter((entry) => entry.id === "source-control.open");
  expect(command).toHaveLength(1);
  command[0]!.run();
  expect(host.openTab).toHaveBeenCalledWith(ref, { title: "Source control" });
  expect(visibleEntries(command, () => false)).toEqual([]);
  expect(visibleEntries(rightPanelTabs.list(), () => false)).toEqual([]);

  render(<RightPanelHost tabId="changes" onTabChange={() => undefined} width={380} isFlagOn={(flag) => flag === "studio_v2_chat"} context={context} />);
  expect(screen.getByRole("tab", { name: "Changes" }).getAttribute("aria-selected")).toBe("true");
  expect(await screen.findByText("fix-ci · 2 ahead of main")).toBeTruthy();
});
