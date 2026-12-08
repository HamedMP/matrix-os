// @vitest-environment jsdom
import React from "react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MATRIX_RABBIT_ID, MATRIX_RABBIT_LOOK, RabbitSummarySchema } from "../../packages/contracts/src/rabbits/index.js";
import { rabbitInventoryCount } from "../../packages/ui/src/rabbits/use-rabbits.js";
import RabbitsTab, { useDesktopRabbitsSource } from "../../desktop/src/renderer/src/features/rabbits/RabbitsTab";
import type { ApiClient } from "../../desktop/src/renderer/src/lib/api";
import { useConnection } from "../../desktop/src/renderer/src/stores/connection";

// User outcome (Agents 3c.1, Electron Desktop): the Rabbits badge and the embedded gallery come from ONE session-bound
// inventory subscription, and the gallery shows no second Rabbits navigation inside Agents.

const now = new Date().toISOString();
const theRabbit = RabbitSummarySchema.parse({
  rabbitId: MATRIX_RABBIT_ID, handle: "the-rabbit", name: "The rabbit", career: "Assistant", isMatrixRabbit: true, scope: "personal",
  look: MATRIX_RABBIT_LOOK, status: { state: "idle", asOf: now }, home: { computerId: null, label: "Main", kind: "matrix" },
  today: { kind: "unknown" }, revision: 1, createdAt: now, updatedAt: now,
});

function fakeApi() {
  const get = vi.fn(async (path: string) => {
    if (path.startsWith("/api/rabbits/warrens")) return { warrens: [] };
    if (path.startsWith("/api/rabbits")) return { rabbits: [theRabbit], nextCursor: null, asOf: now };
    throw new Error(`unexpected ${path}`);
  });
  const session = { get, post: vi.fn(), patch: vi.fn(), delete: vi.fn() } as unknown as ApiClient;
  const api = { forSession: vi.fn(() => session) } as unknown as ApiClient;
  return { api, get };
}

function AgentsLike() {
  const rabbits = useDesktopRabbitsSource();
  const badge = rabbitInventoryCount(rabbits.inventory);
  return <div>
    <span data-testid="badge">{badge.state === "unavailable" ? "" : String(badge.count)}</span>
    <RabbitsTab source={rabbits} navigation="none" />
  </div>;
}

afterEach(() => { cleanup(); useConnection.setState(useConnection.getInitialState(), true); });

describe("Electron Agents Rabbits source (3c.1)", () => {
  it("shares one gallery subscription between the badge and the embedded tab", async () => {
    const { api, get } = fakeApi();
    useConnection.setState({ status: "signed-in", api, userId: "user_1", platformHost: "https://app.matrix-os.com", runtimeSlot: "primary", authGeneration: 1 });
    render(<AgentsLike />);
    await waitFor(() => expect(screen.getByTestId("badge").textContent).toBe("1"));
    expect(await screen.findByRole("button", { name: /^The rabbit/ })).toBeTruthy();
    const listCalls = get.mock.calls.filter(([path]) => /^\/api\/rabbits(\?|$)/.test(path));
    expect(listCalls).toHaveLength(1);
    expect(screen.queryByRole("searchbox", { name: "Search rabbits" })).toBeNull();
  });

  it("has no computers and shows no count before sign-in", () => {
    useConnection.setState({ status: "signed-out", api: null });
    render(<AgentsLike />);
    expect(screen.getByTestId("badge").textContent).toBe("");
  });
});
