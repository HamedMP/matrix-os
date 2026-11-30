"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FactoryThreadMessage } from "@matrix-os/contracts/factory/client";
import { controlTowerErrorText, type ControlTowerClient, type MessageTarget, type RunDetail } from "./client.js";
import { useDebouncedSignal } from "./use-signal.js";

/** The thread view keeps the newest messages; older ones stay in the card chat. */
const MAX_SHOWN_MESSAGES = 500;
/** Pages of 200 followed per load; a longer thread keeps loading on its next signal. */
const MAX_PAGES_PER_LOAD = 50;

export interface ThreadState {
  messages: readonly FactoryThreadMessage[];
  phase: "loading" | "ready" | "error";
  sending: boolean;
  error: string | null;
  /** Resolves true when the message was stored. */
  send(body: string, questionId?: string): Promise<boolean>;
}

function mergeMessages(current: readonly FactoryThreadMessage[], incoming: readonly FactoryThreadMessage[]): FactoryThreadMessage[] {
  const byId = new Map(current.map((message) => [message.id, message]));
  for (const message of incoming) byId.set(message.id, message);
  return [...byId.values()].sort((a, b) => a.seq - b.seq).slice(-MAX_SHOWN_MESSAGES);
}

/** A run thread (`threadId`) or an employee's direct thread (`employeeId`), live. Key the caller on the target. */
export function useThread(client: ControlTowerClient, target: MessageTarget | null): ThreadState {
  const [messages, setMessages] = useState<readonly FactoryThreadMessage[]>([]);
  const [phase, setPhase] = useState<ThreadState["phase"]>("loading");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const threadId = target?.threadId ?? null;
  const employeeId = target?.employeeId ?? null;
  const stableTarget = useMemo<MessageTarget | null>(
    () => threadId ? { threadId } : employeeId ? { employeeId } : null,
    [threadId, employeeId],
  );
  const last = messages.at(-1);
  // The newest sequence read from the server. A message this view posted does not
  // move it, so a message someone else posted just before it is still fetched.
  const fetchedSeq = useRef(0);
  // An employee thread learns its id from its first message.
  const knownThread = threadId ?? last?.threadId ?? null;
  const alive = useRef(true);

  const load = useCallback(async (afterSeq: number | undefined) => {
    if (!stableTarget) return;
    try {
      // Follow the pages to the newest message, keeping only the newest window.
      let loaded: FactoryThreadMessage[] = [];
      let cursor = afterSeq;
      for (let pages = 0; pages < MAX_PAGES_PER_LOAD; pages += 1) {
        const page = await client.listMessages(stableTarget, cursor);
        if (!alive.current) return;
        loaded = mergeMessages(loaded, page.messages);
        if (page.nextAfterSeq === null || (cursor !== undefined && page.nextAfterSeq <= cursor)) break;
        cursor = page.nextAfterSeq;
      }
      const newest = loaded.at(-1)?.seq;
      if (newest !== undefined) fetchedSeq.current = Math.max(fetchedSeq.current, newest);
      // A full load replaces the list but keeps anything newer that arrived while it ran (a message just sent).
      const loadedSeq = newest ?? 0;
      setMessages((current) => mergeMessages(afterSeq === undefined ? current.filter((message) => message.seq > loadedSeq) : current, loaded));
      setPhase("ready");
    } catch (failure: unknown) {
      if (!alive.current) return;
      setPhase((previous) => previous === "ready" ? previous : "error");
      setError(controlTowerErrorText(failure));
    }
  }, [client, stableTarget]);

  // Callers key the view on the target, so a new target starts from fresh state.
  useEffect(() => {
    alive.current = true;
    void load(undefined);
    return () => { alive.current = false; };
  }, [load]);

  useDebouncedSignal(client, stableTarget !== null,
    (event) => event.type === "resync" || (event.type === "message.created" && (knownThread === null || event.threadId === knownThread)),
    (event) => void load(event.type === "resync" ? undefined : fetchedSeq.current));

  const send = useCallback(async (body: string, questionId?: string) => {
    if (!stableTarget) return false;
    setSending(true);
    setError(null);
    try {
      const posted = await client.postMessage(stableTarget, { body, ...(questionId ? { questionId } : {}) });
      if (alive.current) setMessages((current) => mergeMessages(current, [posted.message]));
      return true;
    } catch (failure: unknown) {
      if (alive.current) setError(controlTowerErrorText(failure));
      return false;
    } finally {
      if (alive.current) setSending(false);
    }
  }, [client, stableTarget]);

  return { messages, phase, sending, error, send };
}

export interface RunDetailState {
  detail: RunDetail | null;
  phase: "loading" | "ready" | "error";
  error: string | null;
  reload(): void;
}

/** A run's stages, questions and versions, refetched on its run, stage and question signals. Key the caller on the run id. */
export function useRunDetail(client: ControlTowerClient, runId: string | null): RunDetailState {
  const [detail, setDetail] = useState<RunDetail | null>(null);
  const [phase, setPhase] = useState<RunDetailState["phase"]>("loading");
  const [error, setError] = useState<string | null>(null);
  const generation = useRef(0);

  const load = useCallback(async () => {
    if (!runId) return;
    const current = (generation.current += 1);
    try {
      const next = await client.getRun(runId);
      if (current !== generation.current) return;
      setDetail(next);
      setPhase("ready");
      setError(null);
    } catch (failure: unknown) {
      if (current !== generation.current) return;
      setPhase((previous) => previous === "ready" ? previous : "error");
      setError(controlTowerErrorText(failure));
    }
  }, [client, runId]);

  useEffect(() => {
    void load();
    // Bumping the generation drops any response that lands after unmount.
    return () => { generation.current += 1; };
  }, [load]);

  useDebouncedSignal(client, runId !== null,
    (event) => event.type === "resync"
      || ((event.type === "run.updated" || event.type === "question.updated" || event.type === "stage.updated") && event.runId === runId),
    () => void load());

  const reload = useCallback(() => void load(), [load]);
  return { detail, phase, error, reload };
}
