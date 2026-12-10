// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ActivityInbox } from "../../../packages/ui/src/agents/ActivityInbox";
import { AgentsPage } from "../../../packages/ui/src/agents/AgentsPage";
import { createAgentsClient } from "../../../packages/ui/src/agents/agents-client";
import { createAgentsInboxStore } from "../../../packages/ui/src/agents/inbox-store";

afterEach(cleanup);

function computer(computerId: string, name: string) {
  let online = true;
  let isPopulated = false;
  const at = "2026-12-08T10:00:00Z";
  const item = { id: "00000000-0000-4000-8000-000000000001", source: "terminal", sourceRef: "w:t", kind: "question",
    state: "open", revision: 1, title: "Build request", preview: null, harness: null, computerId,
    target: { kind: "terminal", workspaceId: "w", tabId: "t" }, actions: [], suggestedReplies: [],
    readAt: null, readDevice: null, snoozedUntil: null, seq: 1, createdAt: at, updatedAt: at };
  const readInbox = vi.fn(() => {
    if (!online) return Response.json({ error: "unavailable" }, { status: 503 });
    const items = isPopulated ? [item] : [];
    return Response.json({ items, nextCursor: null, counts: { needsYou: items.length, open: items.length,
      byFilter: { all: items.length, agents: items.length, rabbits: 0, computers: 0 }, seq: items.length } });
  });
  const markRead = vi.fn((_body: unknown) => Response.json({ itemIds: [item.id] }));
  const client = createAgentsClient({
    request: async (path, init) => path === "/api/agents/inbox/read" ? markRead(JSON.parse(String(init.body)))
      : path.includes("/inbox") ? readInbox() : Response.json({ nodes: [] }),
    socketUrl: () => "ws://localhost/ws/agents/stream",
    createSocket: () => ({ readyState: 0, send() {}, close() {}, addEventListener() {} }),
  });
  return {
    computerId, name, client, readInbox, markRead,
    setOnline(next: boolean) { online = next; },
    setPopulated(next: boolean) { isPopulated = next; },
  };
}

it.each([["Agents page", AgentsPage], ["Activity inbox", ActivityInbox]] as const)("%s retries the failed computer without restarting a healthy inbox", async (_name, Surface) => {
  const main = computer("main", "Main computer");
  const build = computer("build", "Build server");
  build.setOnline(false);
  const openComputers = vi.fn();
  const store = createAgentsInboxStore({ computers: [main, build] });
  try {
    store.start();
    render(<Surface store={store} device="web" onOpen={vi.fn()} onOpenComputers={openComputers} />);
    const retry = await screen.findByRole("button", { name: "Retry Build server" });
    expect(screen.queryByText("You're all caught up")).toBeNull();
    expect(screen.queryByText(/10s timeout/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open computers" }));
    expect(openComputers).toHaveBeenCalledOnce();
    build.setOnline(true);
    fireEvent.click(retry);
    expect(await screen.findByText("You're all caught up")).toBeVisible();
    expect(build.readInbox).toHaveBeenCalledTimes(2);
    expect(main.readInbox).toHaveBeenCalledTimes(1);
  } finally { store.stop(); }
});

it("keeps a failed computer's cached Activity row through a scoped retry", async () => {
  const main = computer("main", "Main computer");
  const build = computer("build", "Build server");
  build.setPopulated(true);
  const store = createAgentsInboxStore({ computers: [main, build] });
  try {
    store.start();
    render(<AgentsPage store={store} device="web" onOpen={vi.fn()} />);
    const initialRow = await screen.findByRole("button", { name: /Build request/ });
    build.setOnline(false);
    act(() => store.retry("build"));
    const retry = await screen.findByRole("button", { name: "Retry" });
    expect(initialRow).toBeVisible();
    expect(initialRow).toHaveTextContent(/last seen/i);
    build.setOnline(true);
    fireEvent.click(retry);
    await waitFor(() => expect(screen.queryByRole("button", { name: "Retry" })).toBeNull());
    expect(initialRow).not.toHaveTextContent(/last seen/i);
    expect(main.readInbox).toHaveBeenCalledTimes(1);
    expect(build.readInbox).toHaveBeenCalledTimes(3);
  } finally { store.stop(); }
});

it("identifies a timed-out Activity request without describing a service error as a timeout", async () => {
  const main = computer("main", "Main computer");
  const failed = computer("build", "Build server");
  const timeout = new DOMException("Deadline reached", "TimeoutError");
  const deadline = new AbortController();
  const clock = vi.spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
  failed.readInbox.mockImplementation(() => { deadline.abort(timeout); throw timeout; });
  const failedAt = Date.now() - 2 * 60_000;
  const store = createAgentsInboxStore({ computers: [main, failed], now: () => failedAt });
  try {
    store.start();
    render(<AgentsPage store={store} device="web" onOpen={vi.fn()} />);
    expect(await screen.findByText("Build server didn’t answer (10s timeout).")).toBeVisible();
    expect(screen.getByText("Unreachable · 2m ago")).toBeVisible();
    expect(clock).toHaveBeenCalledWith(10_000);
  } finally { store.stop(); clock.mockRestore(); }
});


it("marks only the selected computer's observed Activity items read", async () => {
  const main = computer("main", "Main computer");
  const build = computer("build", "Build server");
  main.setPopulated(true);
  build.setPopulated(true);
  const store = createAgentsInboxStore({ computers: [main, build] });
  try {
    store.start();
    await waitFor(() => expect(store.getSnapshot().map(state => state.status)).toEqual(["ready", "ready"]));
    await store.markAllRead("electron", "build");
    expect(build.markRead).toHaveBeenCalledExactlyOnceWith({ upToSeq: 1, device: "electron" });
    expect(main.markRead).not.toHaveBeenCalled();
    const [mainState, buildState] = store.getSnapshot();
    expect(Object.values(mainState!.items)[0]?.readAt).toBeNull();
    expect(Object.values(buildState!.items)[0]?.readDevice).toBe("electron");
  } finally { store.stop(); }
});
