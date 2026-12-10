// @vitest-environment jsdom
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { createMatrixClient, type ClientTransport } from "@matrix-os/client";
import { MatrixComputerSchema } from "@matrix-os/contracts";
import type { AgentNode } from "@matrix-os/contracts/agents-orchestration";
import type { BrowserRun } from "@matrix-os/contracts/browser-runs";
import { AgentsPage } from "../../../packages/ui/src/agents/AgentsPage.js";
import { createAgentsClient } from "../../../packages/ui/src/agents/agents-client.js";
import { createAgentsInboxStore } from "../../../packages/ui/src/agents/inbox-store.js";
import { bindBrowserRunsClient, createBrowserRunsFixtureClient } from "../../../packages/ui/src/browser-runs/index.js";

const now = "2026-12-10T12:00:00Z";
const node = (id: string, extra: Partial<AgentNode> = {}): AgentNode => ({
  id, computerId: "alice", workspaceId: "workspace", tabId: id, parentNodeId: null, spaceId: null,
  name: id, harness: "claude", labels: {}, template: null, placement: "tab", focus: false, lifetime: "outlive",
  state: "live", createdBy: "user", depth: 0, exitCode: null, agentStatus: "working", statusMessage: null,
  pinned: false, archived: false, revision: 1, createdAt: now, lastProgressAt: now, ...extra,
});

const parent = node("parent", { name: "Pricing research" });
const worker = node("worker", { parentNodeId: parent.id, depth: 1 });
const preview = { node: parent, children: [worker, node("other", { parentNodeId: parent.id, depth: 1, state: "finished" })] };

async function fixture(
  reply: (url: string, init?: RequestInit) => Response | Promise<Response> = () => Response.json({ ok: true, result: preview }),
  beforeBrowserRead?: () => void | Promise<void>,
) {
  const browser = createBrowserRunsFixtureClient({ now: () => new Date(now) });
  const { runs } = await browser.list({ limit: 100 });
  const chat = { ...runs.find(run => run.state === "browsing" && run.actor.kind === "chat_agent")!, title: "Unrelated chat browser" };
  const child: BrowserRun = { ...chat, runId: "swarm-browser", computerId: "computer:preview", computerName: "Preview",
    title: "Swarm browser", chatId: null, actor: { kind: "swarm_child", nodeId: worker.id, parentNodeId: parent.id } };
  const rabbit: BrowserRun = { ...chat, runId: "rabbit-browser", title: "Unrelated Rabbit browser", chatId: "rabbit-chat",
    actor: { kind: "matrix_rabbit", rabbitId: "rabbit", chatId: "rabbit-chat", turnId: "rabbit-turn" } };
  const unbind = bindBrowserRunsClient({ ...browser, async list({ computerId } = {}) {
    await beforeBrowserRead?.();
    return { runs: [chat, child, rabbit].filter(run => !computerId || run.computerId === computerId), nextCursor: null };
  } });
  const fetcher = vi.fn(async (url: string | URL | Request, init?: RequestInit) => reply(String(url), init));
  const platform: ClientTransport = { call: vi.fn(async (operation, input) => {
    expect(operation).toBe("computers.get");
    const { computer: runtimeSlot } = input as { computer: string };
    return MatrixComputerSchema.parse({ handle: "alice", runtimeSlot,
      label: runtimeSlot === "primary" ? "Main Computer" : "Preview Computer", kind: "customer", availability: "available", capabilities: [],
      gatewayPath: runtimeSlot === "primary" ? "/vm/alice" : `/vm/alice?runtime=${runtimeSlot}` });
  }) };
  const sdk = createMatrixClient({ platformUrl: "https://studio.example", auth: { kind: "session" }, platformTransport: platform, fetch: fetcher });
  const transport = { request: vi.fn(), socketUrl: () => "ws://localhost" };
  const store = createAgentsInboxStore({ computers: [
    { computerId: "primary", name: "Main computer", client: createAgentsClient(transport, sdk.computer("primary")) },
    { computerId: "preview", name: "Preview", client: createAgentsClient(transport, sdk.computer("preview")) },
  ] });
  const close = () => { cleanup(); unbind(); store.stop(); sdk.dispose(); };
  try {
    render(<AgentsPage store={store} device="web" onOpen={vi.fn()} onBack={vi.fn()} runningSources />);
    const browsers = await screen.findByRole("button", { name: "Browsers 3" });
    expect(fetcher).not.toHaveBeenCalled();
    fireEvent.click(browsers);
    return { fetcher, close };
  } catch (error: unknown) {
    close();
    throw error;
  }
}

