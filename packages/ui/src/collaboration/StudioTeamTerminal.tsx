import { useEffect, useRef, useState, type ClipboardEvent } from "react";
import type { TerminalThemeColors } from "@matrix-os/brand/themes";
import { Button } from "../Button.js";
import { Pill } from "../studio/primitives/Pill.js";
import { StudioTeamTerminalInputControl, StudioTeamTerminalPresence } from "./StudioTeamTerminalPresence.js";
import "./studio-team-terminal.css";
import type { CollaborationDirectClient } from "./direct-client.js";
import { connectStudioTeamTerminal, type StudioTeamTerminalState, type StudioTeamTerminalTarget } from "./studio-team-terminal.js";

export type StudioTeamTerminalAppearance = {
  theme: Partial<TerminalThemeColors>;
  fontFamily: string;
  fontSize: number;
  minimumContrastRatio?: number;
};

export type StudioTeamTerminalViewport = {
  options: Partial<StudioTeamTerminalAppearance> & { disableStdin?: boolean };
  open(element: HTMLElement): void;
  write(data: string): void;
  reset(): void;
  resize(cols: number, rows: number): void;
  onData(handler: (data: string) => void): { dispose(): void };
  dispose(): void;
};

type Props = {
  client: Pick<CollaborationDirectClient, "request" | "subscribeTerminal">;
  target: StudioTeamTerminalTarget;
  actorId: string;
  createViewport(): Promise<StudioTeamTerminalViewport>;
  appearance: StudioTeamTerminalAppearance;
  onIncarnation?(incarnation: string): void;
};

export function StudioTeamTerminal(props: Props) {
  const { target, actorId } = props;
  return <TeamPane key={JSON.stringify([actorId, target.scopeId, target.ownerId, target.runtimeId, target.organizationId, target.incarnation])} {...props} />;
}

