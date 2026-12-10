// @vitest-environment gateway-renderer
import React from "react";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitForElementToBeRemoved, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createAgentsClient } from "../../../packages/ui/src/agents/agents-client";
import { AgentToastCard } from "../../../packages/ui/src/agents/AgentToastCard";
import { inboxRows } from "../../../packages/ui/src/agents/inbox-model";
import { approvalFor } from "../../../packages/ui/src/agents/inbox-actions";
import { AgentsPage } from "../../../packages/ui/src/agents/AgentsPage";
import { createAgentsInboxStore, type AgentsInboxStore } from "../../../packages/ui/src/agents/inbox-store";
import { createAgentOrchestrationServices, type AgentOrchestrationServices } from "../../../packages/gateway/src/agents/services";
import { createAgentsTestDb, OWNER } from "../../gateway/agents/support";
import { gatewayTransport } from "./support";

// The gateway-renderer DOM needs the native dialog methods to exercise the real Stop confirmation.
HTMLDialogElement.prototype.showModal ??= function showModal() { this.setAttribute("open", ""); };
HTMLDialogElement.prototype.close ??= function close() { this.removeAttribute("open"); };

let db: Awaited<ReturnType<typeof createAgentsTestDb>>;
let services: AgentOrchestrationServices;
let store: AgentsInboxStore;
let clock: number;
const sendText = vi.fn(async () => {});
const interrupt = vi.fn(async () => {});
const ref = { workspaceId: "w1", tabId: "t1" };

beforeEach(async () => {
  clock = Date.now();
  db = await createAgentsTestDb();
  services = await createAgentOrchestrationServices({ db: db.db, ownerId: OWNER, computerId: "main",
    now: () => new Date(clock), watchdogAutostart: false, homePath: "/home/matrix",
    runner: { async run(input) { input.onStarted?.({ ref, tab: { name: input.name } }); return { ref }; } },
    sendText, interrupt, terminate: async () => {},
  });
  const client = createAgentsClient(gatewayTransport(services));
  store = createAgentsInboxStore({ computers: [{ computerId: "main", name: "Main", client }] });
});

afterEach(async () => { cleanup(); store?.stop(); await services?.close(); await db?.close(); vi.clearAllMocks(); });

it("acts on the selected watchdog cycle when a different cycle is also live", async () => {
  const edges = [["a", "b"], ["b", "a"], ["c", "d"], ["d", "c"]] as const;
  for (const [i, [waiter, target]] of edges.entries()) {
    await db.db.insertInto("agent_wait_edges").values({
      id: `00000000-0000-4000-8000-00000000000${i}`, owner_id: OWNER,
      waiter_kind: "node", waiter_id: waiter, waiter_name: waiter, target_kind: "node", target_id: target,
      target_name: target, reason: "wait", lease_expires_at: new Date(clock + 60_000), created_at: new Date(clock),
    }).execute();
  }
  expect((await services.waitGraph.sweep(OWNER)).deadlocks).toBe(2);
  const waiter = { kind: "node" as const, id: "another", name: "Another agent" };
  await expect(services.waitGraph.register(OWNER, { waiter, target: waiter, reason: "wait" })).rejects.toMatchObject({ code: "wait_cycle" });
  store.start();
  render(<AgentsPage store={store} device="web" onOpen={vi.fn()} />);
  await screen.findByRole("button", { name: /c → d → c|d → c → d/ });
  const filters = within(screen.getByRole("group", { name: "Activity filters" }));
  fireEvent.click(filters.getByRole("button", { name: /^Deadlock( \d+)?$/ }));
  expect(filters.getByRole("button", { name: "Deadlock · 2" })).toBeVisible();
  // The row is a container (its info tip cannot sit inside the select button); "Prevented" labels the row.
  const prevented = within(screen.getByRole("button", { name: /Wait blocked · 409 wait_cycle/ }).closest<HTMLElement>("[data-prevented-row]")!);
  expect(prevented.getByText("Prevented")).toBeVisible();
  expect(prevented.getByText(/Another agent → Another agent/)).toBeVisible();
  const selectedRow = inboxRows(store.getSnapshot()).find(entry => /c → d|d → c/.test(entry.item.preview ?? ""))!;
  const openInbox = vi.fn();
  const openSource = vi.fn();
  const toast = render(<AgentToastCard store={store} row={selectedRow} needsYou={2} approval={approvalFor(store, selectedRow, "web")}
    onOpen={openSource} onOpenInbox={openInbox} onDismiss={vi.fn()} />);
  const notification = within(screen.getByTestId("agent-toast"));
  expect(notification.queryByTestId("deadlock-card")).toBeNull();
  expect(notification.getByText(selectedRow.item.preview!)).toBeVisible();
  fireEvent.click(screen.getByRole("tab", { name: /Running/ }));
  fireEvent.click(notification.getByRole("button", { name: "2 need you" }));
  expect(await screen.findByRole("tab", { name: /Activity/, selected: true })).toBeVisible();
  expect(openInbox).toHaveBeenCalledOnce();
  openInbox.mockClear();
  fireEvent.click(screen.getByRole("tab", { name: /Running/ }));
  fireEvent.click(notification.getByRole("button", { name: "Review" }));
  expect(openInbox).toHaveBeenCalledOnce();
  expect(openSource).not.toHaveBeenCalled();
  expect(await screen.findByRole("tab", { name: /Activity/, selected: true })).toBeVisible();
  expect((await screen.findByRole("button", {name: /c → d → c|d → c → d/}))).toHaveAttribute("aria-current", "true");
  act(() => store.activityReview?.select({ computerId: "main", itemId: "missing-item" }));
  expect(store.activityReview?.current()).toBeNull();
  toast.unmount();

  const card = await screen.findByTestId("deadlock-card");
  expect(within(card).getAllByText("c").length).toBeGreaterThan(0);
  expect(within(card).queryByText("a")).toBeNull();
  const footer = within(card).getByRole("group", { name: "Cycle actions" });
  expect(within(footer).queryByRole("button", { name: "Dismiss" })).toBeNull();
  const stop = vi.spyOn(store.clientFor("main")!.sessions, "stop");
  fireEvent.click(within(card).getByRole("button", { name: /^Stop / }));
  const confirmation = within(await screen.findByRole("dialog", { name: /^Stop / }));
  expect(stop).not.toHaveBeenCalled();
  fireEvent.click(confirmation.getByRole("button", { name: "Cancel" }));
  expect(stop).not.toHaveBeenCalled();
  fireEvent.click(within(card).getAllByRole("button", { name: /cancel wait|unblock/i })[0]!);
  expect(await screen.findByTestId("deadlock-cleared")).toBeVisible();
  expect((await services.waitGraph.get(OWNER)).edges.map(edge => edge.waiter.id).sort()).toEqual(
    expect.arrayContaining(["a", "b"]));
  expect((await services.waitGraph.get(OWNER)).edges).toHaveLength(3);
});

