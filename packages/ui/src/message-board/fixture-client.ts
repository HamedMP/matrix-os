import { MessageBoardError, type BoardEventListener, type LabelPatch, type MessageBoardClient, type MessageBoardErrorReason, type PostInput, type ReplyInput } from "./client.js";
import {
  emptyBoard, FIXTURE_ACTORS, FIXTURE_PROGRESS_LINES, FIXTURE_VIEWER, seedGeneralBoard, seedTeamBoard,
  type FixtureBoardState,
} from "./fixture-seed.js";
import { channelInScope, isReservedLabelKey, threadTitle, validateChannelPath } from "./model.js";
import type {
  BoardActor, BoardEvent, BoardEventType, BoardMessage, BoardTask, BoardTaskState, BoardThread, BoardThreadSummary,
} from "./types.js";

const LEASE_MS = 5 * 60_000;
const MAX_MESSAGES_PER_BOARD = 2_000;
const MAX_REPLIES_PER_THREAD = 200;
const MAX_TEXT_LENGTH = 10_000;
const MAX_SUBSCRIBERS = 32;
const FINISHED: readonly BoardTaskState[] = ["completed", "failed", "canceled"];

export interface FixtureMessageBoardOptions {
  /** Simulated round trip per call. Default 150ms. */
  latencyMs?: number;
  /** How often the fixture agent posts progress on the thread it holds; 0 disables. Default 15s. */
  liveAgentIntervalMs?: number;
  /** Start with an empty General board. */
  empty?: boolean;
  now?: () => number;
}

export interface FixtureMessageBoard {
  client: MessageBoardClient;
  /** Every call rejects with `unavailable` while set. */
  setFailing(failing: boolean): void;
  isFailing(): boolean;
  /** Reseed: `true` gives an empty General board. */
  reset(empty: boolean): void;
  /** Runs one lease sweep now (the fixture also sweeps every second). */
  sweepLeases(): void;
  /** Runs one live-agent step now. */
  tickLiveAgent(): void;
  /** Starts the lease sweeper and the live agent; returns the matching stop. */
  start(): () => void;
  dispose(): void;
}

interface Subscriber {
  board: string;
  listener: BoardEventListener;
}

