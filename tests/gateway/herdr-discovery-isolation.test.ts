import { expect, it, vi } from "vitest";
import type { CanonicalChatDetailResponse } from "@matrix-os/contracts";
import { wrapExternalContent } from "@matrix-os/kernel/security/external-content";
import { discoverChatTerminals } from "../../packages/gateway/src/chat/herdr-discovery.js";
import { codexToolOutput } from "../../packages/gateway/src/coding-agents/codex-tool-output.mjs";
import { openToolOutput } from "../../packages/gateway/src/coding-agents/protected-tool-output.mjs";
import { terminalDiscoveryChoices, terminalSelectionReply } from "../../packages/ui/src/herdr-sessions/terminal-discovery-choices.js";
import { createCanonicalChatFixture } from "../contracts/fixtures/canonical-chat";
import { createFakeHerdrCore } from "./fixtures/fake-herdr-core-server.js";
import { dialMac, gateway, pair, testMac, unpair } from "./fixtures/desktop-link-harness.js";

async function linked(herdrInventory = false) {
  const computer = await gateway();
  const desktop = testMac();
  await pair(computer.http, desktop);
  const link = dialMac(computer.base, desktop, { revision: 1, core: createFakeHerdrCore(), herdrInventory });
  await link.ready();
  return { computer, desktop, link };
}

const local = { id: "gateway", name: "Gateway", online: true, terminals: [{ id: "t7", title: "build", status: null }] };

function persistedDiscovery(result: Awaited<ReturnType<typeof discoverChatTerminals>>) {
  const key = Buffer.alloc(32, 7);
  const toolCallId = "tool_discover";
  const label = "Use matrix-terminal.terminal_discover";
  const text = wrapExternalContent(JSON.stringify(result), { source: "terminal" });
  const persisted = codexToolOutput({ type: "mcpToolCall", result: { content: [{ type: "text", text }] } },
    false, { key, toolCallId });
  expect(persisted?.truncated).toBe(false);
  expect(persisted?.protectedOutput).toBeDefined();
  const saved = openToolOutput(key, toolCallId, persisted!.protectedOutput!);
  expect(saved).toBe(text);
  return { saved, toolCallId, label };
}

function selectableDiscovery(result: Awaited<ReturnType<typeof discoverChatTerminals>>, address: string) {
  const { saved, toolCallId, label } = persistedDiscovery(result);
  const { snapshot } = createCanonicalChatFixture("completed");
  const run = snapshot.runs[0]!;
  const base = { chatId: run.chatId, runId: run.id, occurredAt: run.createdAt };
  const { project, providerBinding, activeRun: _activeRun, ...chat } = snapshot.chat;
  const detail: CanonicalChatDetailResponse = {
    record: { chat: { ...chat, messageCount: 2 }, projectId: project?.projectId, providerBinding },
    messages: [...snapshot.messages, {
      id: "msg_discovery", chatId: run.chatId, runId: run.id, turnId: run.turnId,
      seq: 2, role: "assistant", state: "committed", createdAt: run.createdAt,
      parts: [{ type: "text", text: `1. Build terminal \`${address}\`` }],
    }],
    turns: snapshot.turns,
    runs: snapshot.runs,
    activities: [
      { ...base, id: "activity_discover", sequence: 1, type: "tool.progress", label, toolCallId, status: "running" },
      { ...base, id: "activity_output", sequence: 2, type: "tool.output", toolCallId, text: saved, truncated: false },
      { ...base, id: "activity_done", sequence: 3, type: "tool.progress", label, toolCallId, status: "completed" },
      { ...base, id: "activity_finish", sequence: 4, type: "run.status", status: "completed" },
    ],
  };
  return terminalDiscoveryChoices(detail, "desktop");
}

