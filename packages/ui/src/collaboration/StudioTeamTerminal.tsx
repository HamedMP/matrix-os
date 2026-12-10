import { useEffect, useRef, useState, type ClipboardEvent } from "react";
import type { CollaborationDirectClient } from "./direct-client.js";
import { connectStudioTeamTerminal, type StudioTeamTerminalState, type StudioTeamTerminalTarget } from "./studio-team-terminal.js";

export type StudioTeamTerminalViewport = {
  options: { disableStdin?: boolean };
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
  onIncarnation?(incarnation: string): void;
};

export function StudioTeamTerminal(props: Props) {
  const { target, actorId } = props;
  return <TeamPane key={JSON.stringify([actorId, target.scopeId, target.ownerId, target.runtimeId, target.organizationId, target.incarnation])} {...props} />;
}

function TeamPane({ client, target, actorId, createViewport, onIncarnation }: Props) {
  const viewportHost = useRef<HTMLDivElement>(null);
  const controller = useRef<ReturnType<typeof connectStudioTeamTerminal> | null>(null);
  const incarnationListener = useRef(onIncarnation);
  const [attempt, retry] = useState(0);
  const [state, setState] = useState<StudioTeamTerminalState>({ status: "connecting", canType: false });
  const { scopeId, runtimeId, ownerId, organizationId, incarnation } = target;
  useEffect(() => { incarnationListener.current = onIncarnation; }, [onIncarnation]);

  useEffect(() => {
    const host = viewportHost.current;
    if (!host) return;
    let active = true;
    let cleanUpViewport: (() => void) | undefined;
    setState({ status: "connecting", canType: false });
    void createViewport().then((viewport) => {
      if (!active) { viewport.dispose(); return; }
      viewport.options.disableStdin = true;
      viewport.open(host);
      const input = viewport.onData((data) => controller.current?.sendInput(data));
      cleanUpViewport = () => { input.dispose(); viewport.dispose(); host.replaceChildren(); };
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
  return <section className="ph-no-capture flex min-h-0 min-w-0 flex-1 flex-col" aria-label="Shared terminal">
    <header className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b px-4 py-2 text-sm">
      <h2 className="font-medium">{projection?.terminalName ?? "Shared terminal"}</h2>
      {projection && <span>{projection.owner.displayName}{projection.computerLabel ? ` · ${projection.computerLabel}` : ""}</span>}
      {projection && <span>{watching ? "Watching only" : mode === "owner" ? "Owner has control" : "Shared input"}</span>}
      {participants.length > 0 && <span aria-label="Participants">{participants.map((entry) => entry.displayName).join(", ")}</span>}
      {lastActor && <span>{lastActor} pressed Enter</span>}
      {isOwner && state.status === "connected" && <button type="button" className="ml-auto rounded-md border px-3 py-1"
        disabled={state.controlPending} onClick={() => void controller.current?.setInputMode(mode === "owner" ? "shared" : "owner")}>
        {mode === "owner" ? "Hand back" : "Take control"}
      </button>}
    </header>
    {state.status === "unavailable" && <p role="alert" className="px-4 py-3">{state.unavailableCode === "revoked" ? "Access to this terminal was removed." : "Shared terminal unavailable."}</p>}
    {state.status === "connecting" && <p role="status" className="px-4 py-3">Connecting to shared terminal…</p>}
    {state.status === "reconnecting" && <p role="status" className="px-4 py-3">Reconnecting…</p>}
    {state.status === "offline" && <p role="status" className="px-4 py-3">The owner’s computer is offline. <button type="button" onClick={() => retry((value) => value + 1)}>Retry</button></p>}
    {state.error && <p role="status" className="px-4 py-2">{state.error === "control" ? "Could not change control." : "Input was not sent."}</p>}
    <div ref={viewportHost} onPasteCapture={paste} className="min-h-0 flex-1 overflow-auto p-2" aria-label="Shared terminal output" />
  </section>;
}
