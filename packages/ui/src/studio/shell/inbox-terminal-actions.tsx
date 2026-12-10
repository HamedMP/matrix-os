import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { RotateCcw, ScrollText } from "lucide-react";
import { z } from "zod/v4";
import { Button } from "../../Button.js";
import { terminalExitText } from "../model/current-computer.js";
import type { InboxItem } from "../model/inbox-model.js";
import type { AttentionNotify } from "./attention-actions.js";
import { StudioDialog } from "./StudioDialog.js";
import type { InboxAction } from "./StudioInbox.js";

/**
 * Inbox per-row actions, item 2 (WS-1 5055689f80 logs, d54e98962d restart; requests/fid-shell-ws1-failed-terminal-actions.md):
 * a failed gateway terminal with an incarnation offers Open logs and Restart on its own computer, through the host's
 * adapter for that computer (Web's gateway reader, Electron's computer client). This computer and SSH terminals have no
 * incarnation and get neither. App copy only: no server text reaches the person.
 */

export interface InboxTerminalTarget { workspaceId: string; tabId: string; incarnation: string }

/** One computer's terminal routes, from the host (network stays there). */
export interface InboxTerminalOps {
  /** `GET /api/terminal/workspaces/:ws/tabs/:tab/logs?incarnation=…&lines=200`; the raw JSON (validated here). */
  logs(target: InboxTerminalTarget, signal: AbortSignal): Promise<unknown>;
  /** `POST …/restart {expectedIncarnation, requestId}`; the raw 201 body (`{ tab }`). */
  restart(target: InboxTerminalTarget, requestId: string): Promise<unknown>;
  /** Opens the new tab on that computer through the host's terminal opener. */
  openTab(tab: { workspaceId: string; tabId: string }): void;
}

export const INBOX_LOGS_NONE = "No logs were kept for this terminal.";
export const INBOX_LOGS_FAILED = "Couldn't load the logs. Try again.";
export const INBOX_RESTART_FAILED = "Couldn't restart this terminal. Try again.";

/** Text shown at most (the route already caps lines); the tail is kept. */
const MAX_LOG_CHARS = 64_000;
/** Restarts awaiting a confirmed answer, each with the one requestId its retries reuse. */
const MAX_PENDING_RESTARTS = 64;

const LogsSchema = z.object({
  screen: z.string().max(1_000_000).catch(""),
  history: z.string().max(1_000_000).catch(""),
  incomplete: z.literal(true).optional().catch(undefined),
  why: z.string().max(64).optional().catch(undefined),
  exitCode: z.number().int().nullable().optional().catch(undefined),
});
const RestartSchema = z.object({
  tab: z.object({ id: z.string().min(1).max(128), workspaceId: z.string().min(1).max(128), cwd: z.string().max(4096).optional() }),
});

type LogsState = { phase: "loading" } | { phase: "failed" } | { phase: "ready"; text: string; exitCode: number | null | undefined };

/** The failed gateway terminal a row can act on, with its exact incarnation; null otherwise. */
export function inboxFailedTerminal(item: InboxItem): InboxTerminalTarget | null {
  const ref = item.terminalRef;
  if (item.kind !== "terminal" || !ref?.incarnation) return null;
  if (!item.failed && typeof ref.exitCode !== "number") return null;
  return { workspaceId: ref.workspaceId, tabId: ref.tabId, incarnation: ref.incarnation };
}

function logsText(screen: string, history: string): string {
  const text = [history, screen].filter((part) => part.trim().length > 0).join("\n");
  return text.length > MAX_LOG_CHARS ? text.slice(-MAX_LOG_CHARS) : text;
}

function InboxLogsDialog({ title, state, onClose }: { title: string; state: LogsState; onClose: () => void }) {
  const exit = state.phase === "ready" ? terminalExitText(state.exitCode) ?? "Exit code unavailable" : undefined;
  return (
    <StudioDialog open onClose={onClose} title={`Logs: ${title}`} description={exit}
      footer={<Button tone="studio" size="sm" variant="outline" onClick={onClose}>Close</Button>}>
      {state.phase === "loading" ? <p className="st-inbox-quiet" role="status">Loading…</p>
        : state.phase === "failed" ? <p className="st-inbox-quiet" role="status">{INBOX_LOGS_FAILED}</p>
        : state.text ? (
          // Terminal output can carry secrets and prompt text: keep it out of session replay.
          <pre className="st-inbox-logs ph-no-capture" tabIndex={0}>{state.text}</pre>
        ) : <p className="st-inbox-quiet">{INBOX_LOGS_NONE}</p>}
    </StudioDialog>
  );
}