it("preserves the Computer overview and selectable focused results when inline terminal rows would truncate it", async () => {
  const { computer, desktop } = await linked(true);
  const revision = "a".repeat(64);
  const terminals = (offset: number) => Array.from({ length: 3 }, (_, index) => ({
    id: `t${offset + index + 1}`, title: `Build ${index + 1}: checks`, revision, status: null,
  }));
  const enrolled = Array.from({ length: 4 }, (_, index) => `sandbox-job-branch-${index}`);
  vi.spyOn(computer.registry!.adapter(desktop.deviceId)!, "listForLinkedChatControl").mockResolvedValue({
    available: true, status: "ready",
    sessions: enrolled.flatMap((machine, index) => terminals(index * 3).map(terminal => ({
      ...terminal, machine, tabId: "tt_" + "a".repeat(32),
    }))),
  });
  const adapter = { discoverTerminals: async () => ({ machines: [{ ...local, terminals: terminals(0) }] }) };
  const overview = await discoverChatTerminals(adapter, { action: "discover" }, computer.registry);
  persistedDiscovery(overview);
  const machine = `desktop:${desktop.deviceId}/machine:${enrolled[0]}`;
  expect(overview).toMatchObject({ total: 6, nextOffset: 5, machines: expect.arrayContaining([
    expect.objectContaining({ id: "gateway", online: true, terminalCount: 3 }),
    expect.objectContaining({ id: machine, online: true, terminalCount: 3 }),
  ]) });
  expect(overview.machines).toHaveLength(5);
  expect(overview.machines?.every(row => row.terminals === undefined)).toBe(true);
  const focused = await discoverChatTerminals(adapter, { action: "discover", machine }, computer.registry);
  const address = machine + "/t1";
  const choices = selectableDiscovery(focused, address);
  expect(terminalSelectionReply("Use #1 and run the checks", choices, "desktop"))
    .toMatchObject({ address, choice: { revision } });
});

it("continues focused discovery at the next unreturned terminal when escaped titles fill the saved output", async () => {
  const { computer, desktop } = await linked(true);
  const alias = "s".repeat(32);
  const revision = "b".repeat(64);
  const title = '"'.repeat(256);
  const sessions = Array.from({ length: 5 }, (_, index) => ({
    id: `t${index + 1}`, tabId: "tt_" + "b".repeat(32), machine: alias, title, status: null, revision,
  }));
  vi.spyOn(computer.registry!.adapter(desktop.deviceId)!, "listForLinkedChatControl").mockResolvedValue({
    available: true, status: "ready", sessions,
  });
  const machine = `desktop:${desktop.deviceId}/machine:${alias}`;
  const input = { action: "discover", machine } as const;
  const first = await discoverChatTerminals(null, input, computer.registry);
  const firstAddress = machine + "/t1";
  expect(selectableDiscovery(first, firstAddress)?.choices[0]).toMatchObject({ address: firstAddress, title, revision });
  expect(first).toMatchObject({ total: 5, nextOffset: 4 });
  const second = await discoverChatTerminals(null, { ...input, offset: first.nextOffset! }, computer.registry);
  const lastAddress = machine + "/t5";
  expect(selectableDiscovery(second, lastAddress)?.choices).toEqual([expect.objectContaining({ address: lastAddress, title, revision })]);
  expect(second).toMatchObject({ total: 5, nextOffset: null });
});

it("keeps the discovered process identity on both ordinary inventory views", async () => {
  const revision = "a".repeat(64);
  const adapter = { discoverTerminals: async () => ({ machines: [{
    ...local, terminals: [{ ...local.terminals[0]!, revision }],
  }] }) };
  expect(await discoverChatTerminals(adapter, { action: "discover" })).toMatchObject({
    machines: [{ id: "gateway", terminals: [{ address: "gateway/t7", revision }] }],
  });
  expect(await discoverChatTerminals(adapter, { action: "discover", machine: "gateway" })).toMatchObject({
    terminals: [{ address: "gateway/t7", revision }],
  });
});

