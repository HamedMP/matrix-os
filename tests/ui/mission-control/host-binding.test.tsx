// @vitest-environment jsdom
import React from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentsMissionClient } from "@matrix-os/client";
import { MissionControlSurface, createMissionFixtureClient, setMissionClientResolver } from "../../../packages/ui/src/mission-control/index.js";

const now = () => new Date("2026-12-09T10:00:00.000Z");
afterEach(cleanup);

/** A host connection store like Electron's `useConnection`: the signed-in computer can appear, drop and switch. */
function fakeConnection() {
  let client: AgentsMissionClient | null = null;
  const listeners = new Set<() => void>();
  return {
    resolve: (_computerId: string) => client,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    set(next: AgentsMissionClient | null) {
      client = next;
      for (const listener of listeners) listener();
    },
  };
}

describe("host binding follows the connection (P2-6)", () => {
  // Fault: Electron keeps the dead client from first render, so Retry and reconnect never recover.
  it("re-resolves when the host connection appears or switches, without a manual Retry", async () => {
    const connection = fakeConnection();
    const undo = setMissionClientResolver(connection.resolve, connection.subscribe);
    render(<MissionControlSurface tabId="t1" tabRef={{ kind: "builtin", computerId: "local", path: "__mission-control__" }} active />);
    expect(await screen.findByText("Board unavailable")).toBeTruthy();
    act(() => connection.set(createMissionFixtureClient({ now })));
    expect((await screen.findAllByText("Studio v2 launch")).length).toBeGreaterThan(0);
    act(() => connection.set(createMissionFixtureClient({ now, scenario: "empty" })));
    expect(await screen.findByText("Your Board has no goals yet")).toBeTruthy();
    undo();
  });

  it("resolves the client for the tab's computer", async () => {
    const build = createMissionFixtureClient({ now });
    const resolve = vi.fn((computerId: string) => (computerId === "computer:build" ? build : null));
    const undo = setMissionClientResolver(resolve);
    render(<MissionControlSurface tabId="t2" tabRef={{ kind: "builtin", computerId: "computer:build", path: "__mission-control__" }} active />);
    expect((await screen.findAllByText("Studio v2 launch")).length).toBeGreaterThan(0);
    expect(resolve).toHaveBeenCalledWith("computer:build");
    undo();
  });
});
