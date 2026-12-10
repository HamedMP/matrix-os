// Detects (attention shelves, Hamed 14:3x; Figma 97.7 / 97.9): a send or new work silently un-archiving an item; a
// snooze that never wakes (timed or until the agent replies); a settle that hides new work done after it; repeated
// visits writing a history entry each time; an undo that overwrites a newer change; two surfaces keying the same
// item differently; and unbounded or executable input reaching the store.
import { describe, expect, it } from "vitest";
import {
  ATTENTION_IDLE_SETTLE_DEFAULT_DAYS,
  AttentionItemRefSchema,
  AttentionSetInputSchema,
  applyAttentionAction,
  attentionItemKey,
  effectiveAttention,
  type AttentionState,
} from "../../packages/contracts/src/studio/attention.js";
import { defaultUiConfig } from "../../packages/contracts/src/studio/ui-config.js";

const WS = `tws_${"a".repeat(32)}`;
const TAB = `tt_${"b".repeat(32)}`;
const INC = `ti_${"c".repeat(32)}`;
const terminal = { kind: "terminal", computerId: "local", workspaceId: WS, tabId: TAB, incarnation: INC } as const;
const chat = { kind: "chat", computerId: "computer:main", chatId: "chat_123" } as const;
const agent = { kind: "agent", computerId: "local", nodeId: "run:abc.1" } as const;
const T0 = "2026-12-10T10:00:00.000Z";
const at = (minutes: number) => new Date(Date.parse(T0) + minutes * 60_000).toISOString();
const DAY = 86_400_000;

function apply(state: AttentionState | null, action: Parameters<typeof applyAttentionAction>[1], now = T0) {
  const result = applyAttentionAction(state, action, { item: terminal, now });
  if (!result.ok) throw new Error(result.reason);
  return result.state;
}

describe("attention item refs", () => {
  // fid-shell: This Computer and SSH terminals (Electron's local engine) have no tws_/tt_ ids, only a native address.
  it("keys This Computer and SSH terminals by native address, and refuses gateway computers or bad addresses", () => {
    const local = { kind: "native-terminal", computerId: "local", address: "t14m" } as const;
    const remote = { kind: "native-terminal", computerId: "ssh:build-box", address: "vps/t7" } as const;
    expect(AttentionItemRefSchema.safeParse(local).success).toBe(true);
    expect(AttentionItemRefSchema.safeParse(remote).success).toBe(true);
    expect(attentionItemKey(local)).toBe("native-terminal|local|t14m");
    expect(attentionItemKey(remote)).toBe("native-terminal|ssh:build-box|vps/t7");
    expect(attentionItemKey(local)).not.toBe(attentionItemKey({ ...local, computerId: "ssh:build-box" }));
    expect(AttentionItemRefSchema.safeParse({ ...local, computerId: "computer:main" }).success).toBe(false);
    for (const address of ["", "t", "x14", "../t1", "a/b/t1", "T1", `${"a".repeat(33)}/t1`]) {
      expect(AttentionItemRefSchema.safeParse({ ...local, address }).success).toBe(false);
    }
    expect(AttentionItemRefSchema.safeParse({ ...local, extra: 1 }).success).toBe(false);
  });

  it("keys chats, terminals (with incarnation) and agents per computer, one key per item", () => {
    expect(attentionItemKey(terminal)).toBe(`terminal|local|${WS}|${TAB}|${INC}`);
    expect(attentionItemKey({ ...terminal, incarnation: undefined })).toBe(`terminal|local|${WS}|${TAB}|`);
    expect(attentionItemKey(chat)).toBe("chat|computer:main|chat_123");
    expect(attentionItemKey(agent)).toBe("agent|local|run:abc.1");
    expect(attentionItemKey({ ...terminal, incarnation: `ti_${"d".repeat(32)}` })).not.toBe(attentionItemKey(terminal));
  });

  it("refuses unknown kinds, extra fields, bad ids and oversized agent ids", () => {
    for (const ref of [terminal, chat, agent]) expect(AttentionItemRefSchema.safeParse(ref).success).toBe(true);
    expect(AttentionItemRefSchema.safeParse({ ...chat, extra: 1 }).success).toBe(false);
    expect(AttentionItemRefSchema.safeParse({ ...terminal, tabId: "tt_x" }).success).toBe(false);
    expect(AttentionItemRefSchema.safeParse({ ...chat, computerId: "../etc" }).success).toBe(false);
    expect(AttentionItemRefSchema.safeParse({ ...agent, nodeId: "x".repeat(401) }).success).toBe(false);
    expect(AttentionItemRefSchema.safeParse({ ...agent, nodeId: "a b" }).success).toBe(false);
    expect(AttentionItemRefSchema.safeParse({ kind: "app", computerId: "local", path: "x" }).success).toBe(false);
  });
});