export interface InboxTerminalActions {
  actionsFor(item: InboxItem): InboxAction[];
  /** The open logs panel, if any. */
  panel: ReactNode;
}

export function useInboxTerminalActions(terminalOps: ((computerId: string) => InboxTerminalOps | null) | undefined, notify: AttentionNotify | undefined): InboxTerminalActions {
  const [logs, setLogs] = useState<{ title: string; state: LogsState; controller: AbortController } | null>(null);
  const restarts = useRef(new Map<string, string>());
  const restarting = useRef(new Set<string>());
  const reading = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; reading.current?.abort(); };
  }, []);

  const openLogs = useCallback((ops: InboxTerminalOps, target: InboxTerminalTarget, title: string) => {
    reading.current?.abort();
    const controller = new AbortController();
    reading.current = controller;
    setLogs({ title, state: { phase: "loading" }, controller });
    const settle = (state: LogsState) => {
      if (!mounted.current || controller.signal.aborted) return;
      setLogs((current) => (current?.controller === controller ? { ...current, state } : current));
    };
    ops.logs(target, controller.signal).then((raw) => {
      const parsed = LogsSchema.safeParse(raw);
      if (!parsed.success) { console.warn("[studio] terminal logs answer off contract"); settle({ phase: "failed" }); return; }
      const { screen, history, incomplete, why, exitCode } = parsed.data;
      settle({ phase: "ready", text: incomplete || why === "unavailable" ? "" : logsText(screen, history), exitCode });
    }, (error: unknown) => {
      if (controller.signal.aborted) return;
      console.warn("[studio] terminal logs failed:", error instanceof Error ? error.name : "unknown");
      settle({ phase: "failed" });
    });
  }, []);

  const restart = useCallback((ops: InboxTerminalOps, target: InboxTerminalTarget, key: string) => {
    if (restarting.current.has(key)) return;
    // One requestId per restart until it succeeds: a retry after a failure can never start a second shell.
    let requestId = restarts.current.get(key);
    if (!requestId) {
      requestId = crypto.randomUUID();
      restarts.current.set(key, requestId);
      while (restarts.current.size > MAX_PENDING_RESTARTS) restarts.current.delete(restarts.current.keys().next().value!);
    }
    restarting.current.add(key);
    ops.restart(target, requestId).then((raw) => {
      const parsed = RestartSchema.safeParse(raw);
      if (!parsed.success) throw new Error("Restart answer off contract");
      restarts.current.delete(key);
      const { tab } = parsed.data;
      ops.openTab({ workspaceId: tab.workspaceId, tabId: tab.id });
      notify?.message(`Restarted in ${tab.cwd ? tab.cwd : "home"}`);
    }).catch((error: unknown) => {
      console.warn("[studio] terminal restart failed:", error instanceof Error ? error.name : "unknown");
      notify?.error(INBOX_RESTART_FAILED);
    }).finally(() => { restarting.current.delete(key); });
  }, [notify]);

  const actionsFor = useCallback((item: InboxItem): InboxAction[] => {
    const target = inboxFailedTerminal(item);
    const ops = target && item.computerId ? terminalOps?.(item.computerId) ?? null : null;
    if (!target || !ops) return [];
    const key = `${item.computerId}|${target.workspaceId}:${target.tabId}|${target.incarnation}`;
    return [
      { id: "open-logs", label: "Open logs", icon: ScrollText, run: () => openLogs(ops, target, item.title) },
      { id: "restart", label: "Restart", icon: RotateCcw, run: () => restart(ops, target, key) },
    ];
  }, [terminalOps, openLogs, restart]);

  const close = useCallback(() => { reading.current?.abort(); reading.current = null; setLogs(null); }, []);
  const panel = logs ? <InboxLogsDialog title={logs.title} state={logs.state} onClose={close} /> : null;
  return useMemo(() => ({ actionsFor, panel }), [actionsFor, panel]);
}
