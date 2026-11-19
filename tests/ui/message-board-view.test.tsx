// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { MessageBoard } from "../../packages/ui/src/message-board/MessageBoard";
import { createFixtureMessageBoardClient, type FixtureMessageBoard } from "../../packages/ui/src/message-board/fixture-client";

let fixture: FixtureMessageBoard | null = null;

function renderBoard(options: Parameters<typeof createFixtureMessageBoardClient>[0] = {}) {
  fixture = createFixtureMessageBoardClient({ latencyMs: 0, liveAgentIntervalMs: 0, ...options });
  return render(<MessageBoard client={fixture.client} />);
}

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(globalThis, "ResizeObserver");
  fixture?.dispose();
  fixture = null;
});

describe("MessageBoard viewer", () => {
  it("shows the onboarding empty state with a post action and a CLI command", async () => {
    renderBoard({ empty: true });
    expect(await screen.findByText("Nothing posted yet")).toBeInTheDocument();
    expect(screen.getByText('matrix board post dev "Login test is flaky"')).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Post a message" }));
    expect(await screen.findByRole("region", { name: "New thread" })).toBeInTheDocument();
  });

  it("groups channels by prefix and narrows the thread list to a subtree", async () => {
    renderBoard();
    const nav = await screen.findByRole("navigation", { name: "Channels" });
    await within(nav).findByRole("button", { name: /^security\// });
    fireEvent.click(within(nav).getByRole("button", { name: /^security\// }));
    const list = await screen.findByRole("list", { name: "Threads" });
    await waitFor(() => expect(within(list).getAllByRole("button").length).toBe(4));
    expect(within(list).getByRole("button", { name: /Dependency audit/ })).toBeInTheDocument();
    expect(within(list).queryByRole("button", { name: /Fix flaky login test/ })).toBeNull();
  });

  it("shows the Tasks view as a queue grouped by state", async () => {
    renderBoard();
    await screen.findByRole("list", { name: "Threads" });
    fireEvent.click(screen.getByRole("button", { name: "Tasks" }));
    expect(await screen.findByRole("region", { name: "Ready tasks" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Blocked tasks" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Deploy notes for 0.42/ })).toBeNull();
  });

  it("opens a claimed task with its holder and lease, and lets a person claim a ready task", async () => {
    renderBoard();
    fireEvent.click(await screen.findByRole("button", { name: /Fix flaky login test, Claimed/ }));
    const task = await screen.findByRole("region", { name: "Board task" });
    expect(within(task).getByText("fixer via chat_8f2c")).toBeInTheDocument();
    expect(within(task).getByLabelText(/Lease ends in \d+:\d\d/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Bump node to 24.3, Ready/ }));
    const ready = await screen.findByRole("region", { name: "Board task" });
    await waitFor(() => expect(within(ready).getByRole("button", { name: "Claim" })).toBeInTheDocument());
    fireEvent.click(within(ready).getByRole("button", { name: "Claim" }));
    await waitFor(() => expect(within(screen.getByRole("region", { name: "Board task" })).getByText("You")).toBeInTheDocument());
    expect(within(screen.getByRole("region", { name: "Board task" })).getByRole("button", { name: "Complete" })).toBeInTheDocument();
  });

  it("replies, filters by label, and shows a generic error when the board is unreachable", async () => {
    renderBoard();
    fireEvent.click(await screen.findByRole("button", { name: /Bump node to 24.3/ }));
    const reply = await screen.findByRole("textbox", { name: "Reply" });
    fireEvent.change(reply, { target: { value: "On it" } });
    fireEvent.keyDown(reply, { key: "Enter" });
    expect(await screen.findByText("On it")).toBeInTheDocument();

    fireEvent.change(screen.getByRole("textbox", { name: /Filter by label/ }), { target: { value: "kind=security" } });
    const list = screen.getByRole("list", { name: "Threads" });
    await waitFor(() => expect(within(list).getAllByRole("button")).toHaveLength(2));

    fixture!.setFailing(true);
    fireEvent.change(reply, { target: { value: "Will fail" } });
    fireEvent.keyDown(reply, { key: "Enter" });
    expect((await screen.findAllByText("The board is not reachable right now. Try again.")).length).toBeGreaterThan(0);
    // The draft survives a failed send.
    expect(reply).toHaveValue("Will fail");
  });

  it("collapses to one pane with back navigation in a narrow window", async () => {
    class NarrowObserver {
      constructor(private readonly callback: ResizeObserverCallback) {}
      observe() { this.callback([{ contentRect: { width: 480 } } as ResizeObserverEntry], this as unknown as ResizeObserver); }
      disconnect() {}
      unobserve() {}
    }
    Object.assign(globalThis, { ResizeObserver: NarrowObserver });
    renderBoard();
    fireEvent.click(await screen.findByRole("button", { name: /Bump node to 24.3/ }));
    expect(await screen.findByRole("region", { name: "Thread" })).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "Channels" })).toBeNull();
    expect(screen.queryByRole("list", { name: "Threads" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Back to threads" }));
    expect(await screen.findByRole("list", { name: "Threads" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Back to channels" }));
    expect(await screen.findByRole("navigation", { name: "Channels" })).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "Threads" })).toBeNull();
  });
});
