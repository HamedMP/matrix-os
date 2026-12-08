// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ProjectBoard } from "../../packages/ui/src/project-board/ProjectBoard";
import { TaskAgentWorkingError } from "../../packages/ui/src/project-board/client";
import { boardTask, fakeBoardClient } from "./project-board-fake-client";

afterEach(cleanup);

describe("ProjectBoard with only archived tasks", () => {
  it("keeps the Show filter reachable so archived tasks can be brought back", async () => {
    const { client } = fakeBoardClient(() => [boardTask("t1", { title: "Old work", archivedAt: "2026-11-10T00:00:00.000Z" })]);
    render(<ProjectBoard client={client} />);

    expect(await screen.findByTestId("project-board-empty")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "No open tasks" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Show/ }));
    fireEvent.click(await screen.findByRole("option", { name: "Archived tasks" }));

    expect(await screen.findByText("Old work")).toBeTruthy();
    expect(screen.queryByTestId("project-board-empty")).toBeNull();
  });

  it("shows the plain empty state when the board has never had a task", async () => {
    const { client } = fakeBoardClient(() => []);
    render(<ProjectBoard client={client} />);

    expect(await screen.findByRole("heading", { name: "No tasks yet" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Show/ })).toBeNull();
  });
});

describe("ProjectBoard first open", () => {
  // Fault detected: every open fetched the active and the archived lists up front, so each
  // load cost two task requests per wave even when nobody looked at archived tasks.
  it("reads each resource once and leaves archived tasks until they are shown", async () => {
    const { client } = fakeBoardClient(() => [boardTask("t1", { title: "Live work" })]);
    render(<ProjectBoard client={client} />);
    expect(await screen.findByText("Live work")).toBeTruthy();
    expect(client.listTasks).toHaveBeenCalledTimes(1);
    expect(client.listTasks).toHaveBeenCalledWith({ includeArchived: false });
    expect(client.listMembers).toHaveBeenCalledTimes(1);
    expect(client.getSettings).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: /^Show/ }));
    fireEvent.click(await screen.findByRole("option", { name: "Archived tasks" }));
    await waitFor(() => expect(client.listTasks).toHaveBeenLastCalledWith({ includeArchived: true }));
  });
});

it("asks to confirm closing an archived task opened by id when its agent is working", async () => {
  const all = [boardTask("t1", { title: "Live" }), boardTask("t2", { title: "Old", archivedAt: "2026-11-10T00:00:00.000Z" })];
  const { client } = fakeBoardClient(() => all);
  client.listTasks.mockImplementation(async (options?: { includeArchived?: boolean }) => (options?.includeArchived ? all : all.slice(0, 1)));
  client.moveTask.mockRejectedValueOnce(new TaskAgentWorkingError());
  HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) { this.open = true; };
  render(<ProjectBoard client={client} detailsTaskId="t2" />);
  fireEvent.click((await screen.findByRole("dialog", { name: "MOS-2: Old" })).querySelector<HTMLElement>("aside button[aria-haspopup=listbox]")!);
  fireEvent.click(screen.getAllByRole("option", { name: /Done/ })[0]!);
  expect(await screen.findByRole("dialog", { name: "Agent still working" })).toBeTruthy();
});
