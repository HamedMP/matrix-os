// Spec 2797 → WebSocket; AGENTS.md realtime rules. Faults caught: a subscriber
// map that grows without bound, a silent client held forever, one dead socket
// stopping delivery to others, an unvalidated frame, and shutdown leaving
// subscribers attached.
import { describe, expect, it, vi } from "vitest";
import { BlackboardSubscriptionHub } from "../../../packages/gateway/src/blackboard/subscriptions.js";

const VIEW = "view_01JF9M4TAAAAAAAAAAAAAAAAAA";

/** Messages other than subscription acknowledgements. */
function updates(send: ReturnType<typeof vi.fn>): unknown[] {
  return send.mock.calls.map(([message]) => JSON.parse(String(message))).filter((frame) => frame.type !== "view.subscribed");
}
const OTHER_VIEW = "view_01JF9M4TBBBBBBBBBBBBBBBBBB";

function hub(now = { value: 0 }, maxSubscribers = 3) {
  return { now, hub: new BlackboardSubscriptionHub({ maxSubscribers, idleMs: 300_000, now: () => now.value }) };
}

describe("blackboard subscription hub", () => {
  it("delivers a view's updates only to that owner's subscribers of that view", () => {
    const { hub: subscriptions } = hub();
    const a = vi.fn();
    const b = vi.fn();
    const other = vi.fn();
    subscriptions.connect({ connectionId: "c1", ownerId: "user_a", send: a });
    subscriptions.connect({ connectionId: "c2", ownerId: "user_a", send: b });
    subscriptions.connect({ connectionId: "c3", ownerId: "user_b", send: other });
    subscriptions.receive("c1", JSON.stringify({ type: "view.subscribe", viewId: VIEW }));
    subscriptions.receive("c2", JSON.stringify({ type: "view.subscribe", viewId: OTHER_VIEW }));
    subscriptions.receive("c3", JSON.stringify({ type: "view.subscribe", viewId: VIEW }));
    subscriptions.broadcastView("user_a", VIEW, { type: "view.patched", viewId: VIEW, revision: 2 });
    expect(updates(a)).toEqual([{ type: "view.patched", viewId: VIEW, revision: 2 }]);
    expect(updates(b)).toEqual([]);
    expect(updates(other)).toEqual([]);
  });

  it("refuses connections past the cap after sweeping idle ones", () => {
    const { hub: subscriptions, now } = hub();
    for (const id of ["c1", "c2", "c3"]) subscriptions.connect({ connectionId: id, ownerId: "user_a", send: vi.fn() });
    expect(() => subscriptions.connect({ connectionId: "c4", ownerId: "user_a", send: vi.fn() })).toThrow(/too many/i);
    now.value = 300_001;
    expect(() => subscriptions.connect({ connectionId: "c4", ownerId: "user_a", send: vi.fn() })).not.toThrow();
    expect(subscriptions.size).toBe(1);
  });

  it("keeps delivering when one subscriber's send fails, and drops the dead one", () => {
    const { hub: subscriptions } = hub();
    const good = vi.fn();
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    subscriptions.connect({ connectionId: "dead", ownerId: "user_a", send: () => { throw new Error("socket closed"); } });
    subscriptions.connect({ connectionId: "good", ownerId: "user_a", send: good });
    for (const id of ["dead", "good"]) subscriptions.receive(id, JSON.stringify({ type: "view.subscribe", viewId: VIEW }));
    subscriptions.broadcastView("user_a", VIEW, { type: "view.patched" });
    expect(updates(good)).toEqual([{ type: "view.patched" }]);
    expect(subscriptions.size).toBe(1);
    errors.mockRestore();
  });

  it("validates every frame after parsing and answers bad ones generically", () => {
    const { hub: subscriptions } = hub();
    const send = vi.fn();
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    subscriptions.connect({ connectionId: "c1", ownerId: "user_a", send });
    for (const frame of ["not json", JSON.stringify({ type: "view.subscribe", viewId: "../etc" }), JSON.stringify({ type: "eval", code: "x" }), "x".repeat(33 * 1024)]) {
      subscriptions.receive("c1", frame);
    }
    expect(send.mock.calls.every(([message]) => message === JSON.stringify({ type: "error", error: "Realtime request failed" }))).toBe(true);
    expect(send).toHaveBeenCalledTimes(4);
    errors.mockRestore();
  });

  it("caps how many views one connection follows", () => {
    const { hub: subscriptions } = hub();
    const send = vi.fn();
    subscriptions.connect({ connectionId: "c1", ownerId: "user_a", send });
    for (let index = 0; index < 25; index += 1) {
      subscriptions.receive("c1", JSON.stringify({ type: "view.subscribe", viewId: `view_01JF9M4T${String(index).padStart(18, "0")}` }));
    }
    expect(subscriptions.viewsFor("c1")).toBe(20);
  });

  it("notifies and clears every subscriber on shutdown", () => {
    const { hub: subscriptions } = hub();
    const send = vi.fn();
    subscriptions.connect({ connectionId: "c1", ownerId: "user_a", send });
    subscriptions.close();
    expect(send).toHaveBeenCalledWith(JSON.stringify({ type: "server.closing" }));
    expect(subscriptions.size).toBe(0);
    expect(() => subscriptions.connect({ connectionId: "c2", ownerId: "user_a", send })).toThrow(/closed/i);
  });

  it("tells its listener when a view gains or loses followers, including on disconnect and idle sweep", () => {
    const now = { value: 0 };
    const onView = vi.fn();
    const subscriptions = new BlackboardSubscriptionHub({ maxSubscribers: 3, idleMs: 1_000, now: () => now.value, onView });
    const principal = { userId: "user_a", source: "jwt" as const };
    subscriptions.connect({ connectionId: "c1", ownerId: "user_a", principal, send: vi.fn() });
    subscriptions.receive("c1", JSON.stringify({ type: "view.subscribe", viewId: VIEW }));
    subscriptions.receive("c1", JSON.stringify({ type: "view.subscribe", viewId: VIEW }));
    subscriptions.receive("c1", JSON.stringify({ type: "view.subscribe", viewId: OTHER_VIEW }));
    subscriptions.receive("c1", JSON.stringify({ type: "view.unsubscribe", viewId: OTHER_VIEW }));
    subscriptions.disconnect("c1");
    subscriptions.connect({ connectionId: "c2", ownerId: "user_a", send: vi.fn() });
    subscriptions.receive("c2", JSON.stringify({ type: "view.subscribe", viewId: VIEW }));
    now.value = 5_000;
    subscriptions.connect({ connectionId: "c3", ownerId: "user_a", send: vi.fn() });
    expect(onView.mock.calls.map(([event]) => [event.type, event.viewId, event.principal?.userId])).toEqual([
      ["followed", VIEW, "user_a"], ["followed", OTHER_VIEW, "user_a"], ["released", OTHER_VIEW, undefined],
      ["released", VIEW, undefined], ["followed", VIEW, undefined], ["released", VIEW, undefined],
    ]);
  });
});

