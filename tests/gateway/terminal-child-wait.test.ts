import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  advanceChildBaseline,
  ChildWaitCursors,
  MAX_CHILD_WAIT_CURSORS,
  type ChildFact,
  type WaitUntil,
} from "../../packages/gateway/src/terminal/child-wait.js";

const WORKSPACE = `tws_${"0".repeat(32)}`;
const ref = (n: number) => ({ workspaceId: WORKSPACE, tabId: `tt_${String(n).padStart(32, "0")}` });
const key = (n: number) => `${WORKSPACE}:${ref(n).tabId}`;
const fact = (n: number, live: boolean, status?: ChildFact["status"]): [string, ChildFact] => (
  [key(n), { ref: ref(n), live, ...(status ? { status } : {}) }]
);
const UNTIL: WaitUntil[] = ["done", "blocked", "exit", "needs-you"];

describe("children wait event filter", () => {
  // Fault detected (Codex review of #4094, P1-6): one child's unrequested exit was
  // consumed together with another child's block, so an until:["blocked"] wait missed it.
  it("an unrequested exit for one child never hides a requested block for another", () => {
    const before = new Map([fact(2, true, "working"), fact(3, true, "working")]);
    const after = new Map([fact(2, false, "working"), fact(3, true, "blocked")]);
    const step = advanceChildBaseline(before, after, new Set<WaitUntil>(["blocked"]));
    expect(step.match).toEqual({ child: ref(3), events: ["blocked", "needs-you"], exited: false, status: "blocked" });
    // The exit nobody asked for is consumed; it is not news for a later check-in.
    expect(advanceChildBaseline(step.next, after, new Set<WaitUntil>(["blocked"])).match).toBeUndefined();
  });

  it("two requested events in one poll are returned one per check-in, neither lost", () => {
    const before = new Map([fact(2, true, "working"), fact(3, true, "working")]);
    const after = new Map([fact(2, true, "blocked"), fact(3, true, "error")]);
    const until = new Set<WaitUntil>(["needs-you"]);
    const first = advanceChildBaseline(before, after, until);
    const second = advanceChildBaseline(first.next, after, until);
    expect([first.match?.child, second.match?.child]).toEqual([ref(2), ref(3)]);
    expect(advanceChildBaseline(second.next, after, until).match).toBeUndefined();
  });

  it("a removed child is its exit; a child added during the wait is watched from its start", () => {
    const before = new Map([fact(2, true, "working")]);
    const removed = advanceChildBaseline(before, new Map(), new Set<WaitUntil>(["exit"]));
    expect(removed.match).toEqual({ child: ref(2), events: ["exit"], exited: true });
    expect(removed.next.size).toBe(0);
    const added = advanceChildBaseline(before, new Map([fact(2, true, "working"), fact(4, true, "done")]), new Set<WaitUntil>(["done"]));
    expect(added.match).toMatchObject({ child: ref(4), status: "done" });
  });

  it("the same kind of stop is one event: done then idle, or blocked then error, is not news twice", () => {
    const until = new Set<WaitUntil>(UNTIL);
    expect(advanceChildBaseline(new Map([fact(2, true, "done")]), new Map([fact(2, true, "idle")]), until).match).toBeUndefined();
    expect(advanceChildBaseline(new Map([fact(2, true, "blocked")]), new Map([fact(2, true, "error")]), until).match).toBeUndefined();
    // Back to work and blocked again is news.
    const working = advanceChildBaseline(new Map([fact(2, true, "blocked")]), new Map([fact(2, true, "working")]), until);
    expect(working.match).toBeUndefined();
    expect(advanceChildBaseline(working.next, new Map([fact(2, true, "blocked")]), until).match).toMatchObject({ status: "blocked" });
  });

  // Property: over repeated check-ins against the same poll, every requested event is
  // returned exactly once, nothing unrequested is ever returned, and then it is quiet.
  it("returns each requested event exactly once and never an unrequested one", () => {
    const status = fc.constantFrom<ChildFact["status"] | undefined>(undefined, "working", "idle", "done", "blocked", "error");
    const child = fc.record({ before: fc.record({ live: fc.boolean(), status }), after: fc.option(fc.record({ live: fc.boolean(), status }), { nil: undefined }) });
    fc.assert(fc.property(
      fc.array(child, { minLength: 1, maxLength: 8 }),
      fc.uniqueArray(fc.constantFrom<WaitUntil>(...UNTIL), { minLength: 1, maxLength: 4 }),
      (children, untilList) => {
        const until = new Set(untilList);
        const before = new Map(children.map((entry, index) => fact(index, entry.before.live, entry.before.status)));
        const after = new Map(children.flatMap((entry, index) => (entry.after ? [fact(index, entry.after.live, entry.after.status)] : [])));
        // What a wait on each child alone would return.
        const expected = new Set<string>();
        children.forEach((entry, index) => {
          const alone = advanceChildBaseline(new Map([fact(index, entry.before.live, entry.before.status)]),
            new Map(entry.after ? [fact(index, entry.after.live, entry.after.status)] : []), until);
          if (alone.match) expected.add(key(index));
        });
        const returned: string[] = [];
        let baseline: ReadonlyMap<string, ChildFact> = before;
        for (let round = 0; round <= children.length; round += 1) {
          const step = advanceChildBaseline(baseline, after, until);
          baseline = step.next;
          if (!step.match) break;
          expect(step.match.events.some((event) => until.has(event))).toBe(true);
          returned.push(`${step.match.child.workspaceId}:${step.match.child.tabId}`);
        }
        expect(new Set(returned).size).toBe(returned.length);
        expect(new Set(returned)).toEqual(expected);
        expect(advanceChildBaseline(baseline, after, until).match).toBeUndefined();
      },
    ));
  });
});

describe("children wait cursors", () => {
  it("a cursor returns its waiter's baseline, to that waiter only, until it expires", () => {
    let clock = 0;
    const cursors = new ChildWaitCursors(() => clock);
    const baseline = new Map([fact(2, true, "working")]);
    const cursor = cursors.save(undefined, key(1), baseline);
    expect(cursor).toMatch(/^wc_[a-f0-9]{32}$/);
    expect(cursors.read(cursor, key(1))).toBe(baseline);
    expect(cursors.read(cursor, key(9))).toBeUndefined();
    expect(cursors.read("wc_" + "0".repeat(32), key(1))).toBeUndefined();
    // A check-in keeps its cursor.
    expect(cursors.save(cursor, key(1), new Map())).toBe(cursor);
    clock += 11 * 60_000;
    expect(cursors.read(cursor, key(1))).toBeUndefined();
  });

  it("is bounded: the oldest cursors drop out", () => {
    const cursors = new ChildWaitCursors(() => 0);
    const first = cursors.save(undefined, key(1), new Map());
    for (let index = 0; index < MAX_CHILD_WAIT_CURSORS; index += 1) cursors.save(undefined, key(1), new Map());
    expect(cursors.size).toBe(MAX_CHILD_WAIT_CURSORS);
    expect(cursors.read(first, key(1))).toBeUndefined();
  });
});
