// @vitest-environment jsdom
// Outcome: in both hosts the Schedules rail item (after Brain) and the Tasks rail item (under "Not pinned") open
// their pages as tabs on their own rails (D68), Back to app closes the page, and a run or task opens its own chat.
// Faults detected: entries shown without their flags, Tasks pinned by default, pages selecting another rail,
// Back to app leaving the tab open, and a run opening Matrix Chat instead of the chat it reported to.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { StudioTabRef } from "@matrix-os/contracts/studio";
import { createActions, railItems, resolveTabSurface, studioCommands, tabSurfaceMeta, tabSurfaces, type StudioHost } from "@matrix-os/ui/studio";
import { createFixtureScheduleClient } from "../../../packages/ui/src/schedules/fixture-client.js";
import { registerSchedulesStudio, SCHEDULES_PATH, TASKS_PATH } from "../../../packages/ui/src/schedules/studio-registration.js";
import { createFixtureTaskClient } from "../../../packages/ui/src/tasks/fixture-client.js";

// jsdom has no modal <dialog>; the shared Dialog drives showModal/close.
beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) { this.removeAttribute("open"); };
});
let undo: (() => void) | null = null;
afterEach(() => { cleanup(); undo?.(); undo = null; railItems.clear(); tabSurfaces.clear(); studioCommands.clear(); createActions.clear(); });

function register(schedules = createFixtureScheduleClient("studio")) {
  const opened: { ref: StudioTabRef; title?: string }[] = [];
  const host: StudioHost = { openTab: (ref, o) => { opened.push({ ref, title: o?.title }); }, openSettings: vi.fn() };
  const closeTab = vi.fn();
  undo = registerSchedulesStudio(host, { schedules, tasks: createFixtureTaskClient(), closeTab, computerId: () => "local" });
  return { opened, closeTab, host };
}
const page = (path: string) => {
  const ref: StudioTabRef = { kind: "builtin", computerId: "local", path };
  const Surface = resolveTabSurface(ref)!.component;
  render(<Surface tabId="tab-9" tabRef={ref} active />);
};

describe("Schedules and Tasks in Studio", () => {
  it("adds Schedules after Brain and Tasks unpinned, each behind its flag and on its own rail", () => {
    const { opened } = register();
    expect(railItems.get("schedules")).toMatchObject({ flag: "studio_v2_schedules" });
    expect(railItems.get("schedules")!.defaultHidden).toBeFalsy();
    expect(railItems.get("tasks")).toMatchObject({ flag: "studio_v2_tasks", defaultHidden: true });
    railItems.get("schedules")!.onSelect!();
    railItems.get("tasks")!.onSelect!();
    expect(opened.map((o) => (o.ref.kind === "builtin" ? o.ref.path : ""))).toEqual([SCHEDULES_PATH, TASKS_PATH]);
    expect(tabSurfaceMeta(opened[0]!.ref).railId).toBe("schedules");
    expect(tabSurfaceMeta(opened[1]!.ref).railId).toBe("tasks");
  });

  it("offers Open Schedules and Open Tasks in the palette, behind the same flags", () => {
    const { opened } = register();
    const open = (title: string) => studioCommands.list().find((c) => c.title === title)!;
    expect(open("Open Schedules").flag).toBe("studio_v2_schedules");
    expect(open("Open Tasks").flag).toBe("studio_v2_tasks");
    open("Open Tasks").run();
    expect(opened.at(-1)!.ref).toMatchObject({ kind: "builtin", path: TASKS_PATH });
  });

  it("New… › New schedule (Figma L7.1, last group) opens Schedules with the New schedule dialog, once per pick", async () => {
    const { opened } = register();
    const action = createActions.get("schedules.new")!;
    expect(action).toMatchObject({ label: "New schedule", group: "file", flag: "studio_v2_schedules" });
    act(() => action.run());
    expect(opened.at(-1)!.ref).toMatchObject({ kind: "builtin", path: SCHEDULES_PATH });
    page(SCHEDULES_PATH);
    expect(await screen.findByRole("dialog", { name: "New schedule" })).toBeInTheDocument();
    fireEvent.click(within(screen.getByRole("dialog", { name: "New schedule" })).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog", { name: "New schedule" })).not.toBeInTheDocument();
    // Reopening the page later does not reopen the dialog; picking New schedule again does, on the open page.
    cleanup();
    page(SCHEDULES_PATH);
    await screen.findByRole("button", { name: "New schedule" });
    expect(screen.queryByRole("dialog", { name: "New schedule" })).not.toBeInTheDocument();
    act(() => action.run());
    expect(await screen.findByRole("dialog", { name: "New schedule" })).toBeInTheDocument();
  });

  it("opens Schedules and Tasks as full pages (Figma 3e: no sidebar or tab strip), like Agents", () => {
    register();
    for (const path of [SCHEDULES_PATH, TASKS_PATH]) expect(tabSurfaceMeta({ kind: "builtin", computerId: "local", path }).page).toBe(true);
  });

  it("Back to app uses the host's page back, and closes the tab only where the host gives none", async () => {
    const { closeTab } = register();
    const onBack = vi.fn();
    const ref: StudioTabRef = { kind: "builtin", computerId: "local", path: SCHEDULES_PATH };
    const Surface = resolveTabSurface(ref)!.component;
    const { unmount } = render(<Surface tabId="tab-9" tabRef={ref} active onBack={onBack} />);
    fireEvent.click(await screen.findByRole("button", { name: "Back to app" }));
    expect(onBack).toHaveBeenCalled();
    expect(closeTab).not.toHaveBeenCalled();
    unmount();
    page(SCHEDULES_PATH);
    fireEvent.click(await screen.findByRole("button", { name: "Back to app" }));
    expect(closeTab).toHaveBeenCalledWith("tab-9");
  });

  it("opens the chat a run reported to, and Matrix Chat when there is none", async () => {
    const fixture = createFixtureScheduleClient("studio");
    const runs = await fixture.runs();
    const schedules = { ...fixture, runs: async () => ({ items: runs.items.map((r, i) => (i === 2 ? { ...r, chatId: "chat_brief" } : r)) }) };
    const { opened } = register(schedules);
    page(SCHEDULES_PATH);
    fireEvent.click(await screen.findByRole("tab", { name: "Runs" }));
    const brief = await screen.findByRole("row", { name: /^Morning brief/ });
    await act(async () => { fireEvent.click(within(brief).getByRole("button", { name: "Open" })); });
    fireEvent.click(within(screen.getByRole("row", { name: /^Inbox triage/ })).getByRole("button", { name: "Open" }));
    expect(opened.map((o) => o.ref)).toEqual([
      { kind: "chat", computerId: "local", chatId: "chat_brief" },
      { kind: "builtin", computerId: "local", path: "__chat__" },
    ]);
  });
});
