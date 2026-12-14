import { Button } from "@mos/ui/components/button";
import { LoaderCircle, MonitorDown, PlugZap } from "lucide-react";
import { useEffect, type ReactNode } from "react";

import { endLabel } from "./runtime";
import type { PaneState } from "./xterm-host";

type PaneNoticeProps = {
  readonly focused: boolean;
  readonly resume: { label: string; run: () => void } | null;
  readonly state: PaneState;
  readonly computerName: string;
  readonly onRetry: () => void;
  readonly onRestart: () => void;
  readonly onClose: () => void;
};

const Centered = ({ children }: { children: ReactNode }) => (
  <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-background px-6 text-center [&>svg]:size-5 [&>svg]:text-muted-foreground">
    {children}
  </div>
);

export const PaneNotice = ({ focused, resume, state, computerName, onRetry, onRestart, onClose }: PaneNoticeProps) => {
  useEffect(() => {
    if (!focused || state.kind !== "ended") return;
    const onKey = (event: KeyboardEvent) => {
      if (
        event.isComposing ||
        event.repeat ||
        event.defaultPrevented ||
        !event.metaKey ||
        !event.shiftKey ||
        event.ctrlKey ||
        event.altKey
      )
        return;
      const run = event.code === "KeyR" ? resume?.run : event.code === "KeyN" ? onRestart : undefined;
      if (!run) return;
      event.preventDefault();
      event.stopPropagation();
      run();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [focused, state, resume, onRestart]);
  if (state.kind === "live") return null;
  if (state.kind === "starting" || state.kind === "reconnecting") {
    return (
      <div className="pointer-events-none absolute right-3 bottom-2 flex items-center gap-1.5 text-caption text-muted-foreground [&>svg]:size-3.5 [&>svg]:animate-spin">
        <LoaderCircle aria-hidden="true" />
        {state.kind === "starting" ? "Starting a shell…" : `Reconnecting to ${computerName}…`}
      </div>
    );
  }
  if (state.kind === "ended") {
    return (
      <div className="absolute inset-x-0 bottom-0 flex items-center gap-2 border-t border-border bg-muted px-3 py-1.5 text-small text-muted-foreground">
        <span className="flex-1 truncate">{endLabel(state)}</span>
        <Button size="sm" variant="ghost" onClick={onClose}>
          Close ⌘W
        </Button>
        {resume ? (
          <Button size="sm" onClick={resume.run}>
            {resume.label} ⌘⇧R
          </Button>
        ) : null}
        <Button size="sm" onClick={onRestart}>
          New shell ⌘⇧N
        </Button>
      </div>
    );
  }
  if (state.kind === "needs-desktop") {
    return (
      <Centered>
        <MonitorDown aria-hidden="true" />
        <h2 className="text-heading text-balance">Terminals need the desktop app</h2>
        <p className="max-w-80 text-muted-foreground">
          Open Matrix on your computer, or run matrix-core there, to use real terminals. The web app can’t start a shell
          by itself.
        </p>
      </Centered>
    );
  }
  return (
    <Centered>
      <PlugZap aria-hidden="true" />
      <h2 className="text-heading text-balance">Can’t reach the terminal engine</h2>
      <p className="max-w-80 text-muted-foreground">
        matrix-core on {computerName} isn’t running. Your terminals keep running if it was only restarting.
      </p>
      <Button variant="primary" onClick={onRetry}>
        Try again
      </Button>
    </Centered>
  );
};
