import { findLiveSpace, hostTerminals, type TerminalsPort } from "@mos/client";
import { ComputerId } from "@mos/contracts";
import { Button } from "@mos/ui/components/button";
import { toast } from "@mos/ui/lib/toast";
import { OctagonX } from "lucide-react";
import { useEffect, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";

import { computersPort } from "../computers/use-computers";
import { busyProgram, factsFor, paneName } from "./facts";
import { paneState } from "./runtime";
import { closePane, workspaceOf, type Pane } from "./store";

type Pending = {
  panes: readonly Pane[];
  slot?: string;
  action: "End" | "Remove";
  run: () => Promise<void>;
  title: string;
  detail: string;
  ending: boolean;
};

let pending: Pending | null = null;
const listeners = new Set<() => void>();

const setPending = (next: Pending | null) => {
  pending = next;
  for (const listener of listeners) listener();
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const portFor = (key: string): TerminalsPort | null => {
  const computers = computersPort();
  if (key.startsWith("space:")) {
    const live = findLiveSpace(computers.snapshot(), key.slice(6));
    return live ? computers.terminals(live.computer.id) : null;
  }
  const id = ComputerId.safeParse(key.replace(/^computer:/, ""));
  if (!id.success) return null;
  if (id.data === "cmp_this" || id.data === hostTerminals().status().computerId) return hostTerminals();
  return computers.terminals(id.data);
};

const inFlight = new Set<string>();
const end = async (key: string, pane: Pane) => {
  if (inFlight.has(pane.id)) return;
  const { id, sessionId } = pane;
  const current = () => workspaceOf(key).panes[id]?.sessionId === sessionId;
  if (!current()) return;
  if (!sessionId || paneState(id)?.kind === "ended") return closePane(key, id, false);
  inFlight.add(id);
  try {
    const terminals = portFor(key);
    if (!terminals || (sessionId.startsWith("ses_live-") && terminals === hostTerminals()))
      throw new Error("Missing computer");
    await terminals.end(sessionId);
    if (current()) closePane(key, id, false);
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    toast({
      title: `Couldn’t end ${paneName(pane)}`,
      body: "Check the computer connection and try again.",
      tone: "failed",
    });
  } finally {
    inFlight.delete(id);
  }
};

const confirm = async (target: Pending) => {
  if (target.ending || pending !== target) return;
  setPending({ ...target, ending: true });
  try {
    await target.run();
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    toast({ title: "Couldn’t complete this action", body: "Check the session and try again.", tone: "failed" });
  } finally {
    setPending(null);
  }
};

export const confirmQuit = (quit: () => Promise<void>) => {
  if (pending) return;
  setPending({
    panes: [],
    action: "End",
    run: quit,
    title: "local terminals and quit Matrix",
    detail: "This stops local commands and clears their history. Remote terminals keep running.",
    ending: false,
  });
};

export const requestRowAction = (request: Pick<Pending, "title" | "action" | "detail" | "run"> & { slot: string }) => {
  if (!pending) setPending({ ...request, panes: [], ending: false });
};

export const requestClose = (key: string, ids: readonly string[], ask = true, slot?: string) => {
  if (pending) return;
  const facts = portFor(key)?.facts() ?? [];
  const panes = ids.flatMap((id) => workspaceOf(key).panes[id] ?? []);
  const programs = panes.flatMap((pane) => {
    if (!pane.sessionId || paneState(pane.id)?.kind === "ended") return [];
    const info = factsFor(facts, pane.sessionId);
    if (pane.sessionId.startsWith("ses_live-") || !info?.process) return [paneName(pane, info)];
    return busyProgram(info) ?? [];
  });
  const first = panes[0];
  if (!first) return;
  if (!ask || !programs.length) {
    for (const pane of panes) void end(key, pane);
    return;
  }
  const title = panes.length === 1 ? paneName(first, factsFor(facts, first.sessionId)) : `${panes.length} terminals`;
  const live = panes.some((pane) => pane.sessionId?.startsWith("ses_live-"));
  setPending({
    action: "End",
    ...(slot ? { slot } : {}),
    run: async () => {
      await Promise.all(panes.map((pane) => end(key, pane)));
    },
    panes,
    title,
    ending: false,
    detail: live
      ? "This ends the session in every connected app."
      : `This stops ${programs.join(", ")} and clears terminal history.`,
  });
};

export const CloseTerminalStrip = () => {
  const current = useSyncExternalStore(subscribe, () => pending);
  const row = current?.slot ? document.querySelector(`[data-session-slot="${CSS.escape(current.slot)}"]`) : null;
  useEffect(() => {
    if (!current || current.ending || !row) return;
    const observer = new MutationObserver(() => {
      if (!row.isConnected && pending === current) setPending(null);
    });
    observer.observe(document.body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [current, row]);
  useEffect(() => {
    if (!current) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.isComposing || event.repeat || event.defaultPrevented) return;
      if (event.key === "Escape" && !current.ending) setPending(null);
      else if (event.metaKey !== event.ctrlKey && !event.shiftKey && !event.altKey && event.key === "Enter")
        void confirm(current);
      else return;
      event.stopPropagation();
      event.preventDefault();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [current]);
  if (!current) return null;
  const target =
    row ??
    current.panes
      .map((pane) => document.querySelector(`[data-pane-id="${CSS.escape(pane.id)}"] [data-end-slot]`))
      .find((slot) => slot?.getClientRects().length);
  const strip = (
    <div
      role="alert"
      className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-popover p-2 text-small shadow-md"
    >
      <div className={current.slot ? "w-full" : "min-w-0 flex-1"}>
        <div className="font-medium wrap-anywhere">
          {current.action} {current.title}?
        </div>
        <div className="text-pretty wrap-anywhere text-muted-foreground">{current.detail}</div>
      </div>
      <Button autoFocus disabled={current.ending} onClick={() => setPending(null)}>
        Cancel Esc
      </Button>
      <Button disabled={current.ending} onClick={() => void confirm(current)}>
        <OctagonX className="text-destructive" />
        {current.ending ? (current.action === "End" ? "Ending…" : "Removing…") : `${current.action} ⌘↵`}
      </Button>
    </div>
  );
  return target ? (
    createPortal(strip, target)
  ) : (
    <div className="fixed inset-x-4 bottom-8 z-50 mx-auto max-w-xl">{strip}</div>
  );
};
