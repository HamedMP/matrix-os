import { TerminalsError } from "@mos/client";
import { AlertDialog } from "@mos/ui/components/alert-dialog";
import { toast } from "@mos/ui/lib/toast";
import { useSyncExternalStore } from "react";

import { useTerminals } from "../world";
import { closePane, workspaceOf } from "./store";
import { paneTitle } from "./titles";

type Pending = { readonly key: string; readonly paneId: string } | null;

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

export const requestEndTerminal = (key: string, paneId: string) => setPending({ key, paneId });

export const EndTerminalDialog = () => {
  const terminals = useTerminals();
  const current = useSyncExternalStore(subscribe, () => pending);
  const pane = current ? workspaceOf(current.key).panes[current.paneId] : undefined;
  const title = pane ? paneTitle(pane) : "this terminal";

  const confirm = () => {
    if (!current) return;
    const sessionId = pane?.sessionId;
    setPending(null);
    closePane(current.key, current.paneId, false);
    if (!sessionId) return;
    terminals.end(sessionId).catch((error: unknown) => {
      if (!(error instanceof TerminalsError) || error.reason !== "rejected") {
        console.warn("terminal: could not end session", error);
        toast({ title: `Could not end ${title}`, body: "It may still be running. Try again.", tone: "failed" });
      }
    });
  };

  return (
    <AlertDialog
      open={current !== null}
      onOpenChange={(open) => {
        if (!open) setPending(null);
      }}
      title={`End ${title}?`}
      description="Whatever is running in it stops, and its history is gone. Closing with ⌘W instead keeps it running."
      confirmLabel="End terminal"
      onConfirm={confirm}
    />
  );
};
