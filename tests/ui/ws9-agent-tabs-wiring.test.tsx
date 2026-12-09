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

  it("names the driving agent and lists its actions beside the tab when the run is known (Figma 20.3)", async () => {
    const { client } = fakeClient([{ computerId: "computer-1", tabId: "t1", agent: true, phase: "agent", revision: 2 }]);
    render(
      <BrowserApp
        platform="web"
        computers={[main]}
        renderStreamed={() => <p>stream</p>}
        agentTabsFor={() => client}
        agentRunFor={() => ({
          agentName: "ux-pass · codex",
          fromComputer: "Main computer",
          actions: [{ id: "a1", verb: "click", target: "Lemon orzo", detail: "now", state: "running" }],
        })}
      />,
    );

    expect((await screen.findByRole("status")).textContent).toBe("ux-pass · codex is driving this tab from Main computer");
    const panel = screen.getByRole("complementary", { name: "Agent actions" });
    expect(panel.textContent).toContain("click Lemon orzo now");
    // The column sits right of the page.
    expect(screen.getByText("stream").compareDocumentPosition(panel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("shows nothing for a computer without agent tabs", async () => {
    const { client } = fakeClient([]);
    render(<BrowserApp platform="web" computers={[main]} renderStreamed={() => <p>stream</p>} agentTabsFor={() => client} />);
    await screen.findByText("stream");
    await waitFor(() => expect(client.list).toHaveBeenCalled());
    expect(document.querySelector("[data-agent-tab]")).toBeNull();
  });
});
