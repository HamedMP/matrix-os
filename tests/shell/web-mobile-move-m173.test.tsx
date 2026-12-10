// @vitest-environment jsdom

import React from "react";
import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StudioComputer } from "../../packages/contracts/src/mobile.js";

import { WebMoveSheet } from "../../shell/src/components/mobile/studio/WebMoveSheet.js";

const home: StudioComputer = { id: "alice:primary", handle: "alice", slot: "primary", label: "Main computer", kind: "customer", availability: "available", baseUrl: "https://app.matrix-os.com/vm/alice" };
const OPTIONS = {
  agentLabel: "ws9-d2-runs",
  current: { harness: "claude", label: "Claude · Max", level: "out", detail: "Out until 14:10" },
  options: [
    { target: { harness: "codex", accountId: "acc_codex" }, label: "Codex · Pro", computerName: "Main", usageLeftPct: 82, recommended: true, detail: "18% used · recommended", disabledReason: null },
    { target: { harness: "opencode", accountId: "acc_matrix" }, label: "OpenCode · Matrix AI credit", computerName: "Main", usageLeftPct: null, recommended: false, detail: "$4.20 left", disabledReason: null },
    { target: { harness: "antigravity", accountId: "acc_ag" }, label: "Antigravity · Gemini", computerName: "Main", usageLeftPct: 4, recommended: false, detail: "96% of today used", disabledReason: "Almost out" },
  ],
  carries: [{ kind: "worktree", text: "Worktree" }, { kind: "brief", text: "Brief" }],
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

function renderSheet(start: () => Response, onDone = vi.fn()) {
  const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/api/v1/agents.moves.options")) return json(OPTIONS);
    if (url.endsWith("/api/v1/agents.moves.start")) return start();
    return json({}, 404);
  });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <WebMoveSheet home={home} nodeId="node_1" open onOpenChange={() => undefined} onMoved={onDone} />
    </QueryClientProvider>,
  );
  return { fetchMock, onDone };
}

describe("Web Mobile Move to another harness (M17.3, Figma 3327:219780)", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("lists targets with the recommended one selected and moves the agent", async () => {
    const { fetchMock, onDone } = renderSheet(() => json({ moves: [] }));
    expect(await screen.findByText("Out until 14:10 · keeps worktree & brief.")).toBeInTheDocument();
    const targets = screen.getByRole("radiogroup", { name: "Move to" });
    expect(within(targets).getAllByRole("radio").map((r) => [r.getAttribute("aria-checked"), r.hasAttribute("disabled")])).toEqual([["true", false], ["false", false], ["false", true]]);
    fireEvent.click(within(targets).getAllByRole("radio")[1]!);
    fireEvent.click(screen.getByRole("button", { name: "Move to OpenCode" }));
    await vi.waitFor(() => expect(onDone).toHaveBeenCalled());
    const start = fetchMock.mock.calls.find(([url]) => String(url).endsWith("/agents.moves.start"));
    expect(JSON.parse(String(start?.[1]?.body))).toMatchObject({ nodeIds: ["node_1"], to: { harness: "opencode", accountId: "acc_matrix" }, setPoolPolicyHandOff: false });
    const options = fetchMock.mock.calls.find(([url]) => String(url).endsWith("/agents.moves.options"));
    expect(JSON.parse(String(options?.[1]?.body))).toEqual({ nodeId: "node_1" });
  });

  it("keeps the sheet open and says so when the move fails", async () => {
    const { onDone } = renderSheet(() => json({ error: "move_failed" }, 409));
    fireEvent.click(await screen.findByRole("button", { name: "Move to Codex" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't move it. Try again.");
    expect(onDone).not.toHaveBeenCalled();
  });
});
