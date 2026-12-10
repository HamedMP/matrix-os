// @vitest-environment jsdom
// Outcome: the titlebar rabbit appears only once WS-14 owns the slot and reflects its state; clicking
// opens the agent with the active context. Faults detected: a dead button before WS-14 lands, two owners
// of the slot, state not shown, context not passed.
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MatrixAgentButton, registerTopBarAgent, topBarAgentSlot, type MatrixAgentState } from "@matrix-os/ui/studio";

afterEach(() => { cleanup(); topBarAgentSlot.clear(); });
const context = { computerId: "local", projectId: "matrix-os", tabId: "t1" };

describe("MatrixAgentButton", () => {
  it("is hidden with no WS-14 registration", () => {
    const { container } = render(<MatrixAgentButton context={context} isFlagOn={() => true} />);
    expect(container).toBeEmptyDOMElement();
  });

  it.each<[MatrixAgentState, string]>([["idle", "Matrix"], ["working", "Matrix is working"], ["needs-you", "Matrix needs you"]])("shows the %s state", (state, name) => {
    const open = vi.fn();
    registerTopBarAgent({ id: "matrix-agent", useState: () => state, open });
    render(<MatrixAgentButton context={context} isFlagOn={() => true} />);
    const button = screen.getByRole("button", { name });
    expect(button).toHaveAttribute("data-state", state);
    fireEvent.click(button);
    expect(open).toHaveBeenCalledWith(context);
  });

  it("allows one owner only", () => {
    registerTopBarAgent({ id: "a", useState: () => "idle", open: vi.fn() });
    expect(() => registerTopBarAgent({ id: "b", useState: () => "idle", open: vi.fn() })).toThrow(/already has an owner/);
  });
});
