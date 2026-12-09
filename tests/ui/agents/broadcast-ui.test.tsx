// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Broadcast } from "@matrix-os/contracts/agents-orchestration";
import { BroadcastComposer } from "../../../packages/ui/src/agents/BroadcastComposer";
import type { AgentsClient } from "../../../packages/ui/src/agents/agents-client";

const result = (states: Array<[string, Broadcast["recipients"][number]["state"], Broadcast["recipients"][number]["failure"]]>): Broadcast => ({
  id: "00000000-0000-4000-8000-000000000501",
  recipients: states.map(([name, state, failure]) => ({ nodeId: `main:w1:${name}:1`, name, state, failure })),
  counts: {
    total: states.length, delivered: states.filter((s) => s[1] === "delivered").length, failed: states.filter((s) => s[1] === "failed").length,
    uncertain: states.filter((s) => s[1] === "uncertain").length, pending: 0,
  },
  createdAt: "2026-12-08T06:00:00.000Z",
});

// Fault detected (BRD-1): the composer claims "sent to all" after a partial failure, or
// offers no way to retry the agents that did not get the note.
describe("broadcast composer (3c.6)", () => {
  afterEach(cleanup);

  it("sends one note, lists each agent's outcome, and sends again only to the ones that need it", async () => {
    const send = vi.fn(async () => result([["api", "delivered", null], ["web", "failed", "not_live"], ["docs", "uncertain", null]]));
    const sendAgain = vi.fn(async () => result([["api", "delivered", null], ["web", "delivered", null], ["docs", "delivered", null]]));
    const client = { broadcasts: { send, sendAgain } } as unknown as AgentsClient;
    const targets = ["api", "web", "docs"].map((name) => ({ computerId: "main", nodeId: `main:w1:${name}:1`, name }));
    render(<BroadcastComposer targets={targets} clientFor={() => client} onClose={() => undefined} />);
    expect(screen.getByRole("button", { name: "Send to 3 agents" })).toBeDisabled();
    fireEvent.change(screen.getByRole("textbox", { name: "Note to the selected agents" }), { target: { value: "Rebase on main" } });
    fireEvent.click(screen.getByRole("button", { name: "Send to 3 agents" }));
    expect(await screen.findByText("Sent to 1 of 3")).toBeInTheDocument();
    expect(screen.queryByText(/all/i)).toBeNull();
    expect(screen.getByText("web: not running")).toBeInTheDocument();
    expect(screen.getByText("docs: may not have arrived")).toBeInTheDocument();
    expect(send.mock.calls[0]![0]).toMatchObject({ nodeIds: targets.map((t) => t.nodeId), text: "Rebase on main" });
    fireEvent.click(screen.getByRole("button", { name: "Send again to 2" }));
    expect(await screen.findByText("Sent to 3 of 3")).toBeInTheDocument();
    expect(sendAgain).toHaveBeenCalledWith("00000000-0000-4000-8000-000000000501", ["main:w1:web:1", "main:w1:docs:1"]);
  });
});

describe("broadcast model", () => {
  it("never says all when one did not arrive, and resends exclude unknown agents", async () => {
    const { broadcastSummary, resendable } = await import("../../../packages/ui/src/agents/broadcast-model");
    const r = { computerId: "main", broadcast: result([["a", "delivered", null], ["b", "failed", "not_found"], ["c", "failed", "send_failed"]]) };
    expect(broadcastSummary([r])).toBe("Sent to 1 of 3");
    expect(resendable(r)).toEqual(["main:w1:c:1"]);
  });
});