function TeamPane({ client, target, actorId, createViewport, appearance, onIncarnation }: Props) {
  const viewportHost = useRef<HTMLDivElement>(null);
  const liveViewport = useRef<StudioTeamTerminalViewport | null>(null);
  const latestAppearance = useRef(appearance);
  const controller = useRef<ReturnType<typeof connectStudioTeamTerminal> | null>(null);
  const incarnationListener = useRef(onIncarnation);
  const [attempt, retry] = useState(0);
  const [state, setState] = useState<StudioTeamTerminalState>({ status: "connecting", canType: false });
  const { scopeId, runtimeId, ownerId, organizationId, incarnation } = target;
  useEffect(() => { incarnationListener.current = onIncarnation; }, [onIncarnation]);
  useEffect(() => {
    latestAppearance.current = appearance;
    if (liveViewport.current) Object.assign(liveViewport.current.options, appearance);
  }, [appearance]);

  useEffect(() => {
    const host = viewportHost.current;
    if (!host) return;
    let active = true;
    let cleanUpViewport: (() => void) | undefined;
    setState({ status: "connecting", canType: false });
    void createViewport().then((viewport) => {
      if (!active) { viewport.dispose(); return; }
      liveViewport.current = viewport;
      Object.assign(viewport.options, latestAppearance.current);
      viewport.options.disableStdin = true;
      viewport.open(host);
      const input = viewport.onData((data) => controller.current?.sendInput(data));
      cleanUpViewport = () => { liveViewport.current = null; input.dispose(); viewport.dispose(); host.replaceChildren(); };
      let size: { rows: number; cols: number } | undefined;
      let recordedIncarnation: string | undefined;
      controller.current = connectStudioTeamTerminal(client, { scopeId, runtimeId, ownerId, organizationId, incarnation }, actorId, {
        onState(next) {
          if (!active) return;
          if (next.status === "unavailable") {
            cleanUpViewport?.();
            cleanUpViewport = undefined;
          } else {
            viewport.options.disableStdin = !next.canType;
            const grid = next.projection?.size;
            if (grid && (grid.cols !== size?.cols || grid.rows !== size?.rows)) {
              viewport.resize(grid.cols, grid.rows);
              size = grid;
            }
          }
          if (next.status === "connected" && next.projection && recordedIncarnation !== next.projection.incarnation) {
            recordedIncarnation = next.projection.incarnation;
            incarnationListener.current?.(recordedIncarnation);
          }
          setState(next);
        },
        onOutput: (data) => viewport.write(data),
        onClear: () => viewport.reset(),
      });
    }).catch((error: unknown) => {
      console.warn("[studio-team-terminal] viewport unavailable", error instanceof Error ? error.name : "UnknownError");
      if (active) setState({ status: "unavailable", canType: false });
    });
    return () => {
      active = false;
      controller.current?.dispose();
      controller.current = null;
      cleanUpViewport?.();
    };
  }, [actorId, attempt, client, createViewport, incarnation, organizationId, ownerId, runtimeId, scopeId]);

  const projection = state.projection;
  const isOwner = projection?.role === "owner" && actorId === ownerId;
  const mode = state.presence?.inputMode ?? projection?.inputMode;
  const participants = state.presence?.participants ?? [];
  const watching = projection?.role === "viewer" || participants.some((entry) => entry.actorId === actorId && entry.role === "viewer");
  const enter = state.presence?.marks.filter((mark) => mark.enter).at(-1);
  const lastActor = participants.find((entry) => entry.actorId === enter?.actorId)?.displayName;
  const paste = (event: ClipboardEvent<HTMLDivElement>) => {
    event.preventDefault();
    if (state.canType) controller.current?.sendInput(event.clipboardData.getData("text/plain"), "paste_shared");
  };
  return <section className="st-team-terminal ph-no-capture flex min-h-0 min-w-0 flex-1 flex-col" aria-label="Shared terminal">
    {projection ? <StudioTeamTerminalPresence projection={projection} presence={state.presence} actorId={actorId}
      isOwner={isOwner} canControl={state.status === "connected"} controlPending={state.controlPending === true}
      watching={watching} onControl={() => void controller.current?.setInputMode("owner")} /> : <h2>Shared terminal</h2>}
    {state.status === "unavailable" && <div role="alert" className="px-4 py-3">
      <p>{state.unavailableCode === "revoked" ? "Access to this terminal was removed." : "Shared terminal unavailable."}</p>
      {state.unavailableCode === "exited" && <p>This terminal ended.</p>}
    </div>}
    {state.status === "connecting" && <p role="status" className="px-4 py-3">Connecting to shared terminal…</p>}
    {state.status === "reconnecting" && <p role="status" className="px-4 py-3">Reconnecting…</p>}
    {(state.status === "offline" || state.status === "unreachable") && <div className="flex items-center gap-2 px-4 py-3">
      <p role="status">{state.status === "offline" ? "The owner’s computer is offline." : "Can’t reach this shared terminal."}</p>
      <Button variant="secondary" size="sm" onClick={() => retry((value) => value + 1)}>Retry</Button>
    </div>}
    {state.error && <p role="status" className="px-4 py-2">{state.error === "control" ? "Couldn’t change control." : "Input wasn’t sent."}</p>}
    <div ref={viewportHost} onPasteCapture={paste} className="st-team-terminal-output min-h-0 flex-1 overflow-auto p-2" aria-label="Shared terminal output"
      style={{ backgroundColor: appearance.theme.background }} />
    {lastActor ? <div className="st-team-terminal-attribution" aria-label="Last terminal submission">
      <Pill tone="info">{lastActor} pressed Enter</Pill>
      <p className="st-team-terminal-note">For attribution, Matrix keeps no keystrokes, only who and when.</p>
    </div> : null}
    {projection ? <StudioTeamTerminalInputControl watching={watching} isOwner={isOwner} canControl={state.status === "connected"}
      paused={mode === "owner"} pending={state.controlPending === true}
      request={state.canRequestControl ? { owner: projection.owner.displayName, notice: state.requestNotice,
        send: () => void controller.current?.requestControl() } : undefined}
      onHandBack={() => void controller.current?.setInputMode("shared")} /> : null}
  </section>;
}
