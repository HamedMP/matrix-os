import { useCallback, useEffect, useRef, useState } from "react";
import { SOURCE_CONTROL_COPY } from "./source-control-model.js";
import type { StudioSourceControlDraftNotReady } from "@matrix-os/contracts/studio";
import { SOURCE_CONTROL_MESSAGE_MAX, type SourceControlDiff, type SourceControlPort, type SourceControlStatus } from "./source-control-port.js";
import { SourceControlPortError } from "./gateway-source-control-port.js";

export type SourceControlDiffEntry = { state: "loading" } | { state: "ready"; diff: SourceControlDiff } | { state: "error" };
export type SourceControlBusy = "commit" | "push" | "pull" | "pull-request" | "suggest" | null;

/** The "Ask … to write the message" button: hidden, disabled with a reason, or naming who drafts. */
export type SourceControlDraftAgent =
  | { state: "hidden" }
  | { state: "not-ready"; reason: StudioSourceControlDraftNotReady | null; harness: string | null }
  | { state: "ready"; label: string | null };

export interface SourceControlView {
  status: SourceControlStatus | null;
  draftAgent: SourceControlDraftAgent;
  loadState: "loading" | "ready" | "error";
  /** Why the last load failed, when the port said: the project folder has no git repository of its own. */
  loadErrorKind: "not_a_repository" | null;
  selectedPath: string | null;
  diffs: Readonly<Record<string, SourceControlDiffEntry>>;
  message: string;
  /** Paths switched off in the 83.7 list; everything else is committed. */
  excluded: readonly string[];
  includedPaths: readonly string[];
  busy: SourceControlBusy;
  actionError: string | null;
  canCommit: boolean;
  refresh(): Promise<void>;
  select(path: string | null): void;
  loadDiff(path: string): void;
  setMessage(message: string): void;
  setIncluded(path: string, included: boolean): void;
  commit(options?: { openPullRequest?: boolean }): Promise<void>;
  push(): Promise<void>;
  pull(): Promise<void>;
  createDraftPullRequest(): Promise<void>;
  suggestMessage(): Promise<void>;
}

/**
 * Loads status and diffs through the port; every failure shows a generic message and is logged, never thrown.
 * Hosts key the view by computer and project, so a new port mounts a fresh view.
 */
