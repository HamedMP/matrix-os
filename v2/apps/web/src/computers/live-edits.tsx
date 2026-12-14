import { TerminalsError, type TerminalsPort } from "@mos/client";
import type { LiveSpace, LiveTab, LiveTerminal } from "@mos/contracts";
import { Button } from "@mos/ui/components/button";
import { InlineTitle } from "@mos/ui/components/inline-title";
import { useRef, useState } from "react";

type Change =
  | { kind: "renameSpace"; spaceId: string; title: string }
  | { kind: "renameTab"; spaceId: string; tabId: string; title: string }
  | { kind: "newTab"; spaceId: string };

export type LivePort = TerminalsPort & {
  readonly editLive?: (edit: Change) => Promise<{ address: string | null; labelsPending: boolean }>;
};

type Edit = () => Promise<{ labelsPending: boolean } | void>;

export const useLiveEdit = () => {
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const [retry, setRetry] = useState<Edit>();
  const run = async (edit: Edit, repeatable = true) => {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setProblem(undefined);
    setRetry(undefined);
    try {
      const result = await edit();
      if (result?.labelsPending) setProblem("Saved. Some terminal locations could not be updated.");
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      const conflict = error instanceof TerminalsError && error.reason === "conflict";
      setProblem(
        conflict
          ? "The Space changed. Check its tabs before retrying."
          : repeatable
            ? "Could not save this name."
            : "Could not confirm creation. Check the list before trying again.",
      );
      if (repeatable) setRetry(() => edit);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  const notice = busy ? (
    <span role="status" className="text-small text-muted-foreground">
      Saving…
    </span>
  ) : problem ? (
    <span role="alert" className="flex items-center gap-2 text-small text-status-failed-text">
      {problem}
      {retry ? (
        <Button title="Retry · ↵" onClick={() => void run(retry)}>
          Retry
        </Button>
      ) : null}
    </span>
  ) : null;
  return { run, notice, busy };
};

export const LiveTabTitle = ({
  name,
  space,
  tab,
  terminal,
  port,
}: {
  readonly name: string;
  readonly space: LiveSpace;
  readonly tab: LiveTab;
  readonly terminal: LiveTerminal | undefined;
  readonly port: LivePort | null;
}) => {
  const { run, notice, busy } = useLiveEdit();
  const id = terminal?.sessionId;
  const edit = port?.editLive;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      {port && id && !busy ? (
        <InlineTitle
          value={name}
          editLabel="Rename tab · ↵"
          onCommit={(title) =>
            void run(() =>
              edit ? edit({ kind: "renameTab", spaceId: space.id, tabId: tab.id, title }) : port.rename(id, title),
            )
          }
        />
      ) : (
        <h2 className="truncate text-heading">{name}</h2>
      )}
      {notice}
    </div>
  );
};