it("continues discovering gateway terminals when desktop pairing storage is unavailable", async () => {
  const { computer } = await linked();
  vi.spyOn(computer.registry!, "chatLease").mockRejectedValue(new Error("pairing temporarily unavailable"));
  const found = await discoverChatTerminals({ discoverTerminals: async () => ({ machines: [local] }) },
    { action: "discover", query: "build" }, computer.registry);
  expect(found).toMatchObject({ partial: true, total: 1, terminals: [{ address: "gateway/t7" }] });
});

it("returns healthy inventory before the caller expires when a linked desktop never answers", async () => {
  const { computer, desktop } = await linked();
  const stalled = vi.spyOn(computer.registry!.adapter(desktop.deviceId)!, "listForLinkedChatControl")
    .mockImplementation(() => new Promise(() => {}));
  vi.useFakeTimers();
  try {
    const finished = vi.fn();
    const discovery = discoverChatTerminals({ discoverTerminals: async () => ({ machines: [local] }) },
      { action: "discover", query: "build" }, computer.registry);
    void discovery.then(finished);
    await vi.advanceTimersByTimeAsync(14_000);
    expect(stalled).toHaveBeenCalledOnce();
    expect(finished).toHaveBeenCalledWith(expect.objectContaining({
      partial: true, total: 1, terminals: [expect.objectContaining({ address: "gateway/t7" })],
    }));
  } finally {
    vi.useRealTimers();
    stalled.mockRestore();
  }
});

it("withholds a desktop revoked while a different computer's inventory was loading", async () => {
  const { computer, desktop } = await linked();
  const found = await discoverChatTerminals({
    discoverTerminals: async () => {
      expect((await unpair(computer.http, desktop, 1)).ok).toBe(true);
      return { machines: [local] };
    },
  }, { action: "discover" }, computer.registry);
  expect(found).toMatchObject({ total: 1, machines: [{ id: "gateway" }] });
});

it("reports the reachable Matrix host even when its terminal service has no inventory", async () => {
  const adapter = { discoverTerminals: async () => ({ machines: [] }) };
  const overview = await discoverChatTerminals(adapter, { action: "discover" });
  expect(overview).toMatchObject({ machines: [{ id: "gateway", online: true, terminalCount: null }] });
  expect(await discoverChatTerminals(adapter, { action: "discover", machine: "gateway" }))
    .toMatchObject({ status: "terminal_inventory_unavailable" });
});

it("identifies successive terminal pages from the same Computer and query", async () => {
  const adapter = { discoverTerminals: async () => ({ machines: [{ ...local, terminals: Array.from({ length: 6 }, (_, index) => ({
    id: `t${index + 1}`, title: `Build ${index + 1}`, status: null,
  })) }] }) };
  const input = { action: "discover", machine: "gateway", query: "BUILD" } as const;
  const first = await discoverChatTerminals(adapter, input);
  const second = await discoverChatTerminals(adapter, { ...input, offset: 5 });
  const alternate = await discoverChatTerminals(adapter, { ...input, query: "Build 1" });

  expect(first).toMatchObject({ total: 6, nextOffset: 5, pagination: { scope: expect.stringMatching(/^[a-f0-9]{64}$/), offset: 0 } });
  if (!("pagination" in first) || !first.pagination) throw new Error("Expected a scoped discovery page");
  expect(second).toMatchObject({ total: 6, nextOffset: null, pagination: { scope: first.pagination.scope, offset: 5 },
    terminals: [{ address: "gateway/t6" }] });
  expect(alternate).toMatchObject({ total: 1, nextOffset: null, pagination: { scope: expect.not.stringMatching(first.pagination.scope), offset: 0 } });
  expect(await discoverChatTerminals(adapter, { action: "discover", query: "BUILD", offset: 5 })).toMatchObject({
    total: 6, nextOffset: null, pagination: { scope: expect.not.stringMatching(first.pagination.scope), offset: 5 },
    terminals: [{ address: "gateway/t6" }],
  });
});

