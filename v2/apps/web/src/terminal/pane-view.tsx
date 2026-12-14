import type { Computer } from "@mos/contracts";
import { TerminalPane } from "@mos/ui/components/terminal-pane";
import { useEffect, useRef, type RefObject } from "react";

import { useTerminalsFor } from "../computers/use-computers";
import { requestClose } from "./end-terminal";
import { factsFor, paneDetail, paneName, useTerminalFacts } from "./facts";
import { useTerminalFont } from "./font";
import { useActiveLook, type TerminalLook } from "./looks";
import { PaneStateMark, SessionMark } from "./marks";
import { PaneNotice } from "./pane-notice";
import { renamePane } from "./rename";
import { setPaneState, usePaneState } from "./runtime";
import { startSession } from "./sessions";
import { isPaneShortcut } from "./shortcuts";
import { closePane, focusPane, maxPanesPerTab, splitFocused, toggleZoom, updatePane, type Pane } from "./store";
import { XtermHost } from "./xterm-host";

type PaneViewProps = {
  readonly workspaceKey: string;
  readonly computer: Computer;
  readonly pane: Pane;
  readonly focused: boolean;
  readonly zoomed: boolean;
  readonly paneCount: number;
};

export const PaneView = ({ workspaceKey, pane, computer, focused, zoomed, paneCount }: PaneViewProps) => {
  const terminals = useTerminalsFor(computer);
  const look = useActiveLook();
  const font = useTerminalFont();
  const facts = factsFor(useTerminalFacts(terminals), pane.sessionId);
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
    host.current?.setFont(font);
  }, [font]);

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
  const detail = paneDetail(pane, facts);
  return (
    <TerminalPane
      title={paneName(pane, facts)}
      {...(detail ? { detail } : {})}
      state={<PaneStateMark facts={facts} {...(state ? { state } : {})} />}
      leading={<SessionMark facts={facts} />}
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
      onClose={() => requestClose(workspaceKey, [pane.id], !ended)}
      onRename={(name) => renamePane(terminals, workspaceKey, pane.id, name)}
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
