"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { applyPendingMoves, groupTasksByStatus, planMove, type BoardColumns, type PendingMove } from "./board-model.js";
import { GENERIC_BOARD_ERROR, ProjectBoardRequestError, TaskConflictError, type CreateTaskInput, type ProjectBoardClient, type UpdateTaskInput } from "./client.js";
import type { BoardMember, BoardSettings, ProjectTask, TaskStatus } from "./types.js";

export interface ProjectBoardState {
  status: "loading" | "ready" | "error";
  /** Server tasks with optimistic moves applied. */
  tasks: readonly ProjectTask[];
  columns: BoardColumns;
  members: readonly BoardMember[];
  settings: BoardSettings | null;
  /** A short, safe message for the last failed action. */
  notice: string | null;
  dismissNotice(): void;
  retry(): void;
  /** `column` is the target column as the person sees it (filters applied); defaults to the full column. */
  moveTask(taskId: string, status: TaskStatus, targetIndex: number, column?: readonly ProjectTask[]): Promise<boolean>;
  createTask(input: Omit<CreateTaskInput, "clientRequestId">): Promise<ProjectTask | null>;
  updateTask(task: ProjectTask, input: UpdateTaskInput): Promise<ProjectTask | null>;
  /** Run any other client call with the board's error handling; refreshes on success. */
  run<T>(action: () => Promise<T>, failure: string): Promise<T | null>;
}

const NO_MEMBERS: readonly BoardMember[] = [];

/** Shown text is always one of these or a client `ProjectBoardRequestError` message, never a raw error. */
function safeMessage(error: unknown, fallback: string): string {
  if (error instanceof ProjectBoardRequestError && error.message !== GENERIC_BOARD_ERROR && error.message.length <= 120) return error.message;
  return fallback;
}

function requestId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `req_${Date.now().toString(36)}_${Math.random().toString(36).slice(2)}`;
}

/**
 * Loads a project's board from a `ProjectBoardClient`, refetches on its change
 * signals and applies card moves optimistically: a move shows at once and snaps
 * back with a generic notice if the client rejects it.
 */
export function useProjectBoard(client: ProjectBoardClient, options: { includeArchived?: boolean } = {}): ProjectBoardState {
  const includeArchived = options.includeArchived ?? false;
  const [server, setServer] = useState<{ client: ProjectBoardClient; tasks: readonly ProjectTask[] } | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [members, setMembers] = useState<readonly BoardMember[]>(NO_MEMBERS);
  const [settings, setSettings] = useState<BoardSettings | null>(null);
  const [pending, setPending] = useState<Record<string, PendingMove>>({});
  const [notice, setNotice] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const generation = useRef(0);

  const refresh = useCallback(async () => {
    const current = (generation.current += 1);
    try {
      const tasks = await client.listTasks({ includeArchived });
      if (generation.current !== current) return;
      setServer({ client, tasks });
      setLoadError(false);
    } catch (error: unknown) {
      if (generation.current !== current) return;
      console.warn("[project-board] tasks could not be loaded", error instanceof Error ? error.name : typeof error);
      setLoadError(true);
    }
  }, [client, includeArchived]);

  useEffect(() => {
    void refresh();
    return client.subscribe(() => { void refresh(); });
  }, [client, refresh, reloadKey]);

  useEffect(() => {
    let live = true;
    Promise.all([client.listMembers(), client.getSettings()]).then(([nextMembers, nextSettings]) => {
      if (!live) return;
      setMembers(nextMembers);
      setSettings(nextSettings);
    }, (error: unknown) => {
      console.warn("[project-board] board details could not be loaded", error instanceof Error ? error.name : typeof error);
    });
    return () => { live = false; };
  }, [client, reloadKey]);

  const serverTasks = server?.client === client ? server.tasks : null;
  const tasks = useMemo(() => applyPendingMoves(serverTasks ?? [], pending), [serverTasks, pending]);
  const columns = useMemo(() => groupTasksByStatus(tasks), [tasks]);

  const moveTask = useCallback(async (taskId: string, status: TaskStatus, targetIndex: number, column?: readonly ProjectTask[]) => {
    const plan = planMove(column ?? columns[status], taskId, targetIndex);
    setPending((current) => ({ ...current, [taskId]: { status, rank: plan.rank } }));
    try {
      const moved = await client.moveTask(taskId, { status, afterTaskId: plan.afterTaskId, beforeTaskId: plan.beforeTaskId });
      setServer((current) => current && current.client === client
        ? { client, tasks: current.tasks.map((task) => (task.id === moved.id ? moved : task)) } : current);
      return true;
    } catch (error: unknown) {
      console.warn("[project-board] move failed", error instanceof Error ? error.name : typeof error);
      setNotice(safeMessage(error, "Couldn't move the task. It's back where it was."));
      return false;
    } finally {
      setPending((current) => {
        if (!(taskId in current)) return current;
        const { [taskId]: _settled, ...rest } = current;
        return rest;
      });
    }
  }, [client, columns]);

  const run = useCallback(async <T,>(action: () => Promise<T>, failure: string): Promise<T | null> => {
    try {
      const result = await action();
      void refresh();
      return result;
    } catch (error: unknown) {
      console.warn("[project-board] action failed", error instanceof Error ? error.name : typeof error);
      setNotice(safeMessage(error, failure));
      return null;
    }
  }, [refresh]);

  const createTask = useCallback((input: Omit<CreateTaskInput, "clientRequestId">) =>
    run(() => client.createTask({ ...input, clientRequestId: requestId() }), "Couldn't create the task. Try again."), [client, run]);

  const updateTask = useCallback(async (task: ProjectTask, input: UpdateTaskInput) => {
    try {
      const updated = await client.updateTask(task.id, task.revision, input);
      void refresh();
      return updated;
    } catch (error: unknown) {
      if (error instanceof TaskConflictError) {
        setNotice("Someone else changed this task. Showing their version — make your edit again.");
        void refresh();
        return null;
      }
      console.warn("[project-board] update failed", error instanceof Error ? error.name : typeof error);
      setNotice(safeMessage(error, "Couldn't save the change. Try again."));
      return null;
    }
  }, [client, refresh]);

  return {
    status: serverTasks ? "ready" : loadError ? "error" : "loading",
    tasks, columns, members, settings, notice,
    dismissNotice: useCallback(() => setNotice(null), []),
    retry: useCallback(() => setReloadKey((key) => key + 1), []),
    moveTask, createTask, updateTask, run,
  };
}
