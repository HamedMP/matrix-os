// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ProjectBoard } from "../../packages/ui/src/project-board/ProjectBoard";
import { createFixtureProjectBoardClient } from "../../packages/ui/src/project-board/fixture-client";

afterEach(cleanup);

function column(name: RegExp) {
  return screen.getByRole("region", { name });
}

describe("ProjectBoard", () => {
  it("shows the five columns with their cards and keeps canceled behind a filter", async () => {
    render(<ProjectBoard client={createFixtureProjectBoardClient({ latencyMs: 0 })} />);
    await screen.findByRole("region", { name: /^Backlog/ });
    for (const name of [/^Backlog/, /^To do/, /^In progress/, /^In review/, /^Done/]) expect(column(name)).toBeTruthy();
    expect(screen.queryByRole("region", { name: /^Canceled/ })).toBeNull();
    expect(within(column(/^In progress/)).getByRole("button", { name: /MOS-30: Move project tasks to owner Postgres/ })).toBeTruthy();
    expect(screen.queryByText("Custom board columns")).toBeNull();
  });

  it("moves a card with Alt+Arrow and snaps it back with a generic notice when the move fails", async () => {
    const client = createFixtureProjectBoardClient({ latencyMs: 0 });
    render(<ProjectBoard client={client} />);
    const card = await screen.findByRole("button", { name: /MOS-26: Billing page/ });
    fireEvent.keyDown(card, { key: "ArrowRight", altKey: true });
    await waitFor(() => expect(within(column(/^In progress/)).queryByRole("button", { name: /MOS-26/ })).toBeTruthy());
    expect((await client.getTask("task_fixture_26")).status).toBe("in_progress");

    client.setSimulateFailure(true);
    const moved = within(column(/^In progress/)).getByRole("button", { name: /MOS-26/ });
    await act(async () => { fireEvent.keyDown(moved, { key: "ArrowRight", altKey: true }); });
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", expect.stringContaining("back where it was"));
    expect(within(column(/^In progress/)).getByRole("button", { name: /MOS-26/ })).toBeTruthy();
    expect((await client.getTask("task_fixture_26")).status).toBe("in_progress");
  });

  it("opens a task over the board and closes it with Escape", async () => {
    render(<ProjectBoard client={createFixtureProjectBoardClient({ latencyMs: 0 })} />);
    fireEvent.click(await screen.findByRole("button", { name: /MOS-31: PR checks roll-up/ }));
    const sheet = await screen.findByRole("dialog", { name: /MOS-31: PR checks roll-up on cards/ });
    expect(await within(sheet).findByText("Looks good, approving.")).toBeTruthy();
    expect(column(/^In review/)).toBeTruthy();
    fireEvent.keyDown(sheet, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: /MOS-31/ })).toBeNull();
  });

  it("starts a chat from the task and shows it as a labelled placeholder session", async () => {
    const client = createFixtureProjectBoardClient({ latencyMs: 0 });
    render(<ProjectBoard client={client} />);
    fireEvent.click(await screen.findByRole("button", { name: /MOS-23: Clean up worktree/ }));
    const sheet = await screen.findByRole("dialog", { name: /MOS-23/ });
    fireEvent.click(within(sheet).getByRole("button", { name: "Start chat" }));
    expect(await within(sheet).findByText(/Prototype placeholder/)).toBeTruthy();
    expect((await client.getTask("task_fixture_23")).status).toBe("in_progress");
  });

  it("shows the empty state with both calls to action", async () => {
    render(<ProjectBoard client={createFixtureProjectBoardClient({ latencyMs: 0, empty: true })} onImportLinear={() => {}} />);
    const empty = await screen.findByTestId("project-board-empty");
    expect(within(empty).getByText("No tasks yet")).toBeTruthy();
    expect(within(empty).getByRole("button", { name: "New task" })).toBeTruthy();
    expect(within(empty).getByRole("button", { name: "Import from Linear" })).toBeTruthy();
  });
});
