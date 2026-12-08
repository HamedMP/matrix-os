// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAgentsClient, type AgentsSocket, type AgentsTransport } from "../../../packages/ui/src/agents/agents-client";
import { createAgentsInboxStore, type AgentsInboxStore } from "../../../packages/ui/src/agents/inbox-store";
import { ActivityInbox } from "../../../packages/ui/src/agents/ActivityInbox";
import { AgentsPage } from "../../../packages/ui/src/agents/AgentsPage";
import { createAgentOrchestrationServices, type AgentOrchestrationServices } from "../../../packages/gateway/src/agents/services";
import { createAgentsRouteContext } from "../../../packages/gateway/src/agents/routes/context";
import { createAgentsInboxRoutes } from "../../../packages/gateway/src/agents/routes/inbox";
import { createAgentsTestDb, OWNER, terminalItem } from "../../gateway/agents/support";

type Listener = (event: { data?: unknown }) => void;
function fakeSocket(onClose: () => void = () => undefined) {
  const listeners = new Map<string, Listener[]>();
  const socket = {
    readyState: 0,
    send() {},
    close() { socket.readyState = 3; onClose(); },
    addEventListener(type: string, listener: Listener) { listeners.set(type, [...(listeners.get(type) ?? []), listener]); },
    emit(type: string, event: { data?: unknown } = {}) { for (const listener of listeners.get(type) ?? []) listener(event); },
  };
  return socket;
}

/** A socket bridged to the real stream hub, in-process. */
function hubSocket(services: AgentOrchestrationServices, url: string): AgentsSocket {
  const cursorText = new URL(url).searchParams.get("after");
  const socket = fakeSocket(() => { void handle.then((h) => h.close()); });
  const handle = services.stream.subscribe(OWNER, cursorText === null ? null : Number(cursorText), {
    send: (frame) => queueMicrotask(() => socket.emit("message", { data: JSON.stringify(frame) })),
    close: () => socket.emit("close"),
  });
  queueMicrotask(() => { socket.readyState = 1; socket.emit("open"); });
  return socket;
}

function gatewayTransport(services: AgentOrchestrationServices): AgentsTransport {
  const app = new Hono();
  app.route("/api/agents", createAgentsInboxRoutes(createAgentsRouteContext({
    enabled: true, services: async () => services, getPrincipal: () => ({ userId: OWNER, source: "jwt" }), ownerIds: [OWNER],
  })));
  return {
    request: (path, init) => Promise.resolve(app.request(path, init)),
    socketUrl: (path) => `ws://gateway.test${path}`,
    createSocket: (url) => hubSocket(services, url),
  };
}

function downTransport(code: "network" | "teapot"): AgentsTransport {
  return {
    request: () => (code === "network" ? Promise.reject(new TypeError("fetch failed")) : Promise.resolve(new Response(JSON.stringify({ error: "kaboom: /home/matrix/secret" }), { status: 500 }))),
    socketUrl: (path) => `ws://down.test${path}`,
    createSocket: () => {
      const socket = fakeSocket();
      queueMicrotask(() => socket.emit("close"));
      return socket;
    },
  };
}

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
