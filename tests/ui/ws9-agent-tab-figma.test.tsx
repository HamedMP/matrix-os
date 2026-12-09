// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentTabBanner } from "../../packages/ui/src/browser-app/AgentTabBanner";
import { AgentActionsPanel } from "../../packages/ui/src/browser-app/AgentActionsPanel";

/**
 * Figma 20.3 `3114:61836`: an info-tinted banner names the agent and the computer it drives the tab
 * from, marks that you observe, and makes Take control the primary action; an Agent actions column
 * lists each step with its timing and state (`3114:61743`).
 */
afterEach(cleanup);

describe("agent-driven tab (Figma 20.3)", () => {
  it("names the agent and the computer it drives the tab from", () => {
    render(<AgentTabBanner phase="agent" computerName="build-server" agentName="ux-pass · codex" fromComputer="Main computer" onTakeControl={vi.fn()} onHandBack={vi.fn()} />);

    expect(screen.getByRole("status").textContent).toBe("ux-pass · codex is driving this tab from Main computer");
    const observe = screen.getByText("Observe");
    expect(observe.tagName).not.toBe("BUTTON");
    expect(observe.getAttribute("aria-current")).toBe("true");
    const take = screen.getByRole("button", { name: "Take control" });
    expect(take.dataset.variant).toBe("primary");
  });

  it("stops marking Observe once you have control", () => {
    render(<AgentTabBanner phase="human" computerName="build-server" agentName="ux-pass · codex" fromComputer="Main computer" onTakeControl={vi.fn()} onHandBack={vi.fn()} />);

    expect(screen.getByText("Observe").getAttribute("aria-current")).toBeNull();
    expect(screen.getByRole("button", { name: "Hand back" }).dataset.variant).toBe("primary");
  });

  it("lists the agent's actions with timing and state", () => {
    render(
      <AgentActionsPanel
        actions={[
          { id: "1", verb: "open", target: "localhost:5173/recipes", detail: "via build-server", state: "done" },
          { id: "2", verb: "click", target: "Saved", detail: "120 ms", state: "done" },
          { id: "3", verb: "click", target: "Lemon orzo", detail: "now", state: "running" },
        ]}
      />,
    );

    const panel = screen.getByRole("complementary", { name: "Agent actions" });
    const rows = within(panel).getAllByRole("listitem");
    expect(rows.map((row) => row.textContent)).toEqual([
      "open localhost:5173/recipes via build-server",
      "click Saved 120 ms",
      "click Lemon orzo now",
    ]);
    expect(within(rows[0]!).getByLabelText("Done")).toBeTruthy();
    expect(within(rows[2]!).getByLabelText("Running")).toBeTruthy();
    expect(within(panel).getByText("Live view · Take control pauses the agent.")).toBeTruthy();
  });

  it("says so before the agent has acted", () => {
    render(<AgentActionsPanel actions={[]} />);
    expect(screen.getByText("No actions yet")).toBeTruthy();
  });

  it("keeps Take control working from the primary button", () => {
    const onTakeControl = vi.fn();
    render(<AgentTabBanner phase="agent" computerName="build-server" onTakeControl={onTakeControl} onHandBack={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Take control" }));
    expect(onTakeControl).toHaveBeenCalledOnce();
  });
});
