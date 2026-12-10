// @vitest-environment gateway-renderer
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAgentsClient, type AgentsTransport } from "../../../packages/ui/src/agents/agents-client";
import { createAgentsInboxStore, type AgentsInboxStore } from "../../../packages/ui/src/agents/inbox-store";
import { ActivityInbox } from "../../../packages/ui/src/agents/ActivityInbox";
import { AgentsPage } from "../../../packages/ui/src/agents/AgentsPage";
import { createAgentOrchestrationServices, type AgentOrchestrationServices } from "../../../packages/gateway/src/agents/services";
import { createAgentsTestDb, OWNER, terminalItem } from "../../gateway/agents/support";
import { downTransport, gatewayTransport } from "./support";

describe("Activity inbox (real component, store, client and gateway routes)", () => {
  let fixture: Awaited<ReturnType<typeof createAgentsTestDb>>;
  let services: AgentOrchestrationServices;
  let store: AgentsInboxStore | null = null;

  beforeEach(async () => {
    fixture = await createAgentsTestDb();
    services = await createAgentOrchestrationServices({ db: fixture.db, ownerId: OWNER, computerId: "main" });
  });
  afterEach(async () => {
    cleanup();
    store?.stop();
    store = null;
    await services.close();
    await fixture.close();
  });

  it("says all caught up only when every computer answered with nothing", async () => {
    store = createAgentsInboxStore({ computers: [{ computerId: "main", name: "Main computer", client: createAgentsClient(gatewayTransport(services)) }] });
    store.start();
    render(<ActivityInbox store={store} onOpen={vi.fn()} device="test" />);
    expect(await screen.findByText("You're all caught up")).toBeInTheDocument();
    expect(screen.getByText("This computer only")).toBeInTheDocument();
  });

  it("names the unreachable computer and never counts it as empty", async () => {
    store = createAgentsInboxStore({ computers: [
      { computerId: "main", name: "Main computer", client: createAgentsClient(gatewayTransport(services)) },
      { computerId: "build", name: "build-server", client: createAgentsClient(downTransport("network")) },
    ] });
    store.start();
    render(<ActivityInbox store={store} onOpen={vi.fn()} device="test" singleComputer={false} />);
    expect(await screen.findByText("Caught up on 1 of 2 computers")).toBeInTheDocument();
    expect(screen.getByText(/build-server is unreachable/)).toBeInTheDocument();
    expect(screen.queryByText("You're all caught up")).not.toBeInTheDocument();
  });

  it("treats a computer that has not answered yet as unreachable, not empty", async () => {
    const never: AgentsTransport = { request: () => new Promise(() => undefined), socketUrl: (p) => p, createSocket: downTransport("network").createSocket };
    store = createAgentsInboxStore({ computers: [
      { computerId: "main", name: "Main computer", client: createAgentsClient(gatewayTransport(services)) },
      { computerId: "slow", name: "slow-box", client: createAgentsClient(never) },
    ] });
    store.start();
    render(<ActivityInbox store={store} onOpen={vi.fn()} device="test" singleComputer={false} />);
    expect(await screen.findByText("Caught up on 1 of 2 computers")).toBeInTheDocument();
    expect(screen.queryByText("You're all caught up")).not.toBeInTheDocument();
  });

  it("shows generic copy for an unknown server error, never the server text", async () => {
    store = createAgentsInboxStore({ computers: [{ computerId: "main", name: "Main computer", client: createAgentsClient(downTransport("teapot")) }] });
    store.start();
    render(<ActivityInbox store={store} onOpen={vi.fn()} device="test" />);
    expect(await screen.findByText("Something went wrong")).toBeInTheDocument();
    expect(screen.queryByText(/secret/)).not.toBeInTheDocument();
  });

  it("shows a new item live from the stream, dismisses it optimistically and undo brings it back", async () => {
    store = createAgentsInboxStore({ computers: [{ computerId: "main", name: "Main computer", client: createAgentsClient(gatewayTransport(services)) }] });
    store.start();
    render(<ActivityInbox store={store} onOpen={vi.fn()} device="test" />);
    await screen.findByText("You're all caught up");
    await act(async () => { await services.inbox.upsert(OWNER, terminalItem("w1:t1", { actions: [{ type: "open", label: "Open" }, { type: "dismiss", label: "Dismiss" }] })); });
    expect(await screen.findByText("wants to push")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    await waitFor(() => expect(screen.queryByText("wants to push")).not.toBeInTheDocument());
    fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
    expect(await screen.findByText("wants to push")).toBeInTheDocument();
    const rows = await services.inbox.list(OWNER, { filter: "all", limit: 10 });
    expect(rows.items[0]?.state).toBe("open");
  });

  it.each([
    { type: "dismiss", label: "Dismiss", success: "Dismissed", state: "dismissed" },
    { type: "snooze", label: "Snooze 1 day", success: "Snoozed for 1 day", state: "snoozed" },
  ] as const)("restores the row and points to $label when the action fails", async ({ type, label, success, state }) => {
    const item = await services.inbox.upsert(OWNER, terminalItem("w1:t1", { actions: [{ type, label }] }));
    if (!item) throw new Error("Expected a new Activity item");
    const transport = gatewayTransport(services);
    let actionAttempts = 0;
    const client = createAgentsClient({
      ...transport,
      request(path, init) {
        if (path.endsWith("/actions") && ++actionAttempts === 1) return Promise.resolve(new Response(null, { status: 503 }));
        return transport.request(path, init);
      },
    });
    store = createAgentsInboxStore({ computers: [{ computerId: "main", name: "Main computer", client }] });
    store.start();
    render(<ActivityInbox store={store} onOpen={vi.fn()} device="test" />);

    fireEvent.click(await screen.findByRole("button", { name: label }));
    expect(await screen.findByText(`Couldn't ${type} this item. Select ${label} to try again.`)).toBeInTheDocument();
    expect(await services.inbox.get(OWNER, item.id)).toMatchObject({ state: "open" });
    fireEvent.click(screen.getByRole("button", { name: label }));
    expect(await screen.findByText(success)).toBeInTheDocument();
    expect(actionAttempts).toBe(2);
    expect(await services.inbox.get(OWNER, item.id)).toMatchObject({ state });
  });

  it("Agents page groups needs-you first and opens the selected item's pane", async () => {
    await services.inbox.upsert(OWNER, terminalItem("w1:done", { kind: "done", title: "lint", preview: "12 files" }));
    await services.inbox.upsert(OWNER, terminalItem("w1:ask", { title: "ux-pass", preview: "Wants to edit 3 files" }));
    store = createAgentsInboxStore({ computers: [{ computerId: "main", name: "Main computer", client: createAgentsClient(gatewayTransport(services)) }] });
    store.start();
    const onOpen = vi.fn();
    render(<AgentsPage store={store} onOpen={onOpen} device="test" />);
    expect(await screen.findByText("Needs you · 1")).toBeInTheDocument();
    const rows = screen.getAllByTestId("agents-inbox-row");
    expect(rows[0]).toHaveTextContent("ux-pass");
    fireEvent.click(screen.getByRole("button", { name: "Open in Studio" }));
    expect(onOpen).toHaveBeenCalledWith({ kind: "terminal", workspaceId: "w1", tabId: "ask" }, expect.objectContaining({ computerId: "main" }));
  });
});

describe("open targets", () => {
  it("a node target opens that agent's terminal tab; others pass through", async () => {
    const { resolveOpenTarget } = await import("../../../packages/ui/src/agents/open-target");
    const store = { getSnapshot: () => [{ computerId: "main", nodes: { "main:w1:t1:1": { workspaceId: "w1", tabId: "t1" } } }] } as never;
    expect(resolveOpenTarget(store, "main", { kind: "node", nodeId: "main:w1:t1:1" })).toEqual({ kind: "terminal", workspaceId: "w1", tabId: "t1" });
    expect(resolveOpenTarget(store, "main", { kind: "node", nodeId: "main:w1:gone:1" })).toEqual({ kind: "node", nodeId: "main:w1:gone:1" });
    expect(resolveOpenTarget(store, "main", { kind: "race", raceId: "00000000-0000-4000-8000-000000000001" })).toMatchObject({ kind: "race" });
  });
});
