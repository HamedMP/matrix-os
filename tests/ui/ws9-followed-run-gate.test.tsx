// @vitest-environment jsdom
import React from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FollowedRunGate } from "../../packages/ui/src/browser-app/FollowedRunGate";
import { createBrowserRunsFixtureClient, focusBrowserRun } from "../../packages/ui/src/browser-runs";

/**
 * 84.4 / 20.3 on Electron: after Take control names a run (focusBrowserRun), the Browser shows that run's
 * window (AgentRunView) instead of the owner's tabs, with a way back. Other runs, finished runs and no focus
 * leave the Browser as it was.
 */
const now = () => new Date("2026-12-09T10:00:00.000Z");
afterEach(cleanup);

async function setup() {
  const client = createBrowserRunsFixtureClient({ now });
  const runs = (await client.list({ limit: 100 })).runs;
  return { client, runs };
}

describe("FollowedRunGate", () => {
  it("shows the named run's window, and Back to your tabs returns to them", async () => {
    const { client, runs } = await setup();
    const run = runs.find((candidate) => candidate.state === "browsing")!;
    act(() => focusBrowserRun(run.runId));
    render(<FollowedRunGate client={client} openStream={undefined} connect={undefined}>{(covered) => <p data-covered={String(covered)}>owner tabs</p>}</FollowedRunGate>);
    expect(await screen.findByText(`${run.actorLabel} is driving this tab from ${run.computerName}`)).toBeTruthy();
    // The owner's tabs stay mounted (their pages aren't closed) but are covered: the host makes them inactive.
    const tabs = screen.getByText("owner tabs");
    expect(tabs.getAttribute("data-covered")).toBe("true");
    expect(tabs.parentElement!.getAttribute("aria-hidden")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Back to your tabs" }));
    expect(screen.getByText("owner tabs").getAttribute("data-covered")).toBe("false");
    expect(screen.queryByRole("button", { name: "Take control" })).toBeNull();
  });

  it("keeps the owner's tabs for a finished run or no named run", async () => {
    const { client, runs } = await setup();
    const done = runs.find((candidate) => candidate.state === "done")!;
    act(() => focusBrowserRun(done.runId));
    render(<FollowedRunGate client={client} openStream={undefined} connect={undefined}>{(covered) => <p data-covered={String(covered)}>owner tabs</p>}</FollowedRunGate>);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.getByText("owner tabs").getAttribute("data-covered")).toBe("false");
  });

  it("routes the banner's Take control to the run actions", async () => {
    const { client, runs } = await setup();
    const run = runs.find((candidate) => candidate.state === "browsing")!;
    const takeControl = vi.spyOn(client, "takeControl");
    act(() => focusBrowserRun(run.runId));
    render(<FollowedRunGate client={client} openStream={undefined} connect={undefined}>{(covered) => <p data-covered={String(covered)}>owner tabs</p>}</FollowedRunGate>);
    fireEvent.click(await screen.findByRole("button", { name: "Take control" }));
    await vi.waitFor(() => expect(takeControl).toHaveBeenCalledWith({ runId: run.runId, baseRevision: run.revision }));
  });
});
