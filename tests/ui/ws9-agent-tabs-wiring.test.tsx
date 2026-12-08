// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BrowserAgentTabEvent } from "@matrix-os/contracts";
import { BrowserApp, type BrowserAgentTabsClient, type BrowserComputer } from "../../packages/ui/src/browser-app";

/**
 * WS-9 C4 (spec 2787 B-9): a computer whose Chrome has agent tabs shows the Agent banner above
 * its streamed view, follows the phase live, and Take control / Hand back go through the client.
 */
function fakeClient(initial: BrowserAgentTabEvent[]) {
  let push: ((event: BrowserAgentTabEvent) => void) | null = null;
  const tab = (phase: BrowserAgentTabEvent["phase"], revision: number): BrowserAgentTabEvent => ({ computerId: "computer-1", tabId: "t1", agent: true, phase, revision });
  const client: BrowserAgentTabsClient = {
    list: vi.fn(async () => ({ revision: initial.at(-1)?.revision ?? 0, tabs: initial })),
    takeControl: vi.fn(async () => tab("human", 10)),
    handBack: vi.fn(async () => tab("agent", 12)),
    subscribe: vi.fn((onEvent, options) => new Promise<void>((resolve) => {
      push = onEvent;
      options?.signal?.addEventListener("abort", () => resolve());
    })),
  };
  return { client, emit: (event: BrowserAgentTabEvent) => push?.(event), tab };
}

describe("Agent tabs in the Browser", () => {
  afterEach(cleanup);
  const main: BrowserComputer = { id: "computer:main", name: "Main computer", kind: "cloud", status: "online", streamed: true };

  it("shows the banner while the computer has agent tabs, follows the phase, and takes and hands back control", async () => {
    const { client, emit, tab } = fakeClient([{ computerId: "computer-1", tabId: "t1", agent: true, phase: "agent", revision: 2 }]);
    render(<BrowserApp platform="web" computers={[main]} renderStreamed={() => <p>stream</p>} agentTabsFor={() => client} />);
    expect((await screen.findByRole("status")).textContent).toContain("An agent is using this tab on Main computer");
    fireEvent.click(screen.getByRole("button", { name: "Take control" }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toContain("You have control"));
    expect(client.takeControl).toHaveBeenCalledWith("t1");
    // A stale event from the feed doesn't undo the newer state.
    act(() => emit(tab("pausing", 3)));
    expect(screen.getByRole("status").textContent).toContain("You have control");
    fireEvent.click(screen.getByRole("button", { name: "Hand back" }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toContain("An agent is using this tab"));
    // The agent finishes: an idle event removes the tab and the banner goes.
    act(() => emit(tab("idle", 13)));
    await waitFor(() => expect(document.querySelector("[data-agent-tab]")).toBeNull());
  });

  it("shows nothing for a computer without agent tabs", async () => {
    const { client } = fakeClient([]);
    render(<BrowserApp platform="web" computers={[main]} renderStreamed={() => <p>stream</p>} agentTabsFor={() => client} />);
    await screen.findByText("stream");
    await waitFor(() => expect(client.list).toHaveBeenCalled());
    expect(document.querySelector("[data-agent-tab]")).toBeNull();
  });

  it("keeps a finished agent tab gone when a delayed control response arrives", async () => {
    const active: BrowserAgentTabEvent = { computerId: "computer-1", tabId: "t1", agent: true, phase: "agent", revision: 2 };
    const { client, emit, tab } = fakeClient([active]);
    const takeover = Promise.withResolvers<BrowserAgentTabEvent>();
    vi.mocked(client.takeControl).mockReturnValueOnce(takeover.promise);
    render(<BrowserApp platform="web" computers={[main]} renderStreamed={() => <p>stream</p>} agentTabsFor={() => client} />);

    await screen.findByRole("status");
    fireEvent.click(screen.getByRole("button", { name: "Take control" }));
    act(() => emit(tab("idle", 11)));
    await waitFor(() => expect(document.querySelector("[data-agent-tab]")).toBeNull());

    await act(async () => { takeover.resolve(tab("human", 10)); });
    expect(document.querySelector("[data-agent-tab]")).toBeNull();
  });

  it("ignores an old list that resolves after reconnecting to a new client", async () => {
    const previous = fakeClient([]);
    const delayed = Promise.withResolvers<Awaited<ReturnType<BrowserAgentTabsClient["list"]>>>();
    vi.mocked(previous.client.list).mockReturnValueOnce(delayed.promise);
    const next = fakeClient([]);
    const props = { platform: "web" as const, computers: [main], renderStreamed: () => <p>stream</p> };
    const page = render(<BrowserApp {...props} agentTabsFor={() => previous.client} />);
    await waitFor(() => expect(previous.client.list).toHaveBeenCalledOnce());

    page.rerender(<BrowserApp {...props} agentTabsFor={() => next.client} />);
    await waitFor(() => expect(next.client.subscribe).toHaveBeenCalledOnce());
    await act(async () => { delayed.resolve({ revision: 2, tabs: [previous.tab("agent", 2)] }); });
    expect(document.querySelector("[data-agent-tab]")).toBeNull();
    expect(previous.client.subscribe).not.toHaveBeenCalled();
  });
});
