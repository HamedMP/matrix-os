// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BrowserRun } from "@matrix-os/contracts/browser-runs";
import { AgentRunView } from "../../packages/ui/src/browser-app/AgentRunView";
import { createBrowserRunsFixtureClient } from "../../packages/ui/src/browser-runs";
import type { BrowserViewSocket } from "../../packages/ui/src/browser-runs/use-live-frame";

/**
 * Figma 20.3 (3114:61836) on Electron: the Browser shows the window an agent run drives through the live
 * view: the banner names the agent and its computer, Observe shows the live screen, Take control hands the
 * page to the owner (the same input surface as Browser runs), and the steps column sits beside it.
 */
const now = () => new Date("2026-12-09T10:00:00.000Z");
const TICKET = { ticket: "A".repeat(43), expiresAt: "2026-12-09T12:01:00.000Z" };
let socket: BrowserViewSocket;

beforeEach(() => {
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: vi.fn(() => "blob:frame-1"), revokeObjectURL: vi.fn() }));
  socket = { binaryType: "blob", onmessage: null, onclose: null, close: vi.fn(), send: vi.fn() };
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

async function runIn(state: BrowserRun["state"]) {
  const client = createBrowserRunsFixtureClient({ now });
  let run = (await client.list({ limit: 100 })).runs.find((candidate) => candidate.state === "browsing")!;
  if (state === "owner_control") run = await client.takeControl({ runId: run.runId, baseRevision: run.revision });
  return { client, run };
}

describe("AgentRunView (20.3)", () => {
  it("observes: names the agent and its computer, streams the screen, and offers Take control", async () => {
    const { client, run } = await runIn("browsing");
    const onAction = vi.fn();
    render(<AgentRunView run={run} client={client} openStream={async () => TICKET} connect={() => socket} onAction={onAction} />);
    expect(screen.getByRole("status").textContent).toBe(`${run.actorLabel} is driving this tab from ${run.computerName}`);
    expect(screen.getByRole("complementary", { name: "Agent steps" })).toBeTruthy();
    await vi.waitFor(() => expect(socket.onmessage).not.toBeNull());
    act(() => { socket.onmessage?.({ data: new Blob([new Uint8Array([0xff, 0xd8])]) }); });
    expect(screen.getByRole("img", { name: `${run.actorLabel}'s browser on ${run.computerName}` }).getAttribute("src")).toBe("blob:frame-1");
    // Observing never sends input to the agent's page.
    expect(screen.queryByRole("application")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Take control" }));
    expect(onAction).toHaveBeenCalledWith("take_control", run);
  });

  it("in control: the live screen takes the owner's input, and Hand back returns it", async () => {
    const { client, run } = await runIn("owner_control");
    const onAction = vi.fn();
    render(<AgentRunView run={run} client={client} openStream={async () => TICKET} connect={() => socket} onAction={onAction} />);
    expect(screen.getByRole("application", { name: "Agent browser, you have control" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Hand back" }));
    expect(onAction).toHaveBeenCalledWith("hand_back", run);
  });

  it("without a live view it still shows the banner and steps, with a placeholder for the screen", async () => {
    const { client, run } = await runIn("browsing");
    render(<AgentRunView run={run} client={client} openStream={undefined} connect={undefined} onAction={vi.fn()} />);
    expect(screen.getByRole("status")).toBeTruthy();
    expect(screen.getByText("The agent's screen appears here")).toBeTruthy();
  });
});
