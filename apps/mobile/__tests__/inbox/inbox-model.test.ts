import fc from "fast-check";

import type { InboxItem } from "../../lib/inbox/contract";
import { INBOX_FRESH_MS, canDecide, inboxEmptyMessage, mergeInbox, primaryAction, type ComputerInboxState } from "../../lib/inbox/model";

const item = (id: string, over: Partial<InboxItem> = {}): InboxItem => ({
  id, source: "agents", kind: "approval", state: "needs_you", title: id, actor: { name: "ux-pass", harness: "codex" }, createdAt: 1_000, revision: 1, ...over,
});
const computers = [{ id: "a:primary", label: "Main computer" }, { id: "a:mac", label: "This computer" }];
const NOW = 100_000;

describe("merged inbox (MB-I1, MB-I2)", () => {
  it("lists needs-you items oldest first across computers, the rest under Earlier", () => {
    const states: Record<string, ComputerInboxState> = {
      "a:primary": { kind: "ok", asOf: NOW, items: [item("b", { createdAt: 30 }), item("done", { state: "done", createdAt: 50 })] },
      "a:mac": { kind: "ok", asOf: NOW, items: [item("a", { createdAt: 10 })] },
    };
    const merged = mergeInbox(computers, states, NOW);
    expect(merged.needsYou.map((i) => [i.id, i.computerLabel])).toEqual([["a", "This computer"], ["b", "Main computer"]]);
    expect(merged.earlier.map((i) => i.id)).toEqual(["done"]);
  });

  it("says All caught up only when every computer answered within 60 s", () => {
    const fresh = mergeInbox(computers, { "a:primary": { kind: "ok", asOf: NOW, items: [] }, "a:mac": { kind: "ok", asOf: NOW, items: [] } }, NOW);
    expect(inboxEmptyMessage(fresh)).toMatchObject({ title: "All caught up", caughtUp: true });
    const stale = mergeInbox(computers, { "a:primary": { kind: "ok", asOf: NOW, items: [] }, "a:mac": { kind: "ok", asOf: NOW - INBOX_FRESH_MS - 1, items: [] } }, NOW);
    expect(inboxEmptyMessage(stale)).toMatchObject({ title: "1 computer unreachable: can't confirm", caughtUp: false });
    const failing = mergeInbox(computers, { "a:primary": { kind: "error" }, "a:mac": { kind: "loading" } }, NOW);
    expect(inboxEmptyMessage(failing)?.title).toBe("2 computers unreachable: can't confirm");
  });

  it("never claims caught up over a computer that did not answer (property)", () => {
    const state = fc.oneof(
      fc.constant<ComputerInboxState>({ kind: "loading" }),
      fc.constant<ComputerInboxState>({ kind: "error" }),
      fc.constant<ComputerInboxState>({ kind: "unsupported" }),
      fc.integer({ min: 0, max: 2 * INBOX_FRESH_MS }).map<ComputerInboxState>((age) => ({ kind: "ok", asOf: NOW - age, items: [] })),
    );
    fc.assert(fc.property(fc.array(state, { minLength: 1, maxLength: 6 }), (states) => {
      const list = states.map((_, i) => ({ id: `c${i}`, label: `C${i}` }));
      const merged = mergeInbox(list, Object.fromEntries(states.map((s, i) => [`c${i}`, s])), NOW);
      const message = inboxEmptyMessage(merged);
      const allFresh = states.every((s) => s.kind === "ok" && NOW - s.asOf <= INBOX_FRESH_MS);
      return (message?.caughtUp ?? false) === allFresh;
    }));
  });

  it("maps kinds to the row's action", () => {
    expect(primaryAction(item("x", { kind: "approval" }))).toBe("Review");
    expect(primaryAction(item("x", { kind: "permission" }))).toBe("Allow");
    expect(primaryAction(item("x", { kind: "question" }))).toBe("Answer");
    expect(primaryAction(item("x", { kind: "race" }))).toBe("Pick");
    expect(primaryAction(item("x", { kind: "terminal.exit", state: "failed" }))).toBe("Retry");
    expect(primaryAction(item("x", { kind: "agents.wait_cycle" }))).toBe("Stop");
  });

  it("offers a decision only before the hold expires", () => {
    const approval = { approvalId: "ap1", revision: 1, actionDigest: "a".repeat(64), sessionGeneration: "gen-1", actionSummary: "edit 3 files", options: ["allow_once" as const, "deny" as const], expiresAt: NOW + 1 };
    expect(canDecide(item("x", { approval }), NOW)).toBe(true);
    expect(canDecide(item("x", { approval: { ...approval, expiresAt: NOW } }), NOW)).toBe(false);
    expect(canDecide(item("x"), NOW)).toBe(false);
  });

  it("never says All caught up when a computer's list was cut at the memory cap (Greptile #4132)", () => {
    const partial = mergeInbox(computers, { "a:primary": { kind: "ok", asOf: NOW, items: [], complete: false }, "a:mac": { kind: "ok", asOf: NOW, items: [] } }, NOW);
    expect(inboxEmptyMessage(partial)).toMatchObject({ caughtUp: false, title: "Can't confirm everything on Main computer" });
  });
});
