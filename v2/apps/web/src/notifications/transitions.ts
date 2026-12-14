import type { AgentEvent, Session, SessionId, SessionStatus } from "@mos/contracts";

type Observed = Pick<Session, "id" | "kind" | "status">;

export const statusFor: Readonly<Record<AgentEvent, SessionStatus>> = {
  "needs-you": "needs-you",
  finished: "done",
  failed: "failed",
};

export const eventFor = (previous: SessionStatus | undefined, session: Observed): AgentEvent | null => {
  if (previous === undefined || previous === session.status || session.kind === "terminal") return null;
  if (session.status === "needs-you") return "needs-you";
  if (session.status === "failed") return "failed";
  if (session.status === "done" && previous === "working") return "finished";
  return null;
};

export type Due = { readonly sessionId: SessionId; readonly event: AgentEvent };

type Timers = {
  readonly set: (run: () => void, ms: number) => number;
  readonly clear: (handle: number) => void;
};

type WatcherOptions = {
  readonly includeLive?: boolean;
  readonly delayMs: number;
  readonly timers: Timers;
  readonly statusOf: (sessionId: SessionId) => SessionStatus | undefined;
  readonly flush: (due: readonly Due[]) => void;
};

export type Watcher = {
  readonly observe: (sessions: readonly Observed[]) => void;
  readonly dispose: () => void;
};

export const createWatcher = ({ includeLive = false, delayMs, timers, statusOf, flush }: WatcherOptions): Watcher => {
  let seen: ReadonlyMap<SessionId, SessionStatus> | null = null;
  const pending = new Map<SessionId, AgentEvent>();
  let timer: number | null = null;

  const fire = () => {
    timer = null;
    const due = [...pending]
      .filter(([sessionId, event]) => statusOf(sessionId) === statusFor[event])
      .map(([sessionId, event]) => ({ sessionId, event }));
    pending.clear();
    if (due.length > 0) flush(due);
  };

  return {
    observe: (sessions) => {
      const previous = seen;
      seen = new Map(sessions.map((session) => [session.id, session.status]));
      if (previous === null) return;
      for (const sessionId of pending.keys()) if (!seen.has(sessionId)) pending.delete(sessionId);
      const immediate: Due[] = [];
      for (const session of sessions) {
        const live = session.id.startsWith("ses_live-");
        if (live && !includeLive) continue;
        const event = eventFor(previous.get(session.id), session);
        if (event === null) continue;
        pending.delete(session.id);
        if (live && event === "needs-you") immediate.push({ sessionId: session.id, event });
        else pending.set(session.id, event);
      }
      if (immediate.length) flush(immediate);
      if (pending.size > 0 && timer === null) timer = timers.set(fire, delayMs);
    },
    dispose: () => {
      if (timer !== null) timers.clear(timer);
      timer = null;
      pending.clear();
    },
  };
};
