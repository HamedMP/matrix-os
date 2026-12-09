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

// Fault: the host's Agents inbox never reaches the Source control tab, so 3h.4 line comments can't be made;
// or a computer the inbox can't reach still shows a Comment action that goes nowhere.
it("offers line comments in the Source control tab only when the Agents inbox has a client for the computer", async () => {
  const { registerSourceControlStudio } = await import("../../../packages/ui/src/source-control/register-source-control-studio.js");
  const { createFixtureSourceControlPort } = await import("../../../packages/ui/src/source-control/source-control-port.js");
  const snapshot = [{ computerId: "local", nodes: { n1: { id: "n1", name: "fix-ci", harness: "claude", state: "live" } } }];
  const client = { reviewBatches: { create: vi.fn(), add: vi.fn(), get: vi.fn(), send: vi.fn() } };
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, clientFor: (id: string) => (id === "local" ? client : null) };
  registerSourceControlStudio({ openTab: vi.fn(), openSettings: vi.fn() }, () => createFixtureSourceControlPort(), { store: () => store as never });
  const Tab = resolveTabSurface(ref)!.component;
  const { unmount } = render(<Tab tabRef={ref} />);
  expect((await screen.findAllByRole("button", { name: /^Comment on line \d+$/ })).length).toBeGreaterThan(0);
  unmount();
  render(<Tab tabRef={{ ...ref, computerId: "elsewhere" }} />);
  await screen.findByText("No PR yet for fix-ci");
  expect(screen.queryByRole("button", { name: /^Comment on line \d+$/ })).toBeNull();
});

// Fault (Figma 83.7 "Changes 3"): the right-panel strip never says how many files changed until the tab is opened,
// or the count goes stale after a commit.
it("shows the changed-file count after Changes, before and after the tab is opened", async () => {
  const { registerSourceControlStudio } = await import("../../../packages/ui/src/source-control/register-source-control-studio.js");
  const { createFixtureSourceControlPort, SOURCE_CONTROL_PANEL_FIXTURE_STATUS } = await import("../../../packages/ui/src/source-control/source-control-port.js");
  const port = createFixtureSourceControlPort({ status: SOURCE_CONTROL_PANEL_FIXTURE_STATUS });
  registerSourceControlStudio({ openTab: vi.fn(), openSettings: vi.fn() }, () => port);
  const { fireEvent, waitFor } = await import("@testing-library/react");
  const { rerender } = render(<RightPanelHost tabId="other" onTabChange={() => undefined} width={380} isFlagOn={() => true} context={{ ...context, computerId: "count-a" }} />);
  await waitFor(() => expect(screen.getByRole("tab", { name: "Changes" }).textContent).toBe("Changes3"));
  rerender(<RightPanelHost tabId="changes" onTabChange={() => undefined} width={380} isFlagOn={() => true} context={{ ...context, computerId: "count-a" }} />);
  fireEvent.change(await screen.findByRole("textbox", { name: "Commit message" }), { target: { value: "Wait for close" } });
  fireEvent.click(screen.getByRole("button", { name: "Commit 3 files" }));
  await waitFor(() => expect(screen.getByRole("tab", { name: "Changes" }).textContent).toBe("Changes"));
});

// Fault (live QA, 3h.4): ⌘K "Source control" always opened on This Mac ("local"), which Web can't reach, so the
// Agents inbox had no client there and diff-line comments never appeared. It must open on the focused computer.
it("opens Source control from ⌘K on the focused computer, This Mac only when none is focused", async () => {
  const { registerSourceControlStudio } = await import("../../../packages/ui/src/source-control/register-source-control-studio.js");
  const { createFixtureSourceControlPort } = await import("../../../packages/ui/src/source-control/source-control-port.js");
  const { setActiveContext } = await import("../../../packages/ui/src/studio/registry/top-bar-slots.js");
  const host = { openTab: vi.fn(), openSettings: vi.fn() };
  registerSourceControlStudio(host, () => createFixtureSourceControlPort());
  const command = studioCommands.list().find((entry) => entry.id === "source-control.open")!;
  setActiveContext({ computerId: "computer:primary", projectId: null, tabId: null });
  command.run();
  expect(host.openTab).toHaveBeenLastCalledWith({ kind: "builtin", computerId: "computer:primary", path: "__source-control__" }, { title: "Source control" });
  setActiveContext({ computerId: null, projectId: null, tabId: null });
  command.run();
  expect(host.openTab).toHaveBeenLastCalledWith({ kind: "builtin", computerId: "local", path: "__source-control__" }, { title: "Source control" });
});

// Fault (live QA 3835b447f6, 3h.4): Studio names a Matrix computer `computer:<slot>`, but the Agents inbox keys it
// by `<slot>`, so the Web tab on `computer:primary` found no client and no diff line offered a Comment action.
it("finds the Agents inbox client of a Matrix computer by its slot", async () => {
  const { registerSourceControlStudio } = await import("../../../packages/ui/src/source-control/register-source-control-studio.js");
  const { createFixtureSourceControlPort } = await import("../../../packages/ui/src/source-control/source-control-port.js");
  const snapshot = [{ computerId: "primary", nodes: { n1: { id: "n1", name: "fix-ci", harness: "claude", state: "live" } } }];
  const client = { reviewBatches: { create: vi.fn(), add: vi.fn(), get: vi.fn(), send: vi.fn() } };
  const store = { subscribe: () => () => {}, getSnapshot: () => snapshot, clientFor: (id: string) => (id === "primary" ? client : null) };
  registerSourceControlStudio({ openTab: vi.fn(), openSettings: vi.fn() }, () => createFixtureSourceControlPort(), { store: () => store as never });
  const Tab = resolveTabSurface(ref)!.component;
  render(<Tab tabRef={{ ...ref, computerId: "computer:primary" }} />);
  expect((await screen.findAllByRole("button", { name: /^Comment on line \d+$/ })).length).toBeGreaterThan(0);
});