it("shows the selected pane's stale status separately without adding a second stalled alert", async () => {
  clock -= 14 * 60_000;
  await services.spawn.spawn(OWNER, { name: "Release soak", harness: "claude", clientRequestId: "stale-status",
    target: "tab", background: true, lifetime: "outlive", keep: true, pinSide: false }, { kind: "user" });
  await services.nodes.track(OWNER, { ref, state: "live", agentStatus: "working" });
  clock += 14 * 60_000;
  expect((await services.watchdog.tick()).stalled).toBe(1);
  store.start();
  render(<AgentsPage store={store} device="web" onOpen={vi.fn()} />);
  const list = within(await screen.findByRole("region", { name: "Activity items" }));
  const stale = within(await list.findByRole("group", { name: "Last reported status" }));
  expect(list.getByText("No progress for 14 min")).toBeVisible();
  expect(list.getByText(/^Idle since /)).toBeVisible();
  expect(stale.getByText("Release soak")).toBeVisible();
  expect(stale.getByText("Stale · 14m")).toBeVisible();
  expect(stale.getByText("Watchdog threshold: 10 min without output.")).toBeVisible();
  const filters = within(screen.getByRole("group", { name: "Activity filters" }));
  fireEvent.click(filters.getByRole("button", { name: /^Stalled( \d+)?$/ }));
  expect(filters.getByRole("button", { name: "Stalled · 1" })).toBeVisible();
  fireEvent.click(filters.getByRole("button", { name: /^Questions( \d+)?$/ }));
  expect(screen.queryByRole("group", { name: "Last reported status" })).toBeNull();
});

it("nudges and interrupts the stalled pane directly from the selected Activity item", async () => {
  await services.spawn.spawn(OWNER, { name: "soak", harness: "claude", clientRequestId: "stall-inspector",
    target: "tab", background: true, lifetime: "outlive", keep: true, pinSide: false }, { kind: "user" });
  await services.nodes.track(OWNER, { ref, state: "live", agentStatus: "working" });
  clock += 11 * 60_000;
  expect((await services.watchdog.tick()).stalled).toBe(1);
  store.start();
  const open = vi.fn();
  render(<AgentsPage store={store} device="web" onOpen={open} />);
  const card = within(await screen.findByRole("article", { name: "soak" }));
  const reminder = card.getByRole("button", { name: "An unread, delivered stall gets one reminder after 30 minutes." });
  expect(reminder.closest("p")).toBeNull();
  fireEvent.click(await card.findByRole("button", { name: "Nudge" }));
  expect(await screen.findByText(/Nudged/)).toBeVisible();
  expect(sendText).toHaveBeenLastCalledWith(ref, expect.stringContaining("Reply with your status"));
  fireEvent.click(card.getByRole("button", { name: "Interrupt" }));
  expect(await screen.findByText("Interrupted")).toBeVisible();
  expect(interrupt).toHaveBeenCalledWith(ref);
  interrupt.mockRejectedValueOnce(new Error("offline"));
  fireEvent.click(card.getByRole("button", { name: "Interrupt" }));
  expect(await screen.findByText("Couldn't interrupt this agent. Select Interrupt to try again.")).toBeVisible();
  fireEvent.click(card.getByRole("button", { name: "Interrupt" }));
  expect(await screen.findByText("Interrupted")).toBeVisible();
  await waitForElementToBeRemoved(() => screen.queryByText("Interrupted"), { timeout: 7_000 });
  fireEvent.click(card.getByRole("button", { name: "Open pane" }));
  expect(open).toHaveBeenCalledWith({ kind: "terminal", ...ref }, expect.objectContaining({ computerId: "main" }));
}, 15_000);

it("offers Retry when the selected cycle cannot be read, and shows its current state after recovery", async () => {
  const { DeadlockCard } = await import("../../../packages/ui/src/agents/DeadlockCard");
  const transport = gatewayTransport(services);
  let reads = 0;
  const client = createAgentsClient({ ...transport, request: async (path, init) => {
    reads++;
    return reads === 1 ? Response.json({ error: "unavailable" }, { status: 503 }) : transport.request(path, init);
  } });
  render(<DeadlockCard client={client} cycleId={"0".repeat(32)} />);
  const alert = await screen.findByRole("alert");
  fireEvent.click(within(alert).getByRole("button", { name: "Retry" }));
  expect(await screen.findByTestId("deadlock-cleared")).toBeVisible();
  expect(reads).toBe(2);
});
