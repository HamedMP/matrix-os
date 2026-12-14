import { hostTerminals, TerminalsError, type TerminalsPort } from "@mos/client";
import { ComputerId } from "@mos/contracts";
import { AlertDialog } from "@mos/ui/components/alert-dialog";
import { toast } from "@mos/ui/lib/toast";
import { useSyncExternalStore } from "react";

import { computersPort } from "../computers/use-computers";
import { busyProgram, factsFor, paneName } from "./facts";
import { closePane, workspaceOf } from "./store";

type Pending = {
  readonly key: string;
  readonly paneIds: readonly string[];
  readonly title: string;
  readonly programs: readonly string[];
} | null;

let pending: Pending = null;
const listeners = new Set<() => void>();

const setPending = (next: Pending) => {
  pending = next;
  for (const listener of listeners) listener();
};

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const portFor = (key: string): TerminalsPort => {
  const computerId = ComputerId.safeParse(key.replace(/^computer:/, ""));
  return (computerId.success ? computersPort().terminals(computerId.data) : null) ?? hostTerminals();
};

const close = (key: string, paneIds: readonly string[]) => {
  const terminals = portFor(key);
  for (const paneId of paneIds) {
    const pane = workspaceOf(key).panes[paneId];
    closePane(key, paneId, false);
    const sessionId = pane?.sessionId;
    if (!sessionId) continue;
    terminals.end(sessionId).catch((error: unknown) => {
      if (error instanceof TerminalsError && error.reason === "rejected") return;
      if (!(error instanceof TerminalsError)) throw error;
      toast({ title: `Could not end ${paneName(pane)}`, body: "It may still be running. Try again.", tone: "failed" });
    });
  }
};

export const requestClose = (key: string, paneIds: readonly string[], ask = true) => {
  const facts = portFor(key).facts();
  const panes = paneIds.flatMap((paneId) => {
    const pane = workspaceOf(key).panes[paneId];
    return pane ? [pane] : [];
  });
  const programs = panes.flatMap((pane) => busyProgram(factsFor(facts, pane.sessionId)) ?? []);
  if (!ask || programs.length === 0) return close(key, paneIds);
  const [first] = panes;
  const title =
    panes.length === 1 && first ? paneName(first, factsFor(facts, first.sessionId)) : `${panes.length} terminals`;
  setPending({ key, paneIds, title, programs });
};

export const CloseTerminalDialog = () => {
  const current = useSyncExternalStore(subscribe, () => pending);
  const running = current?.programs.join(", ") ?? "";
  return (
    <AlertDialog
      open={current !== null}
      onOpenChange={(open) => {
        if (!open) setPending(null);
      }}
      title={`Close ${current?.title ?? "this terminal"}?`}
      description={`${running} is still running. Closing ends it and its history is gone. Quitting Matrix instead keeps it running.`}
      confirmLabel="Close terminal"
      onConfirm={() => {
        if (!current) return;
        setPending(null);
        close(current.key, current.paneIds);
      }}
    />
  );
};
