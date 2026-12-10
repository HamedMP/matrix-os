// @vitest-environment gateway-renderer
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentNode } from "@matrix-os/contracts/agents-orchestration";
import { ChildCardStrip } from "../../../packages/ui/src/agents/ChildCardStrip";
import { RunningTab } from "../../../packages/ui/src/agents/RunningTab";
import { childStrip, finishedChipText } from "../../../packages/ui/src/agents/nodes-model";
import { createAgentsClient } from "../../../packages/ui/src/agents/agents-client";
import { createAgentsInboxStore, type AgentsInboxStore } from "../../../packages/ui/src/agents/inbox-store";
import { createAgentOrchestrationServices, type AgentOrchestrationServices } from "../../../packages/gateway/src/agents/services";
import type { SpawnRunner } from "../../../packages/gateway/src/agents/spawn-service";
import { createAgentsTestDb, OWNER } from "../../gateway/agents/support";
import { gatewayTransport } from "./support";

const NOW = Date.parse("2026-12-08T03:00:00Z");
function node(index: number, overrides: Partial<AgentNode> = {}): AgentNode {
  return {
    id: `main:w1:t${index}:1`, computerId: "main", workspaceId: "w1", tabId: `t${index}`, parentNodeId: "main:w0:lead:1", spaceId: null,
    name: `child-${index}`, labels: {}, harness: "codex", template: null, placement: "tab", focus: false, lifetime: "outlive", state: "live",
    createdBy: "agent", depth: 1, exitCode: null, agentStatus: "working", statusMessage: null, pinned: false, archived: false, revision: 1,
    createdAt: new Date(NOW - index * 1_000).toISOString(), lastProgressAt: new Date(NOW - 5_000).toISOString(), ...overrides,
  };
}

describe("child card strip (80.3)", () => {
  afterEach(cleanup);

  it("shows six cards then +N, needs-you first, and nothing for zero children", () => {
    const children = Array.from({ length: 8 }, (_, index) => node(index, index === 7 ? { agentStatus: "blocked" } : {}));
    const model = childStrip(children);
    expect(model.cards).toHaveLength(6);
    expect(model.overflow).toBe(2);
    expect(model.cards[0]!.name).toBe("child-7");
    expect(model.breakdown).toBe("7 running · 1 needs you");
    const { container } = render(<ChildCardStrip childNodes={[]} now={NOW} computerName="Main" onOpen={vi.fn()} onSend={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("folds finished children into one chip that clears with a 5 s undo", () => {
    const children = [node(1), node(2, { state: "finished", exitCode: 0, name: "docs-sync" }), node(3, { state: "finished", exitCode: null, name: "lint" })];
    expect(finishedChipText(children.slice(1))).toBe("2 finished · docs-sync exited 0 · lint done");
    render(<ChildCardStrip childNodes={children} now={NOW} computerName="Main" onOpen={vi.fn()} onSend={vi.fn()} />);
    fireEvent.click(screen.getByTestId("finished-chip"));
    expect(screen.queryByTestId("finished-chip")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    expect(screen.getByTestId("finished-chip")).toBeInTheDocument();
  });

  it("marks status older than 60 s as stale", () => {
    render(<ChildCardStrip childNodes={[node(1, { lastProgressAt: new Date(NOW - 120_000).toISOString() })]} now={NOW} computerName="Main" onOpen={vi.fn()} onSend={vi.fn()} />);
    expect(screen.getByTestId("child-card")).toHaveTextContent("working · 2m · stale");
  });

  // Figma 80.3: the source line says where the child runs (placement) next to its harness and labels; the computer,
  // the same as the parent's for every card here, moves to the card's tooltip.
  it("names the child's placement on its source line", () => {
    render(<ChildCardStrip childNodes={[node(1, { placement: "split_right", labels: { frontend: "" } })]} now={NOW} computerName="Main computer" onOpen={vi.fn()} onSend={vi.fn()} />);
    const card = screen.getByTestId("child-card");
    expect(card).toHaveTextContent("codex · split right · frontend");
    expect(card).not.toHaveTextContent("Main computer");
    expect(card.querySelector(".ag-child-open")).toHaveAttribute("title", expect.stringContaining("Main computer"));
  });
});

describe("Running tab (real store, client, routes, services)", () => {
  let fixture: Awaited<ReturnType<typeof createAgentsTestDb>>;
  let services: AgentOrchestrationServices;
  let store: AgentsInboxStore | null = null;
  const sent: string[] = [];

  beforeEach(async () => {
    sent.length = 0;
    fixture = await createAgentsTestDb();
    let tab = 0;
    const runner: SpawnRunner = { async run(input) { tab += 1; const ref = { workspaceId: "w1", tabId: `c${tab}` }; input.onStarted?.({ ref, tab: { name: input.name } }); return { ref }; } };
    services = await createAgentOrchestrationServices({ db: fixture.db, ownerId: OWNER, computerId: "main", runner, homePath: "/home/matrix", sendText: async (_ref, text) => { sent.push(text); }, terminate: async () => undefined });
  });
  afterEach(async () => {
    cleanup();
    store?.stop();
    store = null;
    await services.close();
    await fixture.close();
  });

  it("shows a parent with its children live, updates a child's status from the stream, and sends to it", async () => {
    store = createAgentsInboxStore({ computers: [{ computerId: "main", name: "Main computer", client: createAgentsClient(gatewayTransport(services)) }] });
    store.start();
    render(<RunningTab store={store} onOpenNode={vi.fn()} />);
    expect(await screen.findByTestId("running-empty")).toBeInTheDocument();
    const parent = (await services.spawn.spawn(OWNER, { name: "fix-ci", harness: "claude", clientRequestId: "parent-req-1", target: "tab", background: true, lifetime: "outlive", keep: true, pinSide: false }, { kind: "user" })).node;
    const child = (await services.spawn.spawn(OWNER, { name: "docs-sync", harness: "codex", parentNodeId: parent.id, clientRequestId: "child-req-1", target: "split_right", background: true, lifetime: "outlive", keep: true, pinSide: false }, { kind: "user" })).node;
    const card = await screen.findByTestId("child-card");
    expect(card).toHaveTextContent("docs-sync");
    await act(async () => { await services.nodes.track(OWNER, { ref: { workspaceId: child.workspaceId, tabId: child.tabId }, state: "live", agentStatus: "blocked", statusMessage: "wants to push" }); });
    await waitFor(() => expect(screen.getByTestId("child-card")).toHaveTextContent("needs you"));
    fireEvent.click(within(screen.getByTestId("child-card")).getByText("Send to…"));
    fireEvent.change(screen.getByLabelText("Send to docs-sync"), { target: { value: "use main" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(sent).toEqual(['<matrix from="you you">use main</matrix>']));
  });
});
