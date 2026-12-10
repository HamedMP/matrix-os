// @vitest-environment gateway-renderer
import React from "react";
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AgentsPage } from "../../../packages/ui/src/agents/AgentsPage";
import { createAgentsClient } from "../../../packages/ui/src/agents/agents-client";
import { createAgentsInboxStore, type AgentsInboxStore } from "../../../packages/ui/src/agents/inbox-store";
import { createAgentOrchestrationServices, type AgentOrchestrationServices } from "../../../packages/gateway/src/agents/services";
import { createAgentsTestDb, OWNER } from "../../gateway/agents/support";
import { downTransport, gatewayTransport } from "./support";

let db: Awaited<ReturnType<typeof createAgentsTestDb>>;
let service: AgentOrchestrationServices;
let store: AgentsInboxStore;
let clock: number;
let terminalScreen: string | undefined;
const onOpen = vi.fn();

beforeEach(async () => {
  clock = Date.now();
  terminalScreen = "test run waiting for input";
  db = await createAgentsTestDb();
  service = await createAgentOrchestrationServices({
    db: db.db, ownerId: OWNER, computerId: "main", now: () => new Date(clock), watchdogAutostart: false,
    progressProbe: async () => ({ screen: terminalScreen }),
    runner: { async run(input) {
      const ref = { workspaceId: "backend", tabId: input.name };
      input.onStarted?.({ ref, tab: { name: input.name } });
      return { ref };
    } },
  });
});

afterEach(async () => { cleanup(); store?.stop(); await service?.close(); await db?.close(); vi.clearAllMocks(); });

function show(incomplete = false) {
  const computers = [{ computerId: "main", name: "Main Computer", client: createAgentsClient(gatewayTransport(service)) }];
  if (incomplete) computers.push({computerId: "build", name: "Build server", client: createAgentsClient(downTransport("teapot"))});
  store = createAgentsInboxStore({computers});
  store.start();
  render(<AgentsPage store={store} device="electron" onOpen={onOpen} />);
}

async function spawn(name: string, harness: "claude" | "codex") {
  return (await service.spawn.spawn(OWNER, { name, harness, clientRequestId: `inspector-${name}`,
    target: "tab", background: true, lifetime: "outlive", keep: true, pinSide: false }, { kind: "user" })).node;
}

it("shows both parties and directions for the selected cycle and cancels the named wait from its footer", async () => {
  const engineer = await spawn("engineer", "claude");
  const reviewer = await spawn("reviewer", "codex");
  for (const [i, [waiter, target]] of [[engineer,reviewer], [reviewer,engineer]].entries()) {
    await db.db.insertInto("agent_wait_edges").values({
      id: `00000000-0000-4000-8000-00000000000${i}`, owner_id: OWNER,
      waiter_kind: "node", waiter_id: waiter!.id, waiter_name: waiter!.name, target_kind: "node", target_id: target!.id, target_name: target!.name,
      reason: i ? "wait_children" : "lease", lease_expires_at: new Date(clock + 120_000),
      created_at: new Date(clock - 360_000),
    }).execute();
  }
  await service.waitGraph.sweep(OWNER);
  const transport = gatewayTransport(service);
  const client = createAgentsClient(transport);
  const alert = (await client.inbox.list()).items.find(item => item.kind === "deadlock")!;
  const cycleId = alert.sourceRef.slice("deadlock:".length);
  // Shipped clients strictly validate this route and reject newly added edge keys.
  const legacy = await (await transport.request(`/api/agents/wait-graph/cycles/${cycleId}`, { method: "GET" })).json();
  expect(legacy.edges[0]).not.toHaveProperty("startedAt");
  expect((await client.waitGraph.get(cycleId)).edges[0]?.startedAt).toBe(new Date(clock - 360_000).toISOString());
  show();
  const deadlockCard = await screen.findByTestId("deadlock-card");
  const filters = document.querySelector('[aria-label="Activity filters"]');
  expect(filters).not.toBeNull();
  const labels = Array.from(filters!.querySelectorAll("button"), button => button.textContent);
  expect(labels.join(" ")).not.toMatch(/Sign-in|Usage|Maybe/);

  const panel = within(deadlockCard);
  expect(await panel.findByText("claude · Main Computer")).toBeVisible();
  expect(Array.from(deadlockCard.querySelectorAll("button"), button => button.textContent)).not.toContain("Dismiss");
  expect(panel.getByText("codex · Main Computer")).toBeVisible();
  const diagram = within(panel.getByRole("group", {name: "Wait cycle"}));
  expect(diagram.getByLabelText("engineer waits for reviewer")).toHaveTextContent(/waits for reviewer/i);
  expect(diagram.getByLabelText("reviewer waits for engineer")).toHaveTextContent(/waits for engineer/i);
  fireEvent.click(panel.getByRole("button", {name: "Space tree"}));
  expect(await screen.findByRole("tree", {name: "Space tree"})).toBeVisible();
  fireEvent.click(screen.getByRole("tab", {name: /Activity/}));
  const button = within(await screen.findByTestId("deadlock-card")).getByRole("button", {name: /Cancel (engineer|reviewer)'s wait/});
  const waiter = button.textContent!.includes("engineer") ? engineer : reviewer;
  fireEvent.click(button);
  expect(await screen.findByTestId("deadlock-cleared")).toBeVisible();
  expect((await service.waitGraph.get(OWNER)).edges.map(e => e.waiter.id)).not.toContain(waiter.id);
});

it("shows the stalled pane’s measured signals and a frozen read of its output", async () => {
  clock -= 14 * 60_000;
  const node = await spawn("soak", "claude");
  await service.nodes.track(OWNER, { ref: {workspaceId: node.workspaceId, tabId: node.tabId}, state: "live", agentStatus: "working" });
  await service.watchdog.tick();
  clock += 14 * 60_000;
  expect((await service.watchdog.tick()).stalled).toBe(1);
  show();
  const card = within(await screen.findByRole("article", {name:"soak"}));
  expect(await card.findByText("Screen hash")).toBeVisible();
  expect(screen.getByText(/re-ping in 16m/)).toBeVisible();
  expect(await card.findByText("Unchanged")).toBeVisible();
  expect(card.getByRole("button", {name: "Move…"})).toBeDisabled();
  expect(card.getByRole("button", {name: "Move…"})).toHaveAccessibleDescription(/harness/i);
  expect(card.getByText("Last progress")).toBeVisible();
  expect(card.getByText("Wait graph")).toBeVisible();
  expect(card.getByText(/not blocked/i)).toBeVisible();
  expect(card.getByText("test run waiting for input").closest("pre")).toBeVisible();
  terminalScreen = "later output";
  expect(card.queryByText("later output")).toBeNull();
});

it("distinguishes the unreachable computer tile from the computer that answered", async () => {
  show(true);
  const list = within(await screen.findByRole("list", {name:"Computers"}));
  const banner = document.querySelector('[aria-label="Activity availability"] > [role="status"]');
  expect(banner?.getAttribute("data-tone")).toBe("needs-you");
  const failed = list.getByText("Build server").closest("li")!;
  const healthy = list.getByText("Main Computer").closest("li")!;
  expect(failed.style.background).toContain("--studio-tint-needs-you");
  expect(healthy.style.background).not.toContain("--studio-tint-needs-you");
  expect(within(failed).getByRole("button", {name:/retry/i})).toBeEnabled();
});
