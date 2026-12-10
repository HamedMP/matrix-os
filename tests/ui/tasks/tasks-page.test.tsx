// @vitest-environment jsdom
// Outcome: Studio Tasks (Figma 3e.5) lists what is assigned to the person from connected Linear and
// GitHub sources, shows which agent is on each, and starts one where none is. Faults detected: rows
// that drift from the source data, a source chip that filters the wrong tasks, search that misses,
// "Start agent" that doesn't start or hides a failure, an agent row without "Open", and a page with no
// sources that doesn't say how to connect one.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createFixtureTaskClient } from "../../../packages/ui/src/tasks/fixture-client.js";
import { TasksPage } from "../../../packages/ui/src/tasks/TasksPage.js";

afterEach(cleanup);

function renderPage(client = createFixtureTaskClient()) {
  const handlers = { onBack: vi.fn(), onOpen: vi.fn(), onConnectSource: vi.fn() };
  render(<TasksPage client={client} {...handlers} />);
  return { client, ...handlers };
}

const row = (key: string) => screen.findByRole("listitem", { name: new RegExp(`^${key} `) });

describe("Tasks (3e.5)", () => {
  it("lists assigned tasks with their source key, project, state and agent", async () => {
    const { onOpen } = renderPage();
    expect(screen.getByRole("heading", { name: "Tasks" })).toBeInTheDocument();
    expect(screen.getByText("assigned to you")).toBeInTheDocument();
    const working = await row("ENG-742");
    expect(within(working).getByText("Search terminal output across machines")).toBeInTheDocument();
    expect(within(working).getByText("matrix-os · In progress")).toBeInTheDocument();
    expect(within(working).getByText("claude working")).toBeInTheDocument();
    fireEvent.click(within(working).getByRole("button", { name: "Open" }));
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: "ENG-742" }));
    expect(within(await row("ENG-732")).getByText("codex needs you")).toBeInTheDocument();
    expect(within(await row("#3761")).getByRole("button", { name: "Start agent" })).toBeInTheDocument();
    expect(screen.getByText("Creates branch, terminal, and linked chat.")).toBeInTheDocument();
  });

  it("narrows by source and by search", async () => {
    renderPage();
    await row("ENG-742");
    fireEvent.click(screen.getByRole("button", { name: "GitHub · matrix-os" }));
    expect(screen.getByRole("button", { name: "GitHub · matrix-os" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getAllByRole("listitem").map((li) => li.getAttribute("aria-label"))).toEqual(["#3761 Sidebar rows lose status after reconnect"]);
    fireEvent.click(screen.getByRole("button", { name: "All" }));
    fireEvent.change(screen.getByRole("searchbox", { name: "Search tasks" }), { target: { value: "kiki" } });
    expect(screen.getAllByRole("listitem")).toHaveLength(1);
    expect(screen.getByRole("listitem", { name: /^ENG-724 / })).toBeInTheDocument();
  });

  it("starts an agent on a task and then offers Open", async () => {
    const { client } = renderPage();
    const start = vi.spyOn(client, "startAgent");
    const task = await row("ENG-733");
    await act(async () => { fireEvent.click(within(task).getByRole("button", { name: "Start agent" })); });
    expect(start).toHaveBeenCalledWith("ENG-733");
    expect(within(task).getByText("claude working")).toBeInTheDocument();
    expect(within(task).getByRole("button", { name: "Open" })).toBeInTheDocument();
  });

  it("says when an agent couldn't start, and keeps Start agent", async () => {
    const client = { ...createFixtureTaskClient(), startAgent: async () => { throw new Error("busy"); } };
    renderPage(client);
    const task = await row("ENG-733");
    await act(async () => { fireEvent.click(within(task).getByRole("button", { name: "Start agent" })); });
    expect(within(task).getByRole("alert")).toHaveTextContent("Couldn’t start an agent. Try again.");
    expect(within(task).getByRole("button", { name: "Start agent" })).toBeEnabled();
  });

  // Spec 2797: issues read from Linear or GitHub have no board task yet, so Start agent would fail. They link out instead.
  it("links a Linear or GitHub issue to its page instead of offering Start agent", async () => {
    const issue = { id: "linear:ENG-750", sourceId: "linear-eng", key: "ENG-750", title: "Fix search", project: "Studio", state: "Todo", agent: null,
      url: "https://linear.app/acme/issue/ENG-750" };
    const client = { ...createFixtureTaskClient(), list: async () => ({ items: [issue] }) };
    renderPage(client);
    const task = await row("ENG-750");
    expect(within(task).queryByRole("button", { name: "Start agent" })).toBeNull();
    const link = within(task).getByRole("link", { name: "View issue" });
    expect(link).toHaveAttribute("href", "https://linear.app/acme/issue/ENG-750");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
  });

  it("asks to connect a source when none is connected", async () => {
    const { onConnectSource } = renderPage(createFixtureTaskClient("none"));
    expect(await screen.findByRole("heading", { name: "Connect Linear or GitHub" })).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole("button", { name: "Connect source" }).at(-1)!);
    expect(onConnectSource).toHaveBeenCalled();
  });
});
