import type { Computer } from "@mos/contracts";
import { MachineChip } from "@mos/ui/components/machine-chip";
import { TerminalPane } from "@mos/ui/components/terminal-pane";
import { LoaderCircle, SquareTerminal } from "lucide-react";
import { useEffect, useRef, type RefObject } from "react";

import { computerIcon, computerStatus } from "../labels";
import { useTerminalsFor } from "../computers/use-computers";
import { requestEndTerminal } from "./end-terminal";
import { isPaneShortcut, noteStillRunning } from "./shortcuts";
import { useActiveLook, type TerminalLook } from "./looks";
import { PaneNotice } from "./pane-notice";
import { setPaneState, usePaneState } from "./runtime";
import { startSession } from "./sessions";
import { paneDetail, paneTitle } from "./titles";
import { closePane, focusPane, maxPanesPerTab, splitFocused, toggleZoom, updatePane, type Pane } from "./store";
import { XtermHost } from "./xterm-host";

type PaneViewProps = {
  readonly workspaceKey: string;
  readonly pane: Pane;
  readonly computer: Computer;
  readonly focused: boolean;
  readonly zoomed: boolean;
  readonly paneCount: number;
};

export const PaneView = ({ workspaceKey, pane, computer, focused, zoomed, paneCount }: PaneViewProps) => {
  const terminals = useTerminalsFor(computer);
  const look = useActiveLook();
  const state = usePaneState(pane.id);
  const element = useRef<HTMLDivElement>(null);
  const host = useRef<XtermHost | null>(null);
  const initial = useRef({ pane, look });

  useEffect(() => {
    const target = element.current;
    const { pane: first, look: firstLook } = initial.current;
    if (!target || !firstLook) return;
    const created = new XtermHost(target, terminals, firstLook, {
      onState: (next) => setPaneState(first.id, next),
      onTitle: (title) => updatePane(workspaceKey, first.id, { title }),
      onCwd: (cwd) => updatePane(workspaceKey, first.id, { cwd }),
      isAppShortcut: isPaneShortcut,
    });
    host.current = created;
    if (first.sessionId) created.attach(first.sessionId);
    else void created.start(first.cwd, (input) => startSession(terminals, workspaceKey, first.id, input));
    return () => {
      host.current = null;
      created.dispose();
      setPaneState(first.id, null);
    };
  }, [terminals, workspaceKey]);

  useEffect(() => {
    if (look) host.current?.setLook(look);
  }, [look]);

  useEffect(() => {
    if (focused) host.current?.focus();
  }, [focused]);

  const restart = () => {
    const current = host.current;
    if (!current) return;
    updatePane(workspaceKey, pane.id, { sessionId: null });
    void current.start(pane.cwd, (input) => startSession(terminals, workspaceKey, pane.id, input));
  };

  const ended = state?.kind === "ended";
  const detail = paneDetail(pane);
  return (
    <TerminalPane
      title={paneTitle(pane)}
      {...(detail ? { detail } : {})}
      leading={state?.kind === "starting" || state?.kind === "reconnecting" ? <LoaderCircle /> : <SquareTerminal />}
      chip={<MachineChip name={computer.name} icon={computerIcon(computer)} status={computerStatus(computer)} />}
      focused={focused && paneCount > 1}
      zoomed={zoomed}
      canSplit={paneCount < maxPanesPerTab}
      onPointerDown={() => focusPane(workspaceKey, pane.id)}
      onSplitRight={() => {
        focusPane(workspaceKey, pane.id);
        splitFocused(workspaceKey, "right");
      }}
      onSplitDown={() => {
        focusPane(workspaceKey, pane.id);
        splitFocused(workspaceKey, "down");
      }}
      onZoom={() => {
        focusPane(workspaceKey, pane.id);
        toggleZoom(workspaceKey);
      }}
      onClose={() => {
        closePane(workspaceKey, pane.id, !ended);
        if (!ended && pane.sessionId) noteStillRunning();
      }}
      {...(ended || !pane.sessionId ? {} : { onEnd: () => requestEndTerminal(workspaceKey, pane.id) })}
    >
      <TerminalSurface look={look} refTarget={element} />
      {state ? (
        <PaneNotice
          state={state}
          computerName={computer.name}
          onRetry={() => terminals.retry()}
          onRestart={restart}
          onClose={() => closePane(workspaceKey, pane.id, false)}
        />
      ) : null}
    </TerminalPane>
  );
};

const TerminalSurface = ({
  look,
  refTarget,
}: {
  look: TerminalLook | undefined;
  refTarget: RefObject<HTMLDivElement | null>;
}) => (
  <div className="absolute inset-0 py-2 pl-3" style={look ? { background: look.background } : undefined}>
    <div ref={refTarget} className="size-full" />
  </div>
);
