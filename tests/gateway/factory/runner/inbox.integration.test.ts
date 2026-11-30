import { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FactoryRelayMessage } from "@matrix-os/contracts/factory";
import { createTestPGlite } from "../../../helpers/pglite-test-helper.js";
import { bootstrapFactoryDatabase, type FactoryDatabase } from "../../../../packages/gateway/src/factory/store/database.js";
import { FactoryRepository } from "../../../../packages/gateway/src/factory/store/repository.js";
import { backoffMs, createFactoryInbox } from "../../../../packages/gateway/src/factory/runner/inbox.js";
import { createTerminalAgentRegistry } from "../../../../packages/gateway/src/terminal-agent/registry.js";
import { createFactoryTerminalPort } from "../../../../packages/gateway/src/factory/runner/terminal-port.js";
import { dispatchMessage } from "./runner-fixture.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

describe("runner outbox", () => {
  let db: Kysely<FactoryDatabase>;
  let now: Date;
  let store: FactoryRepository;
  beforeEach(async () => {
    db = new Kysely<FactoryDatabase>({ dialect: (await createTestPGlite()).dialect });
    await bootstrapFactoryDatabase(db);
    now = new Date("2026-11-29T10:00:00Z");
    store = new FactoryRepository(db, { now: () => now });
  });
  afterEach(async () => { await db.destroy(); });

  it("keeps events in order while the coordinator is away and backs off up to 10 minutes", async () => {
    let up = false;
    const delivered: FactoryRelayMessage[] = [];
    const targets: string[] = [];
    const inbox = createFactoryInbox({
      store, now: () => now, flushMs: 60_000, log: () => undefined,
      relay: { send: async (target, message) => { targets.push(target); if (!up) return { status: 503 }; delivered.push(message); return { status: 202 }; } },
    });
    try {
      expect((await inbox.receive(dispatchMessage(), { slot: "primary" })).fresh).toBe(true);
      expect((await inbox.receive(dispatchMessage(), { slot: "primary" })).fresh).toBe(false);
      await inbox.emit("stg_implement001", { kind: "started", terminalRef: null });
      await inbox.flush();
      // The first event failed, so the second was not tried out of order.
      expect(targets).toEqual(["primary"]);
      expect(await store.outboxCount()).toBe(2);
      up = true;
      // Back from the outage, but the first event waits for its retry time and the second waits behind it.
      await inbox.flush();
      expect(delivered).toHaveLength(0);
      now = new Date(now.getTime() + backoffMs(0));
      await inbox.flush();
      expect(delivered.map((message) => message.type === "stage.event" ? [message.seq, message.event.kind] : null)).toEqual([[1, "accepted"], [2, "started"]]);
      expect(await store.outboxCount()).toBe(0);
      expect(backoffMs(20)).toBe(10 * 60_000);
    } finally {
      await inbox.close();
    }
  });

  // Fault detected: the final status committed before its event, so a failed append left an ended row whose result never left.
  it("ends a stage run and queues its terminal event together", async () => {
    const inbox = createFactoryInbox({ store, now: () => now, flushMs: 60_000, log: () => undefined, relay: { send: async () => ({ status: 503 }) } });
    try {
      await inbox.receive(dispatchMessage(), { slot: "primary" }); // queues `accepted`
      const append = vi.spyOn(FactoryRepository.prototype, "outboxAppend").mockRejectedValueOnce(new Error("database went away"));
      await expect(inbox.end("stg_implement001", ["received", "running"], "finished", { kind: "finished", result: { summary: "ok", testsRun: [] } })).rejects.toThrow();
      append.mockRestore();
      expect(await inbox.isOpen("stg_implement001")).toBe(true);
      expect(await inbox.end("stg_implement001", ["received", "running"], "finished", { kind: "finished", result: { summary: "ok", testsRun: [] } })).toBe(true);
      expect(await inbox.isOpen("stg_implement001")).toBe(false);
      expect(await store.outboxCount()).toBe(2);
      expect(await inbox.end("stg_implement001", ["received", "running"], "failed", { kind: "failed", code: "cancelled", retryable: false })).toBe(false);
      expect(await store.outboxCount()).toBe(2);
    } finally {
      await inbox.close();
    }
  });
});

const WS = "tws_00000000000000000000000000000001";

