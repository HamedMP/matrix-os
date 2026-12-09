// @vitest-environment gateway-renderer
import React from "react";
import "@testing-library/jest-dom/vitest";
import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { createAgentsFixtureStore } from "../../../packages/ui/src/agents/agents-fixture";
import { connectionDetail, SwarmOverview } from "../../../packages/ui/src/agents/SwarmOverview";
import { registerSwarmStudio } from "../../../packages/ui/src/agents/register-swarm";
import { studioCommands, tabSurfaces } from "../../../packages/ui/src/studio/registry/registries";

// The approval card is the real one elsewhere (approvals-ui); here it stands in so Swarm's own layout is what's tested.
const approvalCard = vi.hoisted(() => ({ on: false }));
vi.mock("../../../packages/ui/src/agents/inbox-actions", async (original) => ({
  ...(await original<object>()),
  approvalFor: () => (approvalCard.on ? <section aria-label="Approval">Run pnpm install</section> : undefined),
}));

// Outcome (Figma 5.2): every agent on every computer in one list, grouped by computer, filterable by status
// and name; a waiting agent shows its question inline and can be answered or opened from the row.
// Faults detected: agents from another computer missing, the status filter or search not narrowing the list,
// and a reply going to the wrong agent or nowhere.
describe("Swarm overview (5.2)", () => {
  it("groups agents by computer, filters them, and replies to a waiting agent inline", async () => {
    const store = createAgentsFixtureStore();
    try {
      await waitFor(() => expect(store.getSnapshot().every((computer) => computer.status === "ready" && computer.nodesStatus === "ready")).toBe(true));
      const open = vi.fn();
      const send = vi.spyOn(store.clientFor("primary")!.nodes, "send");
      render(<SwarmOverview store={store} onOpen={open} />);
      expect(screen.getByRole("region", { name: "build-server" })).toBeVisible();
      expect(within(screen.getByRole("region", { name: "This Mac" })).getByText("docs-sync")).toBeVisible();
      fireEvent.click(screen.getByRole("radio", { name: /Needs you/ }));
      expect(screen.queryByText("docs-sync")).toBeNull();
      const question = screen.getByRole("group", { name: "ux-pass needs you" });
      expect(within(question).getByText("Wants to edit 3 files in shell/src/components")).toBeVisible();
      fireEvent.change(within(question).getByRole("textbox", { name: "Reply to ux-pass" }), { target: { value: "Yes, go ahead" } });
      await act(async () => { fireEvent.keyDown(within(question).getByRole("textbox", { name: "Reply to ux-pass" }), { key: "Enter" }); });
      expect(send).toHaveBeenCalledWith(expect.stringContaining("ux-pass"), "Yes, go ahead");
      fireEvent.click(within(question).getByRole("button", { name: "Jump to ux-pass" }));
      expect(open).toHaveBeenCalledWith(expect.objectContaining({ kind: "terminal" }), expect.objectContaining({ computerId: "primary" }));
      fireEvent.click(screen.getByRole("radio", { name: /All/ }));
      fireEvent.change(screen.getByRole("searchbox", { name: "Filter agents" }), { target: { value: "perf" } });
      expect(screen.getByText("perf-trace")).toBeVisible();
      expect(screen.queryByText("fix-ci")).toBeNull();
    } finally {
      store.stop();
    }
  });

  it("says how each computer is connected", () => {
    expect(connectionDetail({ connection: "live", latencyMs: 18.4 })).toBe("Connected · 18 ms");
    expect(connectionDetail({ connection: "reconnecting" })).toBe("Reconnecting");
  });

  // Figma 5.2: Swarm is its own Studio tab with ⌘K "Open Swarm". Fault detected: Swarm reachable only inside Agents.
  it("registers a Swarm tab and an Open Swarm command that opens it", () => {
    const openTab = vi.fn();
    registerSwarmStudio({ openTab } as never, { store: () => createAgentsFixtureStore(), onOpen: vi.fn(), flag: "studio_v2_agents", computerId: "computer:primary" });
    expect(tabSurfaces.get("builtin:__swarm__")?.title).toBe("Swarm");
    studioCommands.get("agents.swarm.open")!.run();
    expect(openTab).toHaveBeenCalledWith({ kind: "builtin", computerId: "computer:primary", path: "__swarm__" }, { title: "Swarm", focus: true });
  });

  // Figma 5.2: a waiting approval shows its command once, in the approval card. Fault detected: the prompt
  // line repeated above the card's own command.
  it("shows an approval's prompt only in its approval card", async () => {
    const store = createAgentsFixtureStore();
    approvalCard.on = true;
    try {
      await waitFor(() => expect(store.getSnapshot().every((computer) => computer.nodesStatus === "ready")).toBe(true));
      render(<SwarmOverview store={store} onOpen={vi.fn()} />);
      const question = screen.getByRole("group", { name: "ux-pass needs you" });
      expect(within(question).getByRole("region", { name: "Approval" })).toBeVisible();
      expect(within(question).queryByText("Wants to edit 3 files in shell/src/components")).toBeNull();
    } finally {
      approvalCard.on = false;
      store.stop();
    }
  });
});