/** In-memory stand-in for the `/api/board` routes, for prototypes and tests. */
export function createFixtureMessageBoardClient(options: FixtureMessageBoardOptions = {}): FixtureMessageBoard {
  const latencyMs = options.latencyMs ?? 150;
  const now = options.now ?? Date.now;
  const viewer = FIXTURE_VIEWER;
  let failing = false;
  let cursor = 0;
  let idCounter = 0;
  let progressIndex = 0;
  let boards: FixtureBoardState[] = [];
  const subscribers: Subscriber[] = [];

  const seed = (empty: boolean) => {
    const nowMs = now();
    const general = seedGeneralBoard(nowMs);
    boards = [empty ? emptyBoard(general.board) : general, seedTeamBoard(nowMs)];
  };
  seed(options.empty ?? false);

  const isoNow = () => new Date(now()).toISOString();
  const fail = (reason: MessageBoardErrorReason): never => { throw new MessageBoardError(reason); };

  async function call<T>(work: () => T): Promise<T> {
    if (latencyMs > 0) await new Promise((resolve) => setTimeout(resolve, latencyMs));
    if (failing) fail("unavailable");
    return work();
  }

  function boardState(name: string): FixtureBoardState {
    return boards.find((state) => state.board.name.toLowerCase() === name.toLowerCase()) ?? fail("not_found");
  }

  function message(state: FixtureBoardState, id: string): BoardMessage {
    return state.messages.find((candidate) => candidate.id === id) ?? fail("not_found");
  }

  function task(state: FixtureBoardState, id: string): BoardTask {
    return state.tasks[id] ?? fail("not_found");
  }

  function emit(state: FixtureBoardState, type: BoardEventType, actor: BoardActor, target?: BoardMessage, channel?: string) {
    cursor += 1;
    const event: BoardEvent = {
      cursor: String(cursor), type, board: state.board.name, createdAt: isoNow(), actor,
      ...(target ? { channel: target.channel, messageId: target.id, threadId: target.re ?? target.id } : channel ? { channel } : {}),
    };
    for (const subscriber of [...subscribers]) {
      if (subscriber.board.toLowerCase() !== state.board.name.toLowerCase()) continue;
      try {
        subscriber.listener(event);
      } catch (error) {
        console.warn("[message-board] fixture subscriber failed", error instanceof Error ? error.message : error);
      }
    }
  }

  function nextId(prefix: string): string {
    idCounter += 1;
    return `${prefix}_${now().toString(36)}${idCounter.toString(36)}`;
  }

  function summarize(state: FixtureBoardState, root: BoardMessage): BoardThreadSummary {
    const replies = state.messages.filter((candidate) => candidate.re === root.id);
    const latestReply = replies.at(-1) ?? null;
    const taskState = state.tasks[root.id] ?? null;
    const times = [root.createdAt, latestReply?.createdAt, taskState?.updatedAt].filter((value): value is string => Boolean(value));
    const lastActivityAt = times.reduce((latest, value) => (Date.parse(value) > Date.parse(latest) ? value : latest));
    const readAt = state.readAt[root.id];
    const latestAuthor = latestReply?.by.id ?? root.by.id;
    const unread = latestAuthor !== viewer.id && (!readAt || Date.parse(lastActivityAt) > Date.parse(readAt));
    return { root: structuredClone(root), replyCount: replies.length, latestReply: latestReply && structuredClone(latestReply), lastActivityAt, task: taskState && structuredClone(taskState), unread };
  }

  function readiness(state: FixtureBoardState, needs: readonly string[]): "ready" | "waiting" {
    return needs.every((id) => state.tasks[id]?.state === "completed") ? "ready" : "waiting";
  }

  function transition(state: FixtureBoardState, rootId: string, type: BoardEventType, patch: Partial<BoardTask>, actor: BoardActor = viewer) {
    const current = task(state, rootId);
    state.tasks[rootId] = { ...current, ...patch, updatedAt: isoNow() };
    emit(state, type, actor, message(state, rootId));
  }

  function readyDependents(state: FixtureBoardState, completedId: string) {
    for (const [id, candidate] of Object.entries(state.tasks)) {
      if (candidate.state === "waiting" && candidate.needs.includes(completedId) && readiness(state, candidate.needs) === "ready") {
        transition(state, id, "task.ready", { state: "ready" }, FIXTURE_ACTORS.scheduler);
      }
    }
  }

  function requireHeld(current: BoardTask) {
    if (current.state !== "claimed" || current.holder?.id !== viewer.id) fail("claim_not_held");
  }

  function addMessage(state: FixtureBoardState, input: { channel: string; text: string; re: string | null; replyTo?: string; by: BoardActor; labels?: Record<string, string> }): BoardMessage {
    if (input.text.trim().length === 0 || input.text.length > MAX_TEXT_LENGTH) fail("invalid_input");
    if (state.messages.length >= MAX_MESSAGES_PER_BOARD) fail("invalid_input");
    const created: BoardMessage = {
      id: nextId("msg"), channel: input.channel, text: input.text, re: input.re, replyTo: input.replyTo ?? null, by: input.by,
      labels: { ...input.labels }, reactions: [], revision: 1, createdAt: isoNow(), deletedAt: null,
    };
    state.messages.push(created);
    emit(state, "message.posted", input.by, created);
    return created;
  }

  function sweepLeases() {
    const nowMs = now();
    for (const state of boards) {
      for (const [id, candidate] of Object.entries(state.tasks)) {
        if (candidate.state === "claimed" && candidate.leaseUntil && Date.parse(candidate.leaseUntil) <= nowMs) {
          transition(state, id, "task.expired", { state: "ready", holder: null, leaseUntil: null }, FIXTURE_ACTORS.scheduler);
        }
      }
    }
  }

  function tickLiveAgent() {
    const state = boards[0]!;
    const held = Object.entries(state.tasks).find(([, candidate]) => candidate.state === "claimed" && candidate.holder?.id === FIXTURE_ACTORS.fixer.id);
    if (!held) return;
    const [rootId] = held;
    const root = message(state, rootId);
    if (state.messages.filter((candidate) => candidate.re === rootId).length >= MAX_REPLIES_PER_THREAD) return;
    addMessage(state, { channel: root.channel, text: FIXTURE_PROGRESS_LINES[progressIndex % FIXTURE_PROGRESS_LINES.length]!, re: rootId, by: FIXTURE_ACTORS.fixer });
    progressIndex += 1;
    transition(state, rootId, "task.claimed", { leaseUntil: new Date(now() + LEASE_MS).toISOString() }, FIXTURE_ACTORS.fixer);
  }

  const liveInterval = options.liveAgentIntervalMs ?? 15_000;
  let sweepTimer: ReturnType<typeof setInterval> | null = null;
  let liveTimer: ReturnType<typeof setInterval> | null = null;
  const stop = () => {
    if (sweepTimer) clearInterval(sweepTimer);
    if (liveTimer) clearInterval(liveTimer);
    sweepTimer = null;
    liveTimer = null;
  };

  const client: MessageBoardClient = {
    whoami: () => call(() => viewer),
    listBoards: () => call(() => boards.map((state) => ({ ...state.board }))),
    listActors: (board) => call(() => {
      const state = boardState(board);
      const actors = [viewer, ...Object.values(FIXTURE_ACTORS), ...state.messages.map((item) => item.by)];
      return actors.filter((candidate, index) => actors.findIndex((other) => other.id === candidate.id) === index);
    }),
    listChannels: (board) => call(() => {
      const state = boardState(board);
      return state.channels.map((path) => {
        const threads = state.messages.filter((item) => item.re === null && item.channel === path).map((root) => summarize(state, root));
        const lastActivityAt = threads.map((thread) => thread.lastActivityAt).sort().at(-1) ?? null;
        return { path, unread: threads.filter((thread) => thread.unread).length, threadCount: threads.length, lastActivityAt };
      });
    }),
    listThreads: (board, scope) => call(() => {
      const state = boardState(board);
      return state.messages.filter((item) => item.re === null && channelInScope(scope, item.channel)).map((root) => summarize(state, root));
    }),
    getThread: (board, rootId) => call((): BoardThread => {
      const state = boardState(board);
      const root = message(state, rootId);
      if (root.re !== null) fail("not_found");
      const current = state.tasks[rootId] ?? null;
      return {
        root: structuredClone(root),
        replies: structuredClone(state.messages.filter((item) => item.re === rootId)),
        task: current && structuredClone(current),
        needs: (current?.needs ?? []).map((id) => {
          const need = message(state, id);
          return { id, title: threadTitle(need.text, Boolean(need.deletedAt)), state: state.tasks[id]?.state ?? "ready" };
        }),
      };
    }),
    markRead: (board, rootId) => call(() => { boardState(board).readAt[rootId] = isoNow(); }),

    post: (board, input: PostInput) => call(() => {
      const state = boardState(board);
      if (!validateChannelPath(input.channel)) fail("invalid_input");
      if (Object.keys(input.labels ?? {}).some(isReservedLabelKey)) fail("reserved_label");
      if (!state.channels.includes(input.channel)) {
        state.channels.push(input.channel);
        emit(state, "channel.created", viewer, undefined, input.channel);
      }
      const root = addMessage(state, { channel: input.channel, text: input.text, re: null, by: viewer, labels: input.labels });
      if (input.task) {
        const needs = input.task.needs ?? [];
        state.tasks[root.id] = {
          state: readiness(state, needs), createdBy: viewer.id, assignedProfile: input.task.forProfile ?? null, holder: null,
          leaseUntil: null, epoch: 0, needs, updatedAt: isoNow(),
        };
        emit(state, "task.created", viewer, root);
      }
      return structuredClone(root);
    }),
    reply: (board, rootId, input: ReplyInput) => call(() => {
      const state = boardState(board);
      const root = message(state, rootId);
      if (state.messages.filter((item) => item.re === rootId).length >= MAX_REPLIES_PER_THREAD) fail("invalid_input");
      return structuredClone(addMessage(state, { channel: root.channel, text: input.text, re: rootId, replyTo: input.replyTo, by: viewer }));
    }),
    edit: (board, messageId, text, ifRevision) => call(() => {
      const state = boardState(board);
      const target = message(state, messageId);
      if (target.by.id !== viewer.id) fail("forbidden");
      if (target.deletedAt) fail("message_deleted");
      if (target.revision !== ifRevision) fail("revision_conflict");
      if (text.trim().length === 0 || text.length > MAX_TEXT_LENGTH) fail("invalid_input");
      Object.assign(target, { text, revision: target.revision + 1, editedAt: isoNow() });
      emit(state, "message.edited", viewer, target);
      return structuredClone(target);
    }),
    remove: (board, messageId) => call(() => {
      const state = boardState(board);
      const target = message(state, messageId);
      if (target.by.id !== viewer.id) fail("forbidden");
      if (target.deletedAt) fail("message_deleted");
      Object.assign(target, { text: "", deletedAt: isoNow(), revision: target.revision + 1, reactions: [] });
      emit(state, "message.deleted", viewer, target);
    }),
    react: (board, messageId, emoji, on) => call(() => {
      const state = boardState(board);
      const target = message(state, messageId);
      if (target.deletedAt) fail("message_deleted");
      const existing = target.reactions.find((reaction) => reaction.emoji === emoji);
      const has = existing?.actors.includes(viewer.id) ?? false;
      if (on === has) return;
      if (on) {
        if (existing) existing.actors.push(viewer.id);
        else target.reactions.push({ emoji, actors: [viewer.id] });
      } else if (existing) {
        existing.actors = existing.actors.filter((id) => id !== viewer.id);
        target.reactions = target.reactions.filter((reaction) => reaction.actors.length > 0);
      }
      emit(state, on ? "reaction.added" : "reaction.removed", viewer, target);
    }),
    label: (board, messageId, patch: LabelPatch) => call(() => {
      const state = boardState(board);
      const target = message(state, messageId);
      const keys = [...Object.keys(patch.set ?? {}), ...(patch.unset ?? [])];
      if (keys.some(isReservedLabelKey)) fail("reserved_label");
      const labels = { ...target.labels, ...patch.set };
      for (const key of patch.unset ?? []) delete labels[key];
      if (Object.keys(labels).length > 20) fail("invalid_input");
      target.labels = labels;
      emit(state, "labels.changed", viewer, target);
    }),

    createTask: (board, rootId, taskOptions = {}) => call(() => {
      const state = boardState(board);
      const root = message(state, rootId);
      if (state.tasks[rootId]) fail("duplicate_id");
      const needs = taskOptions.needs ?? [];
      state.tasks[rootId] = {
        state: readiness(state, needs), createdBy: viewer.id, assignedProfile: taskOptions.forProfile ?? null, holder: null,
        leaseUntil: null, epoch: 0, needs, updatedAt: isoNow(),
      };
      emit(state, "task.created", viewer, root);
    }),
    claimTask: (board, taskId) => call(() => {
      const state = boardState(board);
      const current = task(state, taskId);
      if (current.state === "claimed") fail("task_claimed");
      if (current.state === "waiting") fail("task_waiting");
      if (current.state === "blocked") fail("task_blocked");
      if (FINISHED.includes(current.state)) fail("task_finished");
      if (current.assignedProfile) fail("task_assigned");
      transition(state, taskId, "task.claimed", { state: "claimed", holder: viewer, epoch: current.epoch + 1, leaseUntil: new Date(now() + LEASE_MS).toISOString() });
    }),
    renewTask: (board, taskId) => call(() => {
      const state = boardState(board);
      requireHeld(task(state, taskId));
      transition(state, taskId, "task.claimed", { leaseUntil: new Date(now() + LEASE_MS).toISOString() });
    }),
    releaseTask: (board, taskId) => call(() => {
      const state = boardState(board);
      requireHeld(task(state, taskId));
      transition(state, taskId, "task.released", { state: "ready", holder: null, leaseUntil: null });
    }),
    completeTask: (board, taskId, result) => call(() => {
      const state = boardState(board);
      requireHeld(task(state, taskId));
      transition(state, taskId, "task.completed", { state: "completed", leaseUntil: null, result });
      readyDependents(state, taskId);
    }),
    failTask: (board, taskId, reason) => call(() => {
      const state = boardState(board);
      requireHeld(task(state, taskId));
      transition(state, taskId, "task.failed", { state: "failed", leaseUntil: null, failureReason: reason });
    }),
    blockTask: (board, taskId, reason, kind) => call(() => {
      const state = boardState(board);
      const current = task(state, taskId);
      if (current.state === "claimed") requireHeld(current);
      else if (current.state !== "ready") fail(FINISHED.includes(current.state) ? "task_finished" : "task_blocked");
      transition(state, taskId, "task.blocked", { state: "blocked", holder: null, leaseUntil: null, blockedReason: reason, blockedKind: kind });
    }),
    unblockTask: (board, taskId) => call(() => {
      const state = boardState(board);
      const current = task(state, taskId);
      if (current.state !== "blocked") fail("invalid_input");
      transition(state, taskId, "task.unblocked", { state: readiness(state, current.needs), blockedReason: undefined, blockedKind: undefined });
    }),
    reopenTask: (board, taskId) => call(() => {
      const state = boardState(board);
      const current = task(state, taskId);
      if (!FINISHED.includes(current.state)) fail("invalid_input");
      transition(state, taskId, "task.reopened", {
        state: readiness(state, current.needs), holder: null, leaseUntil: null,
        result: undefined, failureReason: undefined, cancelReason: undefined,
      });
    }),
    assignTask: (board, taskId, profile) => call(() => {
      const state = boardState(board);
      const current = task(state, taskId);
      if (current.state === "claimed") fail("task_claimed");
      if (FINISHED.includes(current.state)) fail("task_finished");
      transition(state, taskId, "task.assigned", { assignedProfile: profile });
    }),
    cancelTask: (board, taskId, reason) => call(() => {
      const state = boardState(board);
      const current = task(state, taskId);
      if (FINISHED.includes(current.state)) fail("task_finished");
      transition(state, taskId, "task.canceled", { state: "canceled", holder: null, leaseUntil: null, cancelReason: reason });
    }),

    listWatchers: (board) => call(() => structuredClone(boardState(board).watchers)),
    setWatcherEnabled: (board, watcherId, enabled) => call(() => {
      const state = boardState(board);
      const watcher = state.watchers.find((candidate) => candidate.id === watcherId) ?? fail("not_found");
      watcher.enabled = enabled;
      emit(state, "watcher.changed", viewer);
    }),
    listSchedules: (board) => call(() => structuredClone(boardState(board).schedules)),
    cancelSchedule: (board, scheduleId) => call(() => {
      const state = boardState(board);
      if (!state.schedules.some((schedule) => schedule.id === scheduleId)) fail("not_found");
      state.schedules = state.schedules.filter((schedule) => schedule.id !== scheduleId);
      emit(state, "schedule.changed", viewer);
    }),

    subscribe: (board, listener) => {
      const subscriber: Subscriber = { board, listener };
      subscribers.push(subscriber);
      // Bounded like the real hub: the oldest subscriber is evicted past the cap.
      if (subscribers.length > MAX_SUBSCRIBERS) subscribers.shift();
      return () => {
        const index = subscribers.indexOf(subscriber);
        if (index !== -1) subscribers.splice(index, 1);
      };
    },
  };

  return {
    client,
    setFailing: (value) => { failing = value; },
    isFailing: () => failing,
    reset: (empty) => {
      seed(empty);
      const state = boards[0]!;
      emit(state, "channel.created", viewer);
    },
    sweepLeases,
    tickLiveAgent,
    start: () => {
      stop();
      sweepTimer = setInterval(sweepLeases, 1_000);
      if (liveInterval > 0) liveTimer = setInterval(() => { if (!failing) tickLiveAgent(); }, liveInterval);
      return stop;
    },
    dispose: () => {
      stop();
      subscribers.length = 0;
    },
  };
}
