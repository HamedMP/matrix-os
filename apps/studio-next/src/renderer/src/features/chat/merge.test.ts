import { describe, expect, it } from "vitest";
import type { CanonicalChatContent, CanonicalChatDetailResponse } from "@matrix-os/contracts";
import { applyContent, createSseParser } from "./merge";

const CHAT = "chat_0123456789abcdef0123456789abcdef";
const T0 = "2026-12-09T10:00:00.000Z";
const record = (revision: number) => ({
  chat: { id: CHAT, ownerScope: { type: "personal", ownerId: "u" }, title: "t", lifecycle: "active", attention: "none", revision, messageCount: 1, createdAt: T0, updatedAt: T0 },
}) as CanonicalChatDetailResponse["record"];
const pending = (text: string) => ({ id: "msg_a", chatId: CHAT, seq: 2, role: "assistant", state: "pending", turnId: "cturn_1", runId: "run_1", parts: [{ type: "text", text }], createdAt: T0 }) as CanonicalChatDetailResponse["messages"][number];
const base = { record: record(1), messages: [], turns: [], runs: [], activities: [] } as unknown as CanonicalChatDetailResponse;

describe("applyContent", () => {
  it("inserts a streamed reply, then appends each delta at its offset (repeats are idempotent)", () => {
    let detail = applyContent(base, { record: record(2), messageDelta: { message: pending("Hel"), partIndex: 0, offset: 0 } } as CanonicalChatContent);
    expect(detail.messages[0]?.parts[0]).toEqual({ type: "text", text: "Hel" });
    detail = applyContent(detail, { record: record(3), messageDelta: { message: pending("lo"), partIndex: 0, offset: 3 } } as CanonicalChatContent);
    detail = applyContent(detail, { record: record(3), messageDelta: { message: pending("lo"), partIndex: 0, offset: 3 } } as CanonicalChatContent);
    expect(detail.messages[0]?.parts[0]).toEqual({ type: "text", text: "Hello" });
    expect(detail.record.chat.revision).toBe(3);
  });

  it("upserts entities by id and drops removed activities", () => {
    const activity = { type: "run.status", id: "a1", chatId: CHAT, runId: "run_1", occurredAt: T0, status: "running" } as const;
    let detail = applyContent(base, { record: record(2), activities: [activity] } as unknown as CanonicalChatContent);
    detail = applyContent(detail, { record: record(3), activities: [{ ...activity, status: "completed" }] } as unknown as CanonicalChatContent);
    expect(detail.activities).toHaveLength(1);
    expect(detail.activities[0]).toMatchObject({ status: "completed" });
    detail = applyContent(detail, { record: record(4), removedActivityIds: ["a1"] } as unknown as CanonicalChatContent);
    expect(detail.activities).toHaveLength(0);
  });

  it("ignores an older revision", () => {
    const newer = { ...base, record: record(5) };
    expect(applyContent(newer, { record: record(4), messageDelta: { message: pending("x"), partIndex: 0, offset: 0 } } as CanonicalChatContent)).toBe(newer);
  });
});

describe("createSseParser", () => {
  it("emits one JSON frame per event across chunk boundaries and skips comments", () => {
    const frames: unknown[] = [];
    const parse = createSseParser((frame) => frames.push(frame));
    parse(": heartbeat\n\nid: 4\ndata: {\"type\":\"chat.str");
    parse("eam.attached\"}\n\ndata: {\"a\":1}\r\n\r\n");
    expect(frames).toEqual([{ type: "chat.stream.attached" }, { a: 1 }]);
  });

  it("drops malformed and oversized frames without throwing", () => {
    const frames: unknown[] = [];
    const parse = createSseParser((frame) => frames.push(frame), 32);
    parse("data: {not json}\n\n");
    parse(`data: ${JSON.stringify({ text: "x".repeat(64) })}\n\n`);
    parse("data: {\"ok\":true}\n\n");
    expect(frames).toEqual([{ ok: true }]);
  });
});
