import { TerminalsError, terminalLabel } from "@mos/client";
import type { Computer, LiveTerminal } from "@mos/contracts";
import { Button } from "@mos/ui/components/button";
import { Kbd } from "@mos/ui/components/kbd";
import { useRef, useState } from "react";

import { computersPort } from "./use-computers";

type Props = {
  readonly computer: Computer;
  readonly terminal: LiveTerminal;
  readonly cancel: () => void;
};

export const EndLive = ({ computer, terminal, cancel }: Props) => {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const pending = useRef(false);
  const label = terminalLabel(terminal);

  const end = async () => {
    if (pending.current || !terminal.sessionId) return;
    pending.current = true;
    setBusy(true);
    setProblem(null);
    try {
      const port = computersPort().terminals(computer.id);
      if (!port) throw new TerminalsError("unavailable");
      await port.end(terminal.sessionId);
      cancel();
    } catch (error) {
      if (!(error instanceof Error)) throw error;
      setProblem(
        error instanceof TerminalsError && error.reason === "rejected"
          ? "This terminal may already have stopped. Check the list and try again."
          : "Could not confirm that the terminal stopped. Check the connection and try again.",
      );
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };

  return (
    <div
      role="group"
      aria-label={`End ${label}?`}
      className="flex flex-wrap items-center gap-2 rounded-md border border-border p-2 text-small"
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || busy) return;
        if (event.key === "Escape") {
          event.stopPropagation();
          cancel();
        }
        if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat) void end();
        }
      }}
    >
      <div className="min-w-0 flex-1">
        <p className="font-medium break-words">
          End {label} on {computer.name}?
        </p>
        <p className="text-muted-foreground">
          This stops its work in every attached app. Child terminals may stop too.
        </p>
        {problem ? (
          <p role="alert" className="text-status-failed-text">
            {problem}
          </p>
        ) : null}
      </div>
      <Button autoFocus disabled={busy} onClick={cancel}>
        Cancel <Kbd>Esc</Kbd>
      </Button>
      <Button disabled={busy} onClick={() => void end()}>
        <span className="text-destructive">{busy ? "Ending…" : problem ? "Retry" : "End terminal"}</span> <Kbd>⌘↵</Kbd>
      </Button>
    </div>
  );
};
