import { randomUUID } from "node:crypto";
import type { Kysely } from "kysely";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { bootstrapAgentsDatabase } from "../../../packages/gateway/src/agents/database.js";
import { bootstrapMissionDatabase, type MissionDatabase } from "../../../packages/gateway/src/agents/mission/database.js";
import { createPagesService } from "../../../packages/gateway/src/agents/mission/pages-service.js";
import { createAgentsTestDb, OWNER } from "./support.js";

/**
 * P1 cloud85-page-send-retry-identity: a retried page message is bound to the agent, text and ordered references
 * it was first sent with, and is dispatched at most once, also when two invocations overlap.
 */
const NOW = new Date("2026-12-09T10:00:00.000Z");
let db: Kysely<MissionDatabase>;
let close: () => Promise<void>;

beforeEach(async () => {
  const test = await createAgentsTestDb();
  db = test.db as unknown as Kysely<MissionDatabase>;
  close = test.close;
  await bootstrapAgentsDatabase(test.db);
  await bootstrapMissionDatabase(db);
  for (const [id, name] of [["node-a", "agent-a"], ["node-b", "agent-b"], ["node-src", "source"]] as const) {
    await db.insertInto("agent_nodes").values({
      id, owner_id: OWNER, computer_id: "primary", workspace_id: "matrix-os", tab_id: `tab-${id}`, incarnation: "1", parent_node_id: null, space_id: null, name, labels: "[]",
      harness: "claude", template: null, placement: "tab", focus: false, pin_side: false, lifetime: "outlive", keep: false, state: "live", exit_code: null, created_by: "agent",
      depth: 0, display_name: null, pinned: false, archived_at: null, deleted_at: null, revision: 1, last_progress_at: NOW, created_at: NOW, finished_at: null,
    } as never).execute();
  }
  for (const id of ["b-r-1", "b-r-2"]) {
    await db.insertInto("agent_blocks").values({ id, owner_id: OWNER, lineage_id: "node-src", parent_block_id: null, kind: "note", position: id,
      content: JSON.stringify({ text: id }), revision: 0, created_at: NOW, archived_at: null } as never).execute();
  }
});
afterEach(async () => close());

/** A sender that records each dispatch and can hold or fail it. */
function recordingSender() {
  const calls: Array<{ nodeId: string; text: string }> = [];
  let mode: "ok" | "fail" | "hold" = "ok";
  let release: () => void = () => undefined;
  return {
    calls,
    set(next: typeof mode) { mode = next; },
    release: () => release(),
    send: async (_owner: string, nodeId: string, text: string) => {
      calls.push({ nodeId, text });
      if (mode === "fail") throw new Error("pane gone");
      if (mode === "hold") await new Promise<void>((resolve) => { release = resolve; });
    },
  };
}

describe("page send retries keep their identity (P1)", () => {
  async function firstFailed() {
    const sender = recordingSender();
    const pages = createPagesService({ db, decisions: { decide: async () => ({}) as never }, send: sender.send, now: () => NOW });
    const request = { lineageId: "node-a", text: "Status?", refs: [{ lineageId: "node-src", blockId: "b-r-1" }, { lineageId: "node-src", blockId: "b-r-2" }], clientRequestId: randomUUID() };
    sender.set("fail");
    await expect(pages.send(OWNER, request)).rejects.toThrow("pane gone");
    sender.set("ok");
    sender.calls.length = 0;
    return { sender, pages, request };
  }

  // Fault: a retry under the same id sent to agent B while agent A's stored message is marked sent.
  it("refuses a retry to another agent and dispatches nothing", async () => {
    const { sender, pages, request } = await firstFailed();
    await expect(pages.send(OWNER, { ...request, lineageId: "node-b" })).rejects.toMatchObject({ code: "conflict" });
    expect(sender.calls).toEqual([]);
  });

  it("refuses a retry with another body or other references, and keeps the original retryable", async () => {
    const { sender, pages, request } = await firstFailed();
    await expect(pages.send(OWNER, { ...request, text: "Something else" })).rejects.toMatchObject({ code: "conflict" });
    await expect(pages.send(OWNER, { ...request, refs: [...request.refs].reverse() })).rejects.toMatchObject({ code: "conflict" });
    await expect(pages.send(OWNER, { ...request, refs: request.refs.slice(0, 1) })).rejects.toMatchObject({ code: "conflict" });
    expect(sender.calls).toEqual([]);
    await pages.send(OWNER, request);
    expect(sender.calls).toEqual([expect.objectContaining({ nodeId: "node-a" })]);
  });

  // Fault: two overlapping retries both claim the pending message and dispatch it twice.
  it("dispatches at most once when a second invocation overlaps a delayed first dispatch", async () => {
    const { sender, pages, request } = await firstFailed();
    sender.set("hold");
    const first = pages.send(OWNER, request);
    await expect.poll(() => sender.calls.length).toBe(1);
    await expect(pages.send(OWNER, request)).rejects.toMatchObject({ code: "rate_limited" });
    sender.release();
    await first;
    await pages.send(OWNER, request);
    expect(sender.calls).toHaveLength(1);
  });

  it("still delivers a pending message stored in the previous format", async () => {
    const sender = recordingSender();
    const pages = createPagesService({ db, decisions: { decide: async () => ({}) as never }, send: sender.send, now: () => NOW });
    const clientRequestId = randomUUID();
    const blockId = `b-${clientRequestId.replaceAll("-", "").slice(0, 24)}`;
    await db.insertInto("agent_blocks").values({ id: blockId, owner_id: OWNER, lineage_id: "node-a", parent_block_id: null, kind: "message", position: "z1",
      content: JSON.stringify({ author: "user", from: null, relation: null, headline: null, text: "Old", delivery: "pending" }), revision: 0, created_at: NOW, archived_at: null } as never).execute();
    await db.insertInto("agent_refs").values({ id: randomUUID(), owner_id: OWNER, from_lineage_id: "node-a", from_block_id: blockId, to_lineage_id: "node-src", to_block_id: "b-r-1",
      kind: "mention", excerpt: "Old", created_at: NOW } as never).execute();
    await expect(pages.send(OWNER, { lineageId: "node-b", text: "Old", refs: [{ lineageId: "node-src", blockId: "b-r-1" }], clientRequestId })).rejects.toMatchObject({ code: "conflict" });
    await pages.send(OWNER, { lineageId: "node-a", text: "Old", refs: [{ lineageId: "node-src", blockId: "b-r-1" }], clientRequestId });
    expect(sender.calls).toEqual([expect.objectContaining({ nodeId: "node-a" })]);
  });
});