describe("terminal port adapter", () => {
  let home: string;
  beforeEach(async () => { home = await mkdtemp(join(tmpdir(), "factory-port-")); });
  afterEach(async () => { await rm(home, { recursive: true, force: true }); });

  it("finds a stage's live tab by label and ignores ended tabs and reused tab ids", async () => {
    const registry = createTerminalAgentRegistry({ homePath: home });
    const ref = { workspaceId: WS, tabId: "tt_00000000000000000000000000000001" };
    await registry.upsert(ref, (current) => ({ ...current, incarnation: `ti_${"a".repeat(32)}`, labels: { factory_stage_run: "stg_implement001" } }));
    let tab = { id: ref.tabId, workspaceId: ref.workspaceId, name: "x", cwd: "", status: "running", revision: 0, order: 0, accessScope: "owner", incarnation: `ti_${"a".repeat(32)}` };
    const runtime = {
      listWorkspaces: async () => [{ id: ref.workspaceId, tabs: [tab] }] as never,
      terminateTab: async () => undefined,
    };
    const port = createFactoryTerminalPort({
      agents: { run: async () => { throw new Error("unused"); } },
      verbs: { send: async () => ({ sent: true as const, heldMs: 0 }), interrupt: async () => ({}) as never, read: async () => ({ screen: "", history: "", lines: 0 }) },
      status: { list: async () => new Map(), get: async () => ({ status: "working" }) as never },
      registry, runtime,
    });
    expect(await port.findStageTab("stg_implement001")).toEqual(ref);
    expect(await port.status(ref)).toBe("working");
    tab = { ...tab, incarnation: `ti_${"b".repeat(32)}` };
    expect(await port.findStageTab("stg_implement001")).toBeUndefined();
    tab = { ...tab, incarnation: `ti_${"a".repeat(32)}`, status: "exited" };
    expect(await port.findStageTab("stg_implement001")).toBeUndefined();
    expect(await port.status(ref)).toBe("exited");
  });

  // Fault detected: any process holding the stage token (another tab, a child shell elsewhere) could act as the stage's agent.
  it("names the stage of the caller's own tab, and nothing for another tab or an unknown pane", async () => {
    const registry = createTerminalAgentRegistry({ homePath: home });
    const ref = { workspaceId: WS, tabId: "tt_00000000000000000000000000000001" };
    const other = { workspaceId: WS, tabId: "tt_00000000000000000000000000000002" };
    await registry.upsert(ref, (current) => ({ ...current, incarnation: `ti_${"a".repeat(32)}`, labels: { factory_stage_run: "stg_implement001" } }));
    await registry.upsert(other, (current) => ({ ...current, incarnation: `ti_${"c".repeat(32)}`, labels: {} }));
    const tab = (id: string, incarnation: string) => ({ id, workspaceId: WS, name: "x", cwd: "", status: "running", revision: 0, order: 0, accessScope: "owner", incarnation });
    let tabs = [tab(ref.tabId, `ti_${"a".repeat(32)}`), tab(other.tabId, `ti_${"c".repeat(32)}`)];
    const panes: Record<string, typeof ref> = { "3": ref, "4": other };
    const port = createFactoryTerminalPort({
      agents: { run: async () => { throw new Error("unused"); }, resolveCaller: async (caller) => panes[caller.paneId] },
      verbs: { send: async () => ({ sent: true as const, heldMs: 0 }), interrupt: async () => ({}) as never, read: async () => ({ screen: "", history: "", lines: 0 }) },
      status: { list: async () => new Map(), get: async () => ({ status: "working" }) as never },
      registry, runtime: { listWorkspaces: async () => [{ id: WS, tabs }] as never, terminateTab: async () => undefined },
    });
    const session = `matrix-w-${"0".repeat(32)}`;
    expect(await port.callerStageRun({ sessionName: session, paneId: "3" })).toBe("stg_implement001");
    expect(await port.callerStageRun({ sessionName: session, paneId: "4" })).toBeNull();
    expect(await port.callerStageRun({ sessionName: session, paneId: "9" })).toBeNull();
    // A reused tab id (a later incarnation) is not the labelled stage tab.
    tabs = [tab(ref.tabId, `ti_${"b".repeat(32)}`)];
    expect(await port.callerStageRun({ sessionName: session, paneId: "3" })).toBeNull();
  });
});