describe("attention set input", () => {
  it("accepts each action and bounded scope tags; refuses a past snooze, unknown actions and too many tags", () => {
    const ok = (action: unknown, scopes?: unknown) => AttentionSetInputSchema.safeParse({ item: chat, action, ...(scopes ? { scopes } : {}) }).success;
    expect(ok({ type: "snooze", until: at(60) })).toBe(true);
    expect(ok({ type: "snooze", until: "until-reply" })).toBe(true);
    expect(ok({ type: "snooze", until: "tomorrow" })).toBe(false);
    for (const type of ["wake", "unsettle", "archive", "unarchive"]) expect(ok({ type })).toBe(true);
    expect(ok({ type: "settle", reason: "visit", activityAt: T0 })).toBe(true);
    expect(ok({ type: "settle", reason: "because" })).toBe(false);
    expect(ok({ type: "delete" })).toBe(false);
    expect(ok({ type: "archive" }, ["project:p1", "computer:local"])).toBe(true);
    expect(ok({ type: "archive" }, ["a", "b", "c", "d", "e"])).toBe(false);
    expect(ok({ type: "archive" }, ["<script>"])).toBe(false);
  });
});

describe("applyAttentionAction", () => {
  it("snoozes until a time or until the agent replies, and wake clears it", () => {
    const timed = apply(null, { type: "snooze", until: at(60) });
    expect(timed).toMatchObject({ snoozedAt: T0, snoozedUntil: at(60), snooze: null, revision: 1 });
    const reply = apply(timed, { type: "snooze", until: "until-reply" }, at(5));
    expect(reply).toMatchObject({ snoozedAt: at(5), snoozedUntil: null, snooze: "until-reply", revision: 2 });
    expect(apply(reply, { type: "wake" }, at(6))).toMatchObject({ snoozedAt: null, snoozedUntil: null, snooze: null, revision: 3 });
  });

  it("refuses a snooze that has already passed or is more than a year away", () => {
    expect(applyAttentionAction(null, { type: "snooze", until: at(-1) }, { item: terminal, now: T0 })).toEqual({ ok: false, reason: "invalid" });
    expect(applyAttentionAction(null, { type: "snooze", until: at(60 * 24 * 367) }, { item: terminal, now: T0 })).toEqual({ ok: false, reason: "invalid" });
  });

  it("settles once per activity: a repeat visit with no new activity is a no-op, new activity settles again", () => {
    const settled = apply(null, { type: "settle", reason: "visit", activityAt: at(-10) });
    expect(settled).toMatchObject({ settledAt: T0, settleReason: "visit", revision: 1 });
    expect(applyAttentionAction(settled, { type: "settle", reason: "visit", activityAt: at(-10) }, { item: terminal, now: at(1) })).toEqual({ ok: true, state: settled, changed: false });
    expect(apply(settled, { type: "settle", reason: "pr-merged", activityAt: at(2) }, at(3))).toMatchObject({ settledAt: at(3), settleReason: "pr-merged", revision: 2 });
    expect(apply(settled, { type: "unsettle" }, at(1))).toMatchObject({ settledAt: null, settleReason: null, revision: 2 });
  });

  it("archives separately and keeps archive through snooze, wake and settle; only unarchive clears it", () => {
    const archived = apply(apply(null, { type: "snooze", until: at(60) }), { type: "archive" }, at(1));
    expect(archived).toMatchObject({ archivedAt: at(1), snoozedUntil: null, snoozedAt: null });
    expect(apply(archived, { type: "settle", reason: "visit" }, at(2)).archivedAt).toBe(at(1));
    expect(apply(archived, { type: "wake" }, at(2)).archivedAt).toBe(at(1));
    expect(applyAttentionAction(archived, { type: "archive" }, { item: terminal, now: at(3) })).toMatchObject({ ok: true, changed: false });
    expect(apply(archived, { type: "unarchive" }, at(4))).toMatchObject({ archivedAt: null });
  });

  it("stores a repeated scope tag once, so one item counts once per scope (WS-15 P2)", () => {
    const tagged = applyAttentionAction(null, { type: "archive" }, { item: terminal, now: T0, scopes: ["project:p1", "project:p1", "computer:local"] });
    expect(tagged).toMatchObject({ ok: true, state: { scopes: ["project:p1", "computer:local"] } });
  });

  it("replaces scope tags only when the input names them", () => {
    const tagged = applyAttentionAction(null, { type: "archive" }, { item: terminal, now: T0, scopes: ["project:p1"] });
    expect(tagged).toMatchObject({ ok: true, state: { scopes: ["project:p1"] } });
    if (!tagged.ok) return;
    expect(apply(tagged.state, { type: "unarchive" }, at(1)).scopes).toEqual(["project:p1"]);
  });
});

