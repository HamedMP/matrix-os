import { useEffect, useState } from "react";
import { errorCode } from "./copy";
import type { ErrorCode, MatrixOs, MatrixTerminal, OperationState, Stream, Workspace } from "./matrix-os";

/** A busy agent changes its status often, and one list answers many changes. */
const REFRESH_DELAY_MS = 250;

export interface Terminals {
  /** Null until the first list arrives. */
  workspaces: Workspace[] | null;
  error: ErrorCode | null;
  /** False once the list no longer follows changes by itself. */
  live: boolean;
  attachState: OperationState;
}
const LOADING: Terminals = { workspaces: null, error: null, live: true, attachState: "available" };

/** The terminal list, refreshed from `terminal.events`. Neither operation asks the owner anything. */
export function useTerminals(os: MatrixOs, terminal: MatrixTerminal): Terminals & { retry(): void } {
  const [terminals, setTerminals] = useState(LOADING);
  const [run, setRun] = useState(0);

  useEffect(() => {
    let active = true;
    let loading = false;
    let stale = false;
    /** Final for this document, so nothing may replace it on screen. */
    let replaced = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let events: Stream | null = null;
    const update = (change: Partial<Terminals>) => { if (active && !replaced) setTerminals((current) => ({ ...current, ...change })); };

    async function load(): Promise<void> {
      if (loading) { stale = true; return; }
      loading = true;
      try { update({ workspaces: (await terminal.tabs.list()).workspaces, error: null }); }
      catch (error: unknown) {
        const code = errorCode(error);
        console.warn("[terminal-lite] list failed", code);
        update({ error: code });
      }
      loading = false;
      if (!stale) return;
      stale = false;
      refresh();
    }
    function refresh(): void {
      if (!active || replaced) return;
      timer ??= setTimeout(() => { timer = undefined; void load(); }, REFRESH_DELAY_MS);
    }
    async function follow(): Promise<void> {
      try {
        const opened = await terminal.events({}, {
          onEvent: refresh,
          onClose(reason) {
            events = null;
            if (reason === "conflict") {
              update({ error: "conflict" });
              replaced = true;
              return;
            }
            update({ live: false });
            // The list says whether this is more than a lost connection.
            refresh();
          },
        });
        if (active) events = opened;
        else opened.close();
      } catch (error: unknown) {
        console.warn("[terminal-lite] events refused", errorCode(error));
        update({ live: false });
      }
    }
    async function describe(): Promise<void> {
      const { operations } = await os.describe();
      update({ attachState: operations.find(({ name }) => name === "terminal.tab.attach")?.state ?? "unavailable" });
    }

    void load();
    void follow();
    void describe().catch((error: unknown) => {
      console.warn("[terminal-lite] describe failed", errorCode(error));
      update({ attachState: "unavailable" });
    });
    return () => {
      active = false;
      clearTimeout(timer);
      events?.close();
    };
  }, [os, terminal, run]);

  return { ...terminals, retry: () => { setTerminals((current) => ({ ...current, live: true })); setRun((count) => count + 1); } };
}
