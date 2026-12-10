// @vitest-environment jsdom

import React from "react";
import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StudioComputer } from "../../packages/contracts/src/mobile.js";

import { WebAgentPage } from "../../shell/src/components/mobile/studio/WebAgentPage.js";

const home: StudioComputer = { id: "alice:primary", handle: "alice", slot: "primary", label: "Main computer", kind: "customer", availability: "available", baseUrl: "https://app.matrix-os.com/vm/alice" };
const ref = (lineageId: string, label: string, harness: string | null = "codex") => ({ lineageId, label, harness });
const base = (id: string) => ({ id, position: id, revision: 1, createdAt: "2026-12-09T12:00:00.000Z" });
const PAGE = {
  agent: ref("lin_broker", "ws9-d1-broker"), computerName: "build-server", location: "Studio v2 launch", parent: ref("lin_coord", "coordinator", "claude"),
  breadcrumbs: [ref("lin_goal", "Studio v2 launch", null), ref("lin_coord", "coordinator", "claude")],
  blocks: [
    { ...base("b-1"), kind: "message", author: "envelope", from: ref("lin_coord", "coordinator", "claude"), relation: "parent", headline: "brief", text: "Build D1." },
    { ...base("b-2"), kind: "tool_call", name: "bash", verb: "Ran", summary: "tests", meta: "63 passed", state: "done" },
    { ...base("b-3"), kind: "child_agent", child: ref("lin_fix", "d1-fixtures"), state: "working", computerName: "build-server", summary: "214 fixtures" },
  ],
  nextCursor: null, catchingUp: false,
};
const TARGETS = { targets: [{ kind: "agent", lineageId: "lin_d2", blockId: null, label: "ws9-d2-runs", detail: "claude · needs you", archived: false }] };

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function renderPage(onOpenAgent = vi.fn(), onBack = vi.fn()) {
  const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/agents.pages.get")) return json(PAGE);
    if (url.endsWith("/agents.refs.search")) return json(TARGETS);
    if (url.endsWith("/agents.pages.send")) return json({ sent: true, blockId: "b-9" });
    return json({}, 404);
  });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <WebAgentPage home={home} lineageId="lin_broker" onBack={onBack} onOpenAgent={onOpenAgent} />
    </QueryClientProvider>,
  );
  return { fetchMock, onOpenAgent, onBack };
}

describe("Web Mobile agent page (M17.6 3339:224371, M17.7 3339:224539)", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("shows the page's blocks under the parent, agent and breadcrumbs, and opens a child", async () => {
    const { onOpenAgent } = renderPage();
    expect(await screen.findByRole("heading", { name: "ws9-d1-broker" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Back to coordinator" })).toBeInTheDocument();
    expect(screen.getByText("Studio v2 launch › coordinator › ws9-d1-broker")).toBeInTheDocument();
    expect(screen.getByText("From coordinator · brief")).toBeInTheDocument();
    expect(screen.getByText("Ran tests")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /^d1-fixtures/ }));
    expect(onOpenAgent).toHaveBeenCalledWith("lin_fix");
  });

  it("mentions another agent with @ and sends the message with its ref", async () => {
    const { fetchMock } = renderPage();
    const composer = await screen.findByRole("textbox", { name: "Message ws9-d1-broker" });
    fireEvent.change(composer, { target: { value: "Compare with @ws9" } });
    const picker = await screen.findByRole("listbox", { name: "Mention" });
    expect(within(picker).getByText("Up to 8 KB · owner only")).toBeInTheDocument();
    fireEvent.click(within(picker).getByRole("option", { name: /^ws9-d2-runs/ }));
    expect(composer).toHaveValue("Compare with @ws9-d2-runs ");
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await vi.waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith("/agents.pages.send"))).toBe(true));
    const send = fetchMock.mock.calls.find(([url]) => String(url).endsWith("/agents.pages.send"));
    expect(JSON.parse(String(send?.[1]?.body))).toMatchObject({ lineageId: "lin_broker", text: "Compare with @ws9-d2-runs", refs: [{ lineageId: "lin_d2", blockId: null }] });
    const search = fetchMock.mock.calls.find(([url]) => String(url).endsWith("/agents.refs.search"));
    expect(JSON.parse(String(search?.[1]?.body))).toEqual({ q: "ws9", lineageId: "lin_broker" });
  });
});
