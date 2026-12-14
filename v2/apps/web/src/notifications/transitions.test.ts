import { SessionId, type SessionStatus } from "@mos/contracts";
import { expect, it, vi } from "vite-plus/test";

import { createWatcher, eventFor, type Due } from "./transitions";

const a = SessionId.parse("ses_a");
const b = SessionId.parse("ses_b");

const agent = (id: SessionId, status: SessionStatus) => ({ id, kind: "agent" as const, status });

it("notifies only for transitions that need a person", () => {
  expect(eventFor("working", agent(a, "done"))).toBe("finished");
  expect(eventFor("working", agent(a, "needs-you"))).toBe("needs-you");
  expect(eventFor("idle", agent(a, "needs-you"))).toBe("needs-you");
  expect(eventFor("working", agent(a, "failed"))).toBe("failed");
  expect(eventFor("needs-you", agent(a, "failed"))).toBe("failed");
  expect(eventFor("idle", agent(a, "done"))).toBeNull();
  expect(eventFor("needs-you", agent(a, "working"))).toBeNull();
  expect(eventFor("done", agent(a, "done"))).toBeNull();
  expect(eventFor(undefined, agent(a, "needs-you"))).toBeNull();
  expect(eventFor("working", { id: a, kind: "terminal", status: "failed" })).toBeNull();
});

const setup = () => {
  vi.useFakeTimers();
  const statuses = new Map<SessionId, SessionStatus>();
  const flushed: (readonly Due[])[] = [];
  const watcher = createWatcher({
    delayMs: 1000,
    timers: { set: (run, ms) => Number(setTimeout(run, ms)), clear: (handle) => clearTimeout(handle) },
    statusOf: (id) => statuses.get(id),
    flush: (due) => flushed.push(due),
  });
  const observe = (...sessions: ReturnType<typeof agent>[]) => {
    for (const session of sessions) statuses.set(session.id, session.status);
    watcher.observe(sessions);
  };
  return { watcher, observe, flushed };
};

it("stays quiet about the state found on first load", () => {
  const { observe, flushed } = setup();
  observe(agent(a, "needs-you"), agent(b, "failed"));
  vi.advanceTimersByTime(5000);
  expect(flushed).toEqual([]);
});

it("batches a burst of transitions into one delivery after the delay", () => {
  const { observe, flushed } = setup();
  observe(agent(a, "working"), agent(b, "working"));
  observe(agent(a, "done"), agent(b, "working"));
  vi.advanceTimersByTime(600);
  observe(agent(a, "done"), agent(b, "needs-you"));
  expect(flushed).toEqual([]);
  vi.advanceTimersByTime(400);
  expect(flushed).toEqual([
    [
      { sessionId: a, event: "finished" },
      { sessionId: b, event: "needs-you" },
    ],
  ]);
});

it("drops an event when the session moved on before the delay ended", () => {
  const { observe, flushed } = setup();
  observe(agent(a, "working"));
  observe(agent(a, "needs-you"));
  observe(agent(a, "working"));
  vi.advanceTimersByTime(1000);
  expect(flushed).toEqual([]);
});

it("keeps only the latest event per session", () => {
  const { observe, flushed } = setup();
  observe(agent(a, "working"));
  observe(agent(a, "needs-you"));
  observe(agent(a, "failed"));
  vi.advanceTimersByTime(1000);
  expect(flushed).toEqual([[{ sessionId: a, event: "failed" }]]);
});

it("forgets sessions that disappear and stops after dispose", () => {
  const { watcher, observe, flushed } = setup();
  observe(agent(a, "working"), agent(b, "working"));
  observe(agent(a, "done"), agent(b, "failed"));
  watcher.observe([agent(b, "failed")]);
  vi.advanceTimersByTime(1000);
  expect(flushed).toEqual([[{ sessionId: b, event: "failed" }]]);
  observe(agent(b, "working"));
  observe(agent(b, "needs-you"));
  watcher.dispose();
  vi.advanceTimersByTime(1000);
  expect(flushed).toHaveLength(1);
});
