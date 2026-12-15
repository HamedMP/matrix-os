import { Button } from "@mos/ui/components/button";
import { useState, type ReactNode } from "react";
import { ChatError } from "@mos/client/chat";
export function Confirm({
  label,
  children,
  run,
  cancel,
}: {
  label: string;
  children: ReactNode;
  run: () => Promise<void>;
  cancel: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const confirm = async () => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await run();
      cancel();
    } catch (cause) {
      setError(cause instanceof ChatError ? cause.message : "Could not finish. Check the checkout and try again.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div
      className="flex flex-col gap-2 rounded-md border border-border p-2 text-small"
      onKeyDown={(event) => {
        if (event.key === "Escape" && !busy) {
          event.stopPropagation();
          cancel();
        }
        if (event.key === "Enter" && !event.nativeEvent.isComposing) {
          if (event.metaKey || event.ctrlKey) {
            event.preventDefault();
            void confirm();
          }
        }
      }}
    >
      {children}
      {error ? (
        <span role="alert" className="text-destructive">
          {error}
        </span>
      ) : null}
      <div className="flex flex-wrap gap-1">
        <Button variant="ghost" autoFocus disabled={busy} onClick={cancel}>
          Cancel Esc
        </Button>
        <Button
          disabled={busy}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.metaKey && !event.ctrlKey) event.preventDefault();
          }}
          onClick={() => void confirm()}
        >
          <span className="text-destructive">{busy ? "Working…" : label + " ⌘↵"}</span>
        </Button>
      </div>
    </div>
  );
}