it("searches and pages machines reported by the owner's current Mac without fabricating terminal addresses", async () => {
  const { computer, desktop, link } = await linked(true);
  const registry = computer.registry!;
  const rows = [
    { name: "lab-build", state: "connected" },
    { name: "dev-host", state: "unreachable" },
    { name: "dev-host", state: "unknown", source: "matrix", runtimeSlot: "qa" },
    { name: "dev-host", state: "connected", source: "matrix", runtimeSlot: "pr-55" },
    { name: "core-duplicate", state: "unknown", core: "private" },
    { name: "core-duplicate", state: "connected" },
    ...["a", "b"].map(name => ({ name, state: "connected" })),
  ] as const;
  link.socket.send(JSON.stringify({ t: "pong", herdrMachines: rows }));
  await expect.poll(() => registry.linked()[0]?.herdrMachines?.length).toBe(rows.length);
  const discover = (filters = {}) => discoverChatTerminals(null, { action: "discover", ...filters }, registry);
  const overview = await discover();
  expect(overview).toMatchObject({ total: 10, nextOffset: 5 });
  expect(await discover({ offset: 5 })).toMatchObject({ total: 10, nextOffset: null });
  const lab = await discover({ machineQuery: "BuIlD", onlineOnly: true });
  const coreId = "via:" + desktop.deviceId + ":private-herdr:core-duplicate";
  expect((await discover({ machineQuery: "core-duplicate" })).machines).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: coreId, core: "private", state: "unknown" }),
    expect.objectContaining({ id: "via:" + desktop.deviceId + ":herdr:core-duplicate", state: "connected" }),
  ]));
  expect(await discover({ machine: coreId })).toMatchObject({ status: "inventory_only", core: "private" });
  const id = "via:" + desktop.deviceId + ":herdr:lab-build";
  expect(lab).toMatchObject({ total: 1, machines: [{ id, name: "lab-build", online: true, terminalCount: null,
    inventoryOnly: true, state: "connected", via: expect.objectContaining({ id: "desktop:" + desktop.deviceId }) }] });
  expect(await discover({ machine: id })).toMatchObject({ machine: id, status: "inventory_only" });
  const aliases = await discover({ machineQuery: "dev-host" });
  expect(aliases).toMatchObject({ total: 3, machines: expect.arrayContaining([
    expect.objectContaining({ id: "via:" + desktop.deviceId + ":herdr:dev-host", online: null, state: "unreachable" }),
    expect.objectContaining({ id: "via:" + desktop.deviceId + ":matrix:dev-host:qa", runtimeSlot: "qa", online: null, state: "unknown" }),
  ]) });
  expect(await discover({ machineQuery: "PR-55", onlineOnly: true })).toMatchObject({ total: 1, machines: [
    { id: "via:" + desktop.deviceId + ":matrix:dev-host:pr-55", online: true, inventoryOnly: true },
  ] });
  expect(await discover({ machine: "via:" + desktop.deviceId + ":matrix:dev-host:qa" })).toMatchObject({ status: "inventory_only" });
});

it("retains the owner's paired desktop while disconnected, excluding its stale remote inventory", async () => {
  const { computer, desktop, link } = await linked(true);
  const registry = computer.registry!;
  link.socket.send(JSON.stringify({ t: "pong", herdrMachines: [{ name: "remote", state: "connected" }] }));
  await expect.poll(() => registry.linked()[0]?.herdrMachines?.length).toBe(1);
  link.socket.close();
  await link.closed();
  const discover = (onlineOnly?: boolean) => discoverChatTerminals(null, { action: "discover", onlineOnly }, registry);
  expect(await discover()).toMatchObject({ total: 2, machines: [{ id: "gateway" }, { id: "desktop:" + desktop.deviceId, online: false, terminalCount: null }] });
  expect(await discover(true)).toMatchObject({ total: 1, machines: [{ id: "gateway" }] });
  expect((await unpair(computer.http, desktop, 1)).ok).toBe(true);
  expect(await discover()).toMatchObject({ total: 1, machines: [{ id: "gateway" }] });
});