afterEach(cleanup);

it("shows the verified name and direct child count from the indicated computer", async () => {
  const { fetcher, close } = await fixture();
  try {
    expect(await screen.findByText("Swarm · Pricing research · spawned 2 children")).toBeVisible();
    expect(screen.getByRole("button", { name: "About this swarm" })).toBeVisible();
    expect(await screen.findByRole("button", { name: /Unrelated chat browser/ })).toBeVisible();
    expect(await screen.findByRole("button", { name: /Unrelated Rabbit browser/ })).toBeVisible();
    expect(fetcher).toHaveBeenCalledOnce();
    const [url, options] = fetcher.mock.calls[0]!;
    expect(url).toBe("https://studio.example/vm/alice/api/v1/agents.nodes.children?runtime=preview");
    expect(JSON.parse(String(options?.body))).toEqual({ nodeId: "parent", tree: false });
  } finally { close(); }
});

it.each([
  { node: node("different-parent"), children: [worker] },
  { node: parent, children: [node("worker", { parentNodeId: "different-parent" })] },
])("hides the caption when the selected parent or child relationship fails verification", async result => {
  const { fetcher, close } = await fixture(() => Response.json({ ok: true, result }));
  try {
    await waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
    await act(async () => {});
    expect(screen.queryByRole("button", { name: "About this swarm" })).toBeNull();
  } finally { close(); }
});

it("keeps the verified title when the child ledger reaches its read limit", async () => {
  const children = [worker, ...Array.from({ length: 999 }, (_, i) => node(`worker-${i}`, { parentNodeId: parent.id }))];
  const { close } = await fixture(() => Response.json({ ok: true, result: { node: parent, children } }));
  try {
    const label = await screen.findByText("Swarm · Pricing research");
    expect(label).toBeVisible();
    expect(label.closest(".agents-running-swarm-caption")).not.toHaveTextContent(/spawned \d+/);
  } finally { close(); }
});

it("drops a pending caption when the computer selection changes", async () => {
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const { fetcher, close } = await fixture(async () => {
    await blocked;
    return Response.json({ ok: true, result: preview });
  });
  try {
    await waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
    const callSignal = fetcher.mock.calls[0]![1]?.signal;
    fireEvent.keyDown(screen.getByRole("button", { name: "All computers" }), { key: "ArrowDown" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Main computer" }));
    expect(callSignal?.aborted).toBe(true);
    await act(async () => release());
    expect(fetcher).toHaveBeenCalledOnce();
    expect(screen.queryByText(/Pricing research/)).toBeNull();
  } finally { release(); close(); }
});

it("keeps the caption and its single lookup during a same-computer browser refresh", async () => {
  let hold = false;
  let heldReads = 0;
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const { fetcher, close } = await fixture(undefined, () => {
    if (!hold) return;
    heldReads += 1;
    return blocked;
  });
  const caption = "Swarm · Pricing research · spawned 2 children";
  try {
    expect(await screen.findByText(caption)).toBeVisible();
    hold = true;
    await waitFor(() => expect(heldReads).toBeGreaterThanOrEqual(2), { timeout: 5_000 });
    expect(screen.getByText(caption)).toBeVisible();
    expect(fetcher).toHaveBeenCalledOnce();
    await act(async () => release());
    expect(screen.getByText(caption)).toBeVisible();
    expect(fetcher).toHaveBeenCalledOnce();
  } finally { release(); close(); }
});