describe("effectiveAttention", () => {
  const base = (patch: Partial<AttentionState> = {}): AttentionState => ({
    item: terminal, snoozedAt: null, snoozedUntil: null, snooze: null, settledAt: null, settleReason: null,
    archivedAt: null, scopes: [], revision: 1, updatedAt: T0, ...patch,
  });
  const opts = { nowMs: Date.parse(at(30)), idleSettleDays: ATTENTION_IDLE_SETTLE_DEFAULT_DAYS };

  it("defaults idle auto-settle to 7 days, the same setting as the sidebar's idleShelfDays (Hamed 14:3x, t14m)", () => {
    expect(ATTENTION_IDLE_SETTLE_DEFAULT_DAYS).toBe(7);
    expect(defaultUiConfig("sidebar").idleShelfDays).toBe(ATTENTION_IDLE_SETTLE_DEFAULT_DAYS);
  });

  it("wakes a timed snooze at its time and an until-reply snooze on the first reply after it", () => {
    expect(effectiveAttention(base({ snoozedAt: T0, snoozedUntil: at(60) }), { status: "done" }, opts).snoozed).toBe(true);
    expect(effectiveAttention(base({ snoozedAt: T0, snoozedUntil: at(20) }), { status: "done" }, opts).snoozed).toBe(false);
    const reply = base({ snoozedAt: T0, snooze: "until-reply" });
    expect(effectiveAttention(reply, { status: "working", lastReplyAt: at(-5) }, opts).snoozed).toBe(true);
    expect(effectiveAttention(reply, { status: "needs-you", lastReplyAt: at(10) }, opts).snoozed).toBe(false);
  });

  it("shows a stored settle only until new activity, never on needs-you or working", () => {
    const settled = base({ settledAt: T0, settleReason: "visit" });
    expect(effectiveAttention(settled, { status: "done", lastActivityAt: at(-1) }, opts)).toMatchObject({ settled: true, settledBy: "visit" });
    expect(effectiveAttention(settled, { status: "done", lastActivityAt: at(5) }, opts)).toMatchObject({ settled: false, settledBy: null });
    expect(effectiveAttention(settled, { status: "needs-you", lastActivityAt: at(-1) }, opts).settled).toBe(false);
  });

  it("auto-settles a done item on PR merge or after the idle days, and says which so the client can persist it", () => {
    expect(effectiveAttention(null, { status: "done", pr: { state: "merged" } }, opts)).toMatchObject({ settled: true, settledBy: "pr-merged" });
    const old = new Date(opts.nowMs - 7 * DAY).toISOString();
    expect(effectiveAttention(null, { status: "done", lastActivityAt: old }, opts)).toMatchObject({ settled: true, settledBy: "idle" });
    const recent = new Date(opts.nowMs - 6 * DAY).toISOString();
    expect(effectiveAttention(null, { status: "done", lastActivityAt: recent }, opts).settled).toBe(false);
    expect(effectiveAttention(null, { status: "working", lastActivityAt: old }, opts).settled).toBe(false);
  });

  it("keeps an archived item archived whatever the agent does next (a send never unarchives)", () => {
    const archived = base({ archivedAt: T0 });
    expect(effectiveAttention(archived, { status: "needs-you", lastActivityAt: at(20), lastReplyAt: at(20) }, opts).archived).toBe(true);
  });
});
