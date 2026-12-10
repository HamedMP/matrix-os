// @vitest-environment gateway-renderer
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AgentsPage } from "../../../packages/ui/src/agents/AgentsPage";
import { registerAgentStatusSegments } from "../../../packages/ui/src/agents/agent-status-segments";
import { createAgentsFixtureStore } from "../../../packages/ui/src/agents/agents-fixture";
import { createAgentsInboxStore } from "../../../packages/ui/src/agents/inbox-store";
import { StatusBar } from "../../../packages/ui/src/studio/shell/StatusBar";
import { statusSegments } from "../../../packages/ui/src/studio/registry/registries";

afterEach(() => { cleanup(); statusSegments.clear(); });
const source = { getGeneration: () => 0, subscribe: () => () => {}, refresh: vi.fn(), stop: vi.fn() };

it("opens the counted Working groups and Needs you items on the full Agents page", async () => {
  const store = createAgentsFixtureStore();
  const shared = { store: () => store, reset: vi.fn() };
  const open = vi.fn();
  try {
    registerAgentStatusSegments(shared, source, open);
    registerAgentStatusSegments(shared, source, open);
    const bar = <StatusBar isFlagOn={() => true} />;
    const host = render(bar);
    const working = await screen.findByRole("button", { name: "4 working" });
    expect(await screen.findByRole("button", { name: "2 need you" })).toBeVisible();
    fireEvent.click(working);
    expect(open).toHaveBeenCalledOnce();
    host.rerender(<>{bar}<AgentsPage store={store} device="test" onOpen={vi.fn()} onBack={vi.fn()} /></>);
    expect(within(await screen.findByRole("list", { name: "Working" })).getAllByRole("listitem")).toHaveLength(4);
    expect(screen.queryByRole("list", { name: "Failed" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "2 need you" }));
    expect(open).toHaveBeenCalledTimes(2);
    expect(await screen.findByRole("heading", { name: "Needs you · 2" })).toBeVisible();
    expect(screen.queryByRole("heading", { name: "Finished" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Clear filter" }));
    expect(await screen.findByRole("heading", { name: "Finished" })).toBeVisible();
  } finally { store.stop(); }
});

it("registers both flagged right-side positions and hides each zero count", () => {
  const store = createAgentsInboxStore({ computers: [] });
  registerAgentStatusSegments({ store: () => store, reset: vi.fn() }, source, vi.fn());
  expect(statusSegments.get("agents-working")).toMatchObject({ side: "right", order: 10, flag: "studio_v2_agents" });
  expect(statusSegments.get("agents-needs-you")).toMatchObject({ side: "right", order: 20, flag: "studio_v2_agents" });
  render(<StatusBar isFlagOn={() => true} />);
  expect(screen.queryByText(/working|need you/i)).toBeNull();
  store.stop();
});
