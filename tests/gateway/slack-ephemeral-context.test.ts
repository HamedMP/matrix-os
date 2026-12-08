/**
 * User outcome: Slack thread context reaches one run and then disappears.
 * Faults detected: context staged with no path to the model (it would only sit
 * in memory), unbounded growth, entries outliving their TTL or shutdown, and
 * byte caps that split a character.
 */
import { describe, expect, it, vi } from "vitest";
import { SLACK_EPHEMERAL_CONTEXT_MAX_BYTES } from "@matrix-os/contracts";
import { Kysely, sql } from "kysely";
import { createTestPGlite } from "../helpers/pglite-test-helper.js";
import { createChatSeams, type ChatEphemeralRequest } from "../../packages/gateway/src/chat/chat-seams.js";
import {
  SLACK_EPHEMERAL_CONTEXT_MAX_ENTRIES,
  SLACK_EPHEMERAL_CONTEXT_TTL_MS,
  SlackEphemeralContext,
  slackEphemeralScope,
  truncateUtf8,
  type SlackEphemeralContextPort,
} from "../../packages/gateway/src/slack/ephemeral-context.js";

function portSpy() {
  let reader: ((request: ChatEphemeralRequest) => string | null | Promise<string | null>) | null = null;
  const unregister = vi.fn(() => { reader = null; });
  const port: SlackEphemeralContextPort = { registerSource: vi.fn((_source, read) => { reader = read; return unregister; }) };
  return { port, unregister, read: (req: ChatEphemeralRequest) => reader?.(req) ?? null };
}

const scope = (clientRequestId: string) => ({ owner: { type: "personal" as const, ownerId: "user_slack" }, chatId: "chat_one", clientRequestId });
const request = (clientRequestId: string): ChatEphemeralRequest => ({ ...scope(clientRequestId), runId: "run_one", turnId: "turn_one" });

describe("Slack ephemeral context (R-S8)", () => {
  it("stages nothing without the WS-5 port, so the caller stores the unavailable note", () => {
    const context = new SlackEphemeralContext();
    expect(context.available).toBe(false);
    expect(context.stage(scope("req1"), "thread")).toBe(false);
    expect(context.read(scope("req1"))).toBeNull();
    expect(context.size).toBe(0);
  });

  it("serves staged context to the Chat through the port and forgets it on release", () => {
    const spy = portSpy();
    const context = new SlackEphemeralContext({ port: spy.port });
    expect(spy.port.registerSource).toHaveBeenCalledWith("slack", expect.any(Function));
    expect(context.stage(scope("req1"), "thread text")).toBe(true);
    expect(spy.read(request("req1"))).toBe("thread text");
    expect(spy.read({ ...request("req1"), owner: { type: "personal", ownerId: "user_other" } })).toBeNull();
    expect(spy.read({ ...request("req1"), chatId: "chat_other" })).toBeNull();
    expect(spy.read(request("req2"))).toBeNull();
    context.release(scope("req1"));
    expect(spy.read(request("req1"))).toBeNull();
  });

  it("uses the canonical Chat port to read context for the matching admitted turn only", async () => {
    const { dialect } = await createTestPGlite();
    const db = new Kysely<unknown>({ dialect });
    const seams = createChatSeams({ db, addOutboxObserver: () => ({ dispose() {} }) });
    const context = new SlackEphemeralContext({ port: seams.ephemeralContext });
    try {
      await sql`CREATE TABLE chats (id text PRIMARY KEY, owner_type text NOT NULL, owner_id text NOT NULL)`.execute(db);
      await sql`CREATE TABLE chat_turns (id text PRIMARY KEY, chat_id text NOT NULL, client_request_id text NOT NULL)`.execute(db);
      await sql`INSERT INTO chats VALUES ('chat_one', 'personal', 'user_slack'), ('chat_other', 'personal', 'user_slack')`.execute(db);
      const canonicalRequestId = "req_abcdef0123455678a012abcdef012345";
      await sql`INSERT INTO chat_turns VALUES ('turn_one', 'chat_one', ${canonicalRequestId}), ('turn_other', 'chat_other', ${canonicalRequestId})`.execute(db);
      const receiptScope = slackEphemeralScope("user_slack", "chat_one", "abcdef01-2345-5678-a012-abcdef012345");
      expect(context.stage(receiptScope, "Interview notes")).toBe(true);
      const owner = receiptScope.owner;
      const ownRun = { id: "run_one", chatId: "chat_one", turnId: "turn_one" };
      expect(await seams.ephemeralContext.forRun(owner, ownRun)).toEqual([{ source: "slack", text: "Interview notes" }]);
      expect(await seams.ephemeralContext.forRun(owner, { id: "run_other", chatId: "chat_other", turnId: "turn_other" })).toEqual([]);
      context.close();
      expect(await seams.ephemeralContext.forRun(owner, ownRun)).toEqual([]);
    } finally {
      context.close();
      seams.close();
      await db.destroy();
    }
  });

  it("expires entries after 30 minutes", () => {
    let now = new Date("2026-12-08T00:00:00Z");
    const context = new SlackEphemeralContext({ port: portSpy().port, now: () => now });
    context.stage(scope("req1"), "thread");
    now = new Date(now.getTime() + SLACK_EPHEMERAL_CONTEXT_TTL_MS - 1);
    expect(context.read(scope("req1"))).toBe("thread");
    now = new Date(now.getTime() + 1);
    expect(context.read(scope("req1"))).toBeNull();
  });

  it("caps entries at 256 by evicting the oldest", () => {
    const context = new SlackEphemeralContext({ port: portSpy().port });
    for (let index = 0; index <= SLACK_EPHEMERAL_CONTEXT_MAX_ENTRIES; index++) context.stage(scope(`req${index}`), `context ${index}`);
    expect(context.size).toBe(SLACK_EPHEMERAL_CONTEXT_MAX_ENTRIES);
    expect(context.read(scope("req0"))).toBeNull();
    expect(context.read(scope(`req${SLACK_EPHEMERAL_CONTEXT_MAX_ENTRIES}`))).toBe(`context ${SLACK_EPHEMERAL_CONTEXT_MAX_ENTRIES}`);
  });

  it("caps one entry at 16 KiB without splitting a character", () => {
    const context = new SlackEphemeralContext({ port: portSpy().port });
    context.stage(scope("req1"), "\u{1F642}".repeat(SLACK_EPHEMERAL_CONTEXT_MAX_BYTES));
    const stored = context.read(scope("req1"))!;
    expect(Buffer.byteLength(stored, "utf8")).toBeLessThanOrEqual(SLACK_EPHEMERAL_CONTEXT_MAX_BYTES);
    expect(stored.isWellFormed()).toBe(true);
    expect(truncateUtf8("abc", 2)).toBe("ab");
  });

  it("clears everything and unregisters on close", () => {
    const spy = portSpy();
    const context = new SlackEphemeralContext({ port: spy.port });
    context.stage(scope("req1"), "thread");
    context.close();
    expect(spy.unregister).toHaveBeenCalledOnce();
    expect(context.size).toBe(0);
    expect(context.available).toBe(false);
    expect(context.stage(scope("req2"), "thread")).toBe(false);
  });
});
