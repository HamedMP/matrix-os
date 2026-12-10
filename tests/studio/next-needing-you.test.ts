// Hamed 14:3x (UX research): "Next item that needs you" (Figma 3b.12 Attention, ⌘⇧A, registered by WS-3) walks the
// sidebar's needs-you items in sidebar order, wrapping, so one key reaches every item waiting on the owner.
// Fault it catches: the command skipping a failed item (failed folds into Needs you), stopping at the end instead of
// wrapping, landing on an inert row it cannot open, or returning the current item again.
import { describe, expect, it } from "vitest";
import { nextNeedingYou, type NeedingYouRow } from "../../packages/ui/src/studio/model/next-needing-you";

const session = (key: string, status: string, extra: Partial<NeedingYouRow> = {}): NeedingYouRow => ({ type: "session", key, session: { status }, ...extra });
const chat = (key: string, status: string): NeedingYouRow => ({ type: "chat", key, chat: { status } });

const ROWS: NeedingYouRow[] = [
  { type: "group", key: "g:a" },
  session("t:a", "working"),
  session("t:b", "needs-you"),
  chat("chat:c", "needs-you"),
  session("t:d", "failed"),
  session("t:e", "needs-you", { inert: true }),
  session("a:f", "needs-you", { terminalKey: "t:f" }),
  session("t:g", "idle"),
];

describe("nextNeedingYou", () => {
  it("from nothing selected, returns the first needs-you item", () => {
    expect(nextNeedingYou(ROWS, null)?.key).toBe("t:b");
  });

  it("walks needs-you terminals, chats, failed items and agents in order, skipping inert rows, then wraps", () => {
    const order: string[] = [];
    let current: string | null = null;
    for (let i = 0; i < 5; i += 1) {
      current = nextNeedingYou(ROWS, current)?.key ?? null;
      order.push(String(current));
    }
    expect(order).toEqual(["t:b", "chat:c", "t:d", "a:f", "t:b"]);
  });

  it("starts after the current row even when it is not waiting, and matches an agent by its terminal key", () => {
    expect(nextNeedingYou(ROWS, "t:a")?.key).toBe("t:b");
    expect(nextNeedingYou(ROWS, "t:f")?.key).toBe("t:b");
    expect(nextNeedingYou(ROWS, "t:g")?.key).toBe("t:b");
  });

  it("returns the only waiting item even when it is current, and null when nothing waits", () => {
    const one = [session("t:x", "needs-you"), session("t:y", "idle")];
    expect(nextNeedingYou(one, "t:x")?.key).toBe("t:x");
    expect(nextNeedingYou([session("t:y", "idle")], null)).toBeNull();
  });

  it("honours a row's failed mark even when its status word is not failed", () => {
    expect(nextNeedingYou([session("t:z", "done", { failed: true })], null)?.key).toBe("t:z");
  });
});
