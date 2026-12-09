// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { DecisionGate } from "@matrix-os/contracts/agents-orchestration";
import { DecisionCard } from "../../../packages/ui/src/agents/DecisionCard";
import type { AgentsClient } from "../../../packages/ui/src/agents/agents-client";

const GATE: DecisionGate = {
  id: "00000000-0000-4000-8000-000000000401", question: "Ship the migration now or after the freeze?", options: ["Now", "After the freeze"],
  state: "open", choice: null, asker: { kind: "pane", workspaceId: "w1", tabId: "t1" }, expiresAt: "2026-12-09T06:00:00.000Z", chosenAt: null, revision: 1,
};

function client(gate: DecisionGate, choose = vi.fn(async (_id: string, request: { optionIndex: number }) => ({ ...gate, state: "chosen" as const, choice: request.optionIndex, revision: 2 }))) {
  return { client: { decisions: { get: vi.fn(async () => gate), choose } } as unknown as AgentsClient, choose };
}

// Fault detected (ORC-3): the person cannot pick from Activity, picks twice, or an expired
// gate still offers options.
describe("decision card (13.6)", () => {
  afterEach(cleanup);

  it("shows the question and options, sends one pick, then shows it", async () => {
    const { client: api, choose } = client(GATE);
    render(<DecisionCard client={api} decisionId={GATE.id} />);
    expect(await screen.findByText(GATE.question)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "After the freeze" }));
    expect(await screen.findByText("You picked: After the freeze")).toBeInTheDocument();
    expect(choose).toHaveBeenCalledTimes(1);
    expect(choose.mock.calls[0]![1]).toMatchObject({ optionIndex: 1, revision: 1 });
    expect(screen.queryByRole("button", { name: "Now" })).toBeNull();
  });

  it("an expired gate offers nothing to pick", async () => {
    const { client: api } = client({ ...GATE, state: "expired" });
    render(<DecisionCard client={api} decisionId={GATE.id} />);
    expect(await screen.findByText("Expired: nobody picked in time")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Now" })).toBeNull();
  });
});
