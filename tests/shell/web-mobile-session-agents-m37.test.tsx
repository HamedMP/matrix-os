// @vitest-environment jsdom

import React from "react";
import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { MergedInboxItem, StudioComputer } from "../../packages/contracts/src/mobile.js";

import { WebSessionAgents } from "../../shell/src/components/mobile/studio/WebSessionAgents.js";

const computer: StudioComputer = { id: "alice:primary", handle: "alice", slot: "primary", label: "Main computer", kind: "customer", availability: "available", baseUrl: "https://app.matrix-os.com/vm/alice" };
const SESSION = "w1:tparent";
const at = "2026-12-09T17:00:00.000Z";
function node(id: string, tabId: string, extra: Record<string, unknown> = {}) {
  return { id, computerId: "alice:primary", workspaceId: "w1", tabId, parentNodeId: null, name: id, harness: "claude", state: "running", exitCode: null, agentStatus: "working", statusMessage: null, createdAt: at, ...extra };
}
const NODES = [
  node("fix-ci", "tparent"),
  node("api-tests", "tapi", { parentNodeId: "fix-ci", harness: "codex", agentStatus: "blocked", statusMessage: "Rewrite 2 flaky tests?" }),
  node("site-redesign", "tsite", { parentNodeId: "fix-ci" }),
  node("lint", "tlint", { parentNodeId: "fix-ci", state: "finished", exitCode: 0 }),
];
const blockedItem = {
  id: "inb_1", computerId: "alice:primary", computerLabel: "Main computer", sessionRef: "w1:tapi", title: "Rewrite 2 flaky tests?",
  kind: "approval", actor: { name: "api-tests" },
  approval: { approvalId: "apr_1", revision: 7, actionDigest: "c".repeat(64), sessionGeneration: "gen-3", actionSummary: "edit tests/gateway/terminal/reconnect.test.ts", options: ["allow_once", "deny"], expiresAt: Date.parse(at) + 600_000 },
} as unknown as MergedInboxItem;

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function renderAgents(nodes: unknown[] = NODES) {
  const sent: { url: string; body: unknown }[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.body) sent.push({ url, body: JSON.parse(String(init.body)) });
    if (url.endsWith("/api/agents/nodes")) return json({ nodes });
    if (url.endsWith("/api/v1/agents.broadcast")) return json({ broadcast: {} });
    if (url.includes("/api/agents/nodes/")) return json({ sent: true });
    return json({}, 404);
  });
  const decide = vi.fn(async () => undefined);
  const onOpenChild = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <WebSessionAgents
        computer={computer}
        sessionId={SESSION}
        name="fix-ci"
        needsYou={[blockedItem]}
        decisions={{ decide, viewOf: () => undefined } as never}
        now={Date.parse(at)}
        onOpenChild={onOpenChild}
      />
    </QueryClientProvider>,
  );
  return { sent, decide, onOpenChild };
}

describe("Web Mobile session agents (M3.7–M3.10, Figma 3218:190959…191444)", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("M3.7: steers this agent, or sends one note to every child still running", async () => {
    const { sent } = renderAgents();
    fireEvent.click(await screen.findByRole("button", { name: "Steer" }));
    fireEvent.click(screen.getByRole("radio", { name: /Send to all 2 children/ }));
    fireEvent.change(screen.getByLabelText("Message to the agent"), { target: { value: "keep the timer injectable" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(sent.find((call) => call.url.endsWith("/api/v1/agents.broadcast"))).toBeTruthy());
    expect(sent.find((call) => call.url.endsWith("/api/v1/agents.broadcast"))!.body).toMatchObject({ nodeIds: ["api-tests", "site-redesign"], text: "keep the timer injectable" });
    expect(await screen.findByText("Sent to the children. Each reads it at its next step.")).toBeInTheDocument();
  });

  it("M3.8: spawns a child of this agent in the background", async () => {
    const { sent } = renderAgents();
    fireEvent.click(await screen.findByRole("button", { name: "Spawn…" }));
    fireEvent.click(screen.getByRole("radio", { name: "Codex" }));
    fireEvent.change(screen.getByLabelText("Task"), { target: { value: "split the flaky suite" } });
    fireEvent.click(screen.getByRole("button", { name: "Spawn" }));
    await waitFor(() => expect(sent.find((call) => call.url.endsWith("/api/agents/spawn"))).toBeTruthy());
    expect(sent.find((call) => call.url.endsWith("/api/agents/spawn"))!.body).toMatchObject({ harness: "codex", task: "split the flaky suite", parentNodeId: "fix-ci", background: true });
  });

  it("M3.9: lists every child, the blocked one first, and opens one", async () => {
    const { onOpenChild } = renderAgents();
    fireEvent.click(await screen.findByRole("button", { name: "Children · 3" }));
    expect(screen.getByText("1 running · 1 needs you · 1 finished")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "api-tests · codex, Needs you" }));
    expect(onOpenChild).toHaveBeenCalledWith("alice:primary", "w1:tapi");
  });

  it("M3.10: shows the blocked child's request in the parent and answers it through its Inbox item", async () => {
    const { decide } = renderAgents();
    expect(await screen.findByTestId("web-child-blocked")).toBeInTheDocument();
    expect(screen.getByText("api-tests · child of fix-ci")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    expect(decide).toHaveBeenCalledWith(blockedItem, "allow_once");
  });

  it("M4.6: offers For this chat when the request allows it, as Native does", async () => {
    const { decide } = renderAgents();
    await screen.findByTestId("web-child-blocked");
    expect(screen.queryByRole("button", { name: "For this chat" })).toBeNull();
    cleanup();
    vi.restoreAllMocks();
    blockedItem.approval!.options = ["allow_once", "allow_session", "deny"];
    try {
      const second = renderAgents();
      fireEvent.click(await screen.findByRole("button", { name: "For this chat" }));
      expect(second.decide).toHaveBeenCalledWith(blockedItem, "allow_session");
      expect(decide).not.toHaveBeenCalled();
    } finally {
      blockedItem.approval!.options = ["allow_once", "deny"];
    }
  });

  it("draws nothing on a computer without the agents API", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => json({}, 404));
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <WebSessionAgents computer={computer} sessionId={SESSION} name="fix-ci" needsYou={[]} decisions={{ decide: vi.fn(), viewOf: () => undefined } as never} now={0} onOpenChild={vi.fn()} />
      </QueryClientProvider>,
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByTestId("web-session-agents")).toBeNull();
  });
});
