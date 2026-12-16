// @vitest-environment jsdom
// Spec 2797 → Catalog (Agents and bots): agent.board, agent.status, bot.card
// and routine.card. Status words and colours are the owner's theme tokens.
// Faults caught: an agent filed under the wrong state, a status shown in a
// hard-coded word, a bot switch that is not a real labelled switch, routine
// figures that do not come from data.
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ViewNode } from "@matrix-os/contracts/blackboard";
import { BlockThemeProvider, BlockView, BUILT_IN_BLOCKS } from "../../../packages/blocks/src/index";

afterEach(cleanup);

function show(node: ViewNode, data: Record<string, unknown> = {}) {
  const definition = BUILT_IN_BLOCKS.find((block) => block.manifest.type === node.type)!;
  const onEvent = vi.fn();
  render(
    <BlockThemeProvider theme={{ preset: "night", status: { words: { idle: "resting" } } }}>
      <BlockView definition={definition} node={node} data={data} status="ready" width={720} onEvent={onEvent} />
    </BlockThemeProvider>,
  );
  return { onEvent };
}

describe("agent.board", () => {
  it("files agents under their status in the owner's words and opens them", () => {
    const { onEvent } = show(
      { id: "n_ab", type: "agent.board", actions: { agentSelect: { op: "view.open" } } },
      { agents: [{ id: "b", name: "Builder", status: "working" }, { id: "r", name: "Reviewer", status: "needs-you" }, { id: "s", name: "Scout", status: "working" }, { id: "p", name: "Planner", status: "idle" }, { id: "x", name: "Odd", status: "nonsense" }] },
    );
    const resting = screen.getByRole("list", { name: "resting" });
    expect(within(resting).getAllByRole("listitem").map((item) => item.textContent)).toEqual(["PPlanner", "OOdd"]);
    expect(within(screen.getByRole("list", { name: "working" })).getAllByRole("listitem")).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Reviewer" }));
    expect(onEvent).toHaveBeenCalledWith("agentSelect", { row: expect.objectContaining({ id: "r" }) });
  });
});

describe("agent.status", () => {
  it("shows the status word and colour from the theme with what the agent is doing", () => {
    show({ id: "n_as", type: "agent.status" }, { status: "idle", activity: "waiting for the next run" });
    const status = screen.getByRole("status");
    expect(status.textContent).toContain("resting");
    expect(status.textContent).toContain("waiting for the next run");
    expect(status.innerHTML).toContain("var(--status-idle)");
  });
});

describe("bot.card", () => {
  it("is switched on and off with a real labelled switch and lists its tools", () => {
    const { onEvent } = show({ id: "n_bc", type: "bot.card" }, { bot: { id: "brief", name: "Morning brief", schedule: "weekdays at 07:30", enabled: true, tools: ["calendar", "tasks"], summary: "Standup at 09:30." } });
    const toggle = screen.getByRole("switch", { name: "Morning brief" });
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(Number.parseInt(toggle.style.minHeight, 10)).toBeGreaterThanOrEqual(44);
    fireEvent.click(toggle);
    expect(onEvent).toHaveBeenCalledWith("toggle", { id: "brief", enabled: false });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(screen.getByText("calendar")).toBeTruthy();
    expect(screen.getByText("Standup at 09:30.")).toBeTruthy();
  });
});

describe("routine.card", () => {
  it("marks its days and shows the next run and run count from data", () => {
    show({ id: "n_rc", type: "routine.card" }, { routine: { name: "Weekly review", schedule: "every Mon 09:00", days: ["mon"], next: "2026-12-22T09:00:00Z", runs: 6 } });
    const days = screen.getByRole("list", { name: "Days" });
    const marked = within(days).getAllByRole("listitem").filter((item) => item.getAttribute("aria-current") === "true");
    expect(marked).toHaveLength(1);
    expect(screen.getByRole("article").textContent).toContain("next Dec 22 · ran 6 times");
  });
});
