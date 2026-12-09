// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AgentsPage } from "../../../packages/ui/src/agents/AgentsPage";
import { createAgentsClient } from "../../../packages/ui/src/agents/agents-client";
import { createAgentsInboxStore } from "../../../packages/ui/src/agents/inbox-store";

afterEach(cleanup);

it("opens the selected computer's Activity row when both computers have the same item and terminal IDs", async () => {
  const itemId = "00000000-0000-4000-8000-000000000001";
  const target = { kind: "terminal", workspaceId: "w1", tabId: "t1" } as const;
  const computers = ["Main", "Build"].map((name, index) => {
    const computerId = name.toLowerCase();
    const at = `2026-12-08T10:00:0${1 - index}.000Z`;
    const item = { id: itemId, source: "terminal", sourceRef: "w1:t1", kind: "question", state: "open", revision: 1,
      title: `${name} question`, preview: name, harness: null, computerId, target, actions: [], suggestedReplies: [],
      readAt: null, readDevice: null, snoozedUntil: null, seq: 1, createdAt: at, updatedAt: at };
    const counts = { needsYou: 1, open: 1, byFilter: { all: 1, agents: 1, rabbits: 0, computers: 0 }, seq: 1 };
    const client = createAgentsClient({
      request: async path => path.startsWith("/api/agents/inbox")
        ? Response.json({ items: [item], nextCursor: null, counts }) : Response.json({ nodes: [] }),
      socketUrl: () => "ws://localhost/ws/agents/stream",
      createSocket: () => ({ readyState: 0, send() {}, close() {}, addEventListener() {} }),
    });
    return { name, computerId, client };
  });
  const store = createAgentsInboxStore({ computers });
  const onOpen = vi.fn();
  try {
    store.start();
    render(<AgentsPage store={store} device="web" onOpen={onOpen} />);
    const build = await screen.findByRole("button", { name: /Build question/ });
    fireEvent.click(build);
    const preview = screen.getByRole("article", { name: "Build question" });
    fireEvent.click(within(preview).getByRole("button", { name: "Open in Studio" }));
    expect(onOpen).toHaveBeenLastCalledWith(target, expect.objectContaining({ computerId: "build" }));
    expect(screen.getAllByRole("button", { current: true })).toEqual([build]);
    fireEvent.keyDown(window, { key: "A", ctrlKey: true, shiftKey: true });
    expect(screen.getByRole("article", { name: "Main question" })).toBeVisible();
    fireEvent.keyDown(window, { key: "A", ctrlKey: true, shiftKey: true });
    expect(screen.getByRole("article", { name: "Build question" })).toBeVisible();
  } finally { store.stop(); }
});
