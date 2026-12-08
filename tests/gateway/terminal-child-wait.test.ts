import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  advanceChildBaseline,
  ChildWaitCursors,
  MAX_CHILD_WAIT_CURSORS,
  observeChildStatus,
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

  // Fault detected (Greptile review of #4093): a child blocked, went back to work and
  // blocked again between two reads of the facts. Only the agent service saw it work, so
  // the facts matched the baseline and an until:["blocked"] wait never returned the new block.
  it("a stop the agent service saw arrive is news though the facts match the baseline", () => {
    const until = new Set<WaitUntil>(["blocked"]);
    const blocked = new Map([fact(2, true, "blocked"), fact(3, true, "working")]);
    expect(advanceChildBaseline(blocked, blocked, until).match).toBeUndefined();
    const seen = observeChildStatus(blocked, ref(2), "blocked", until);
    expect(seen.match).toEqual({ child: ref(2), events: ["blocked", "needs-you"], exited: false, status: "blocked" });
    // Returned once: the same facts are not news again, and the other child is untouched.
    expect(advanceChildBaseline(seen.next, blocked, until).match).toBeUndefined();
    expect(seen.next.get(key(3))).toEqual(blocked.get(key(3)));
    // A stop nobody asked for is consumed; a child the wait does not watch, or one that exited, is left to the facts.
    expect(observeChildStatus(blocked, ref(3), "done", until)).toEqual({ next: new Map([fact(2, true, "blocked"), fact(3, true, "done")]) });
    expect(observeChildStatus(blocked, ref(9), "blocked", until)).toEqual({ next: blocked });
    const exited = new Map([fact(2, false, "blocked")]);
    expect(observeChildStatus(exited, ref(2), "blocked", until)).toEqual({ next: exited });
    // Done then idle with no work seen in between stays one event.
    expect(observeChildStatus(new Map([fact(2, true, "done")]), ref(2), "idle", new Set<WaitUntil>(["done"])).match).toBeUndefined();
  });

  // Property: a child stops, works and stops again any number of times. Whoever sees it
  // work in between (this wait's own read of the facts, or only the agent service), every
  // requested stop is returned exactly once and no unrequested stop is ever returned.
  it("returns every repeated stop of one child once, whoever saw it work in between", () => {
    const stop = fc.record({
      status: fc.constantFrom<NonNullable<ChildFact["status"]>>("blocked", "done"),
      workSeenBy: fc.constantFrom("facts", "service"),
      // How many times the facts are read again while the child stays stopped.
      rereads: fc.integer({ min: 0, max: 2 }),
    });
    fc.assert(fc.property(
      fc.array(stop, { minLength: 1, maxLength: 12 }),
      fc.uniqueArray(fc.constantFrom<WaitUntil>("done", "blocked", "needs-you"), { minLength: 1, maxLength: 3 }),
      fc.constantFrom<ChildFact["status"]>("working", "blocked", "done"),
      (stops, untilList, start) => {
        const until = new Set(untilList);
        const requested = (status: ChildFact["status"]) => (
          status === "blocked" ? until.has("blocked") || until.has("needs-you") : until.has("done")
        );
        let baseline: ReadonlyMap<string, ChildFact> = new Map([fact(2, true, start)]);
        for (const { status, workSeenBy, rereads } of stops) {
          const returned: Array<ChildFact["status"]> = [];
          const take = (step: ReturnType<typeof advanceChildBaseline>) => {
            baseline = step.next;
            if (step.match) returned.push(step.match.status);
          };
          if (workSeenBy === "facts") {
            take(advanceChildBaseline(baseline, new Map([fact(2, true, "working")]), until));
            take(advanceChildBaseline(baseline, new Map([fact(2, true, status)]), until));
          } else {
            take(observeChildStatus(baseline, ref(2), status, until));
          }
          for (let read = 0; read < rereads; read += 1) take(advanceChildBaseline(baseline, new Map([fact(2, true, status)]), until));
          expect(returned).toEqual(requested(status) ? [status] : []);
        }
      },
    ));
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