export function useSourceControl(port: SourceControlPort): SourceControlView {
  const [status, setStatus] = useState<SourceControlStatus | null>(null);
  const [loadState, setLoadState] = useState<SourceControlView["loadState"]>("loading");
  const [loadErrorKind, setLoadErrorKind] = useState<"not_a_repository" | null>(null);
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [diffs, setDiffs] = useState<Record<string, SourceControlDiffEntry>>({});
  const [message, setMessageState] = useState("");
  const [excluded, setExcluded] = useState<string[]>([]);
  const [busy, setBusy] = useState<SourceControlBusy>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const alive = useRef(true);
  const suggestAbort = useRef<AbortController | null>(null);
  // Without a lookup the port drafts with the session agent (the gallery fixture); otherwise wait for the answer.
  const [draftAgent, setDraftAgent] = useState<SourceControlDraftAgent>(() => (port.getDraftAgent ? { state: "hidden" } : { state: "ready", label: null }));
  useEffect(() => {
    if (!port.getDraftAgent) return;
    let current = true;
    port.getDraftAgent().then(
      (answer) => {
        if (current) setDraftAgent(answer.ready ? { state: "ready", label: answer.label } : { state: "not-ready", reason: answer.reason ?? null, harness: answer.harness ?? null });
      },
      (error: unknown) => {
        console.warn("[source-control] draft agent unavailable", error instanceof Error ? error.name : typeof error);
        if (current) setDraftAgent({ state: "hidden" });
      },
    );
    return () => { current = false; };
  }, [port]);
  const loadSeq = useRef(0);
  const diffsRef = useRef(diffs);
  useEffect(() => { diffsRef.current = diffs; }, [diffs]);

  const refresh = useCallback(async () => {
    const seq = ++loadSeq.current;
    try {
      const next = await port.getStatus();
      if (!alive.current || seq !== loadSeq.current) return;
      const paths = new Set(next.files.map((file) => file.path));
      setStatus(next);
      setLoadState("ready");
      setLoadErrorKind(null);
      setDiffs((current) => Object.fromEntries(Object.entries(current).filter(([path]) => paths.has(path))));
      setExcluded((current) => current.filter((path) => paths.has(path)));
      setSelectedPath((current) => (current && paths.has(current) ? current : null));
    } catch (error) {
      console.warn("[source-control] status failed", error);
      if (alive.current && seq === loadSeq.current) {
        setLoadState("error");
        setLoadErrorKind(error instanceof SourceControlPortError && error.code === "not_a_repository" ? "not_a_repository" : null);
      }
    }
  }, [port]);

  useEffect(() => {
    alive.current = true;
    void refresh();
    return () => { alive.current = false; };
  }, [refresh]);
  // Leaving the view stops a running draft (it holds the owner's one draft slot).
  useEffect(() => () => suggestAbort.current?.abort(), []);

  const loadDiff = useCallback((path: string) => {
    const existing = diffsRef.current[path];
    if (existing && existing.state !== "error") return;
    // Child effects run before this hook's ref sync; mark the request now so a second caller does not refetch.
    diffsRef.current = { ...diffsRef.current, [path]: { state: "loading" } };
    setDiffs((current) => ({ ...current, [path]: { state: "loading" } }));
    port.getDiff(path).then(
      (diff) => { if (alive.current) setDiffs((current) => (path in current ? { ...current, [path]: { state: "ready", diff } } : current)); },
      (error: unknown) => {
        console.warn("[source-control] diff failed", error);
        if (alive.current) setDiffs((current) => ({ ...current, [path]: { state: "error" } }));
      },
    );
  }, [port]);

  const select = useCallback((path: string | null) => {
    setSelectedPath(path);
    if (path) loadDiff(path);
  }, [loadDiff]);

  const files = status?.files ?? [];
  const excludedSet = new Set(excluded);
  const includedPaths = files.filter((file) => !excludedSet.has(file.path)).map((file) => file.path);
  const canCommit = busy === null && includedPaths.length > 0 && message.trim().length > 0;

  const run = useCallback(async (kind: Exclude<SourceControlBusy, null>, action: () => Promise<void>, failure: string) => {
    setBusy(kind);
    setActionError(null);
    try {
      await action();
      await refresh();
    } catch (error) {
      console.warn(`[source-control] ${kind} failed`, error);
      if (alive.current) setActionError(actionFailureCopy(error, failure));
    } finally {
      if (alive.current) setBusy(null);
    }
  }, [refresh]);

  const commit = useCallback(async (options?: { openPullRequest?: boolean }) => {
    if (!canCommit) return;
    const all = includedPaths.length === files.length;
    await run("commit", async () => {
      await port.commit(message.trim(), all ? undefined : { paths: includedPaths });
      if (alive.current) setMessageState("");
      if (options?.openPullRequest && port.createDraftPullRequest) await port.createDraftPullRequest();
    }, SOURCE_CONTROL_COPY.commitError);
  }, [canCommit, files.length, includedPaths, message, port, run]);

  const optional = (kind: Exclude<SourceControlBusy, null>, action: (() => Promise<unknown>) | undefined) => async () => {
    if (!action || busy) return;
    await run(kind, async () => { await action(); }, SOURCE_CONTROL_COPY.actionError);
  };

  /** Drafts a message for the files the commit would take; a second call while it runs stops it, with no error. */
  const suggestMessage = async () => {
    if (!port.suggestCommitMessage) return;
    if (busy === "suggest") { suggestAbort.current?.abort(); return; }
    if (busy) return;
    const controller = new AbortController();
    suggestAbort.current = controller;
    const all = includedPaths.length === files.length;
    setBusy("suggest");
    setActionError(null);
    try {
      const suggestion = await port.suggestCommitMessage({ ...(all ? {} : { paths: includedPaths }), signal: controller.signal });
      if (alive.current && !controller.signal.aborted) setMessageState(suggestion.slice(0, SOURCE_CONTROL_MESSAGE_MAX));
    } catch (error: unknown) {
      if (!controller.signal.aborted) {
        console.warn("[source-control] suggest failed", error);
        if (alive.current) setActionError(actionFailureCopy(error, SOURCE_CONTROL_COPY.actionError));
      }
    } finally {
      if (suggestAbort.current === controller) suggestAbort.current = null;
      if (alive.current) setBusy(null);
    }
  };

  return {
    status, draftAgent, loadState, loadErrorKind, selectedPath, diffs, message, excluded, includedPaths, busy, actionError, canCommit,
    refresh, select, loadDiff,
    setMessage: (next) => setMessageState(next.slice(0, SOURCE_CONTROL_MESSAGE_MAX)),
    setIncluded: (path, included) => setExcluded((current) => (included ? current.filter((entry) => entry !== path) : current.includes(path) ? current : [...current, path])),
    commit,
    push: optional("push", port.push?.bind(port)),
    pull: optional("pull", port.pull?.bind(port)),
    createDraftPullRequest: optional("pull-request", port.createDraftPullRequest?.bind(port)),
    suggestMessage,
  };
}

/** A failed action's line: the port's fixed copy for a known failure, otherwise the view's generic copy. */
export function actionFailureCopy(error: unknown, fallback: string): string {
  return error instanceof SourceControlPortError && error.copy ? error.copy : fallback;
}
