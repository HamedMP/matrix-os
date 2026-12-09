/**
 * User outcome: Slack thread context reaches one run and then disappears.
 * Faults detected: context staged with no path to the model (it would only sit
 * in memory), unbounded growth, entries outliving their TTL or shutdown, and
 * byte caps that split a character.
 */
import { describe, expect, it, vi } from "vitest";
import { SLACK_EPHEMERAL_CONTEXT_MAX_BYTES } from "@matrix-os/contracts";
import {
  SLACK_EPHEMERAL_CONTEXT_MAX_ENTRIES,
  SLACK_EPHEMERAL_CONTEXT_TTL_MS,
  SlackEphemeralContext,
  truncateUtf8,
  type ChatEphemeralContextPort,
} from "../../packages/gateway/src/slack/ephemeral-context.js";

function portSpy() {
  let reader: ((id: string) => string | null) | null = null;
  const unregister = vi.fn(() => { reader = null; });
  const port: ChatEphemeralContextPort = { registerSource: vi.fn((_source, read) => { reader = read; return unregister; }) };
  return { port, unregister, read: (id: string) => reader?.(id) ?? null };
}

describe("Slack ephemeral context (R-S8)", () => {
  it("stages nothing without the WS-5 port, so the caller stores the unavailable note", () => {
    const context = new SlackEphemeralContext();
    expect(context.available).toBe(false);
    expect(context.stage("req1", "thread")).toBe(false);
    expect(context.read("req1")).toBeNull();
    expect(context.size).toBe(0);
  });

  it("serves staged context to the Chat through the port and forgets it on release", () => {
    const spy = portSpy();
    const context = new SlackEphemeralContext({ port: spy.port });
    expect(spy.port.registerSource).toHaveBeenCalledWith("slack", expect.any(Function));
    expect(context.stage("req1", "thread text")).toBe(true);
    expect(spy.read("req1")).toBe("thread text");
    context.release("req1");
    expect(spy.read("req1")).toBeNull();
  });

  it("expires entries after 30 minutes", () => {
    let now = new Date("2026-12-08T00:00:00Z");
    const context = new SlackEphemeralContext({ port: portSpy().port, now: () => now });
    context.stage("req1", "thread");
    now = new Date(now.getTime() + SLACK_EPHEMERAL_CONTEXT_TTL_MS - 1);
    expect(context.read("req1")).toBe("thread");
    now = new Date(now.getTime() + 1);
    expect(context.read("req1")).toBeNull();
  });

  it("caps entries at 256 by evicting the oldest", () => {
    const context = new SlackEphemeralContext({ port: portSpy().port });
    for (let index = 0; index <= SLACK_EPHEMERAL_CONTEXT_MAX_ENTRIES; index++) context.stage(`req${index}`, `context ${index}`);
    expect(context.size).toBe(SLACK_EPHEMERAL_CONTEXT_MAX_ENTRIES);
    expect(context.read("req0")).toBeNull();
    expect(context.read(`req${SLACK_EPHEMERAL_CONTEXT_MAX_ENTRIES}`)).toBe(`context ${SLACK_EPHEMERAL_CONTEXT_MAX_ENTRIES}`);
  });

  it("caps one entry at 16 KiB without splitting a character", () => {
    const context = new SlackEphemeralContext({ port: portSpy().port });
    context.stage("req1", "\u{1F642}".repeat(SLACK_EPHEMERAL_CONTEXT_MAX_BYTES));
    const stored = context.read("req1")!;
    expect(Buffer.byteLength(stored, "utf8")).toBeLessThanOrEqual(SLACK_EPHEMERAL_CONTEXT_MAX_BYTES);
    expect(stored.isWellFormed()).toBe(true);
    expect(truncateUtf8("abc", 2)).toBe("ab");
  });

  it("clears everything and unregisters on close", () => {
    const spy = portSpy();
    const context = new SlackEphemeralContext({ port: spy.port });
    context.stage("req1", "thread");
    context.close();
    expect(spy.unregister).toHaveBeenCalledOnce();
    expect(context.size).toBe(0);
    expect(context.available).toBe(false);
    expect(context.stage("req2", "thread")).toBe(false);
  });
});
