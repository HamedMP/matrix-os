import {
  CollaborationIdSchema,
  CollaborationTeamTerminalInputActionSchema,
  CollaborationTeamTerminalInputModeResultSchema,
  TeamTerminalProjectionSchema,
  type CollaborationTeamTerminalInputMode,
  type CollaborationTeamTerminalPresenceFrame,
  type TeamTerminalProjection,
} from "@matrix-os/contracts";
import { CollaborationDirectError, type CollaborationDirectClient, type DirectTerminalHandlers } from "./direct-client.js";

/** An accepted directory locator. Restore also carries the last verified incarnation. */
export interface StudioTeamTerminalTarget {
  scopeId: string;
  ownerId: string;
  runtimeId: string;
  organizationId: string;
  incarnation?: string;
}

type UnavailableCode = Parameters<DirectTerminalHandlers["onUnavailable"]>[0];

export interface StudioTeamTerminalState {
  status: "connecting" | "connected" | "reconnecting" | "offline" | "unavailable";
  projection?: TeamTerminalProjection;
  presence?: CollaborationTeamTerminalPresenceFrame;
  canType: boolean;
  controlPending?: boolean;
  error?: "control" | "forbidden" | "input_paused" | "rate_limited";
  unavailableCode?: UnavailableCode;
}

type TerminalEvents = {
  onState(state: StudioTeamTerminalState): void;
  onOutput(data: string): void;
  onClear(): void;
};

/** Owns exactly one scope, socket subscription, and verified terminal incarnation. */
export function connectStudioTeamTerminal(
  client: Pick<CollaborationDirectClient, "request" | "subscribeTerminal">,
  target: StudioTeamTerminalTarget,
  actorId: string,
  events: TerminalEvents,
) {
  const abort = new AbortController();
  const expectedSession = { actorId, runtimeId: target.runtimeId, organizationId: target.organizationId };
  const scope = CollaborationIdSchema.safeParse(target.scopeId);
  const path = `/api/collaboration/scopes/${target.scopeId}/terminal`;
  let state: StudioTeamTerminalState = { status: "connecting", canType: false };
  let incarnation = target.incarnation;
  let sender: ((action: unknown) => boolean) | null = null;
  let connectionId: string | null = null;
  let unsubscribe: (() => void) | undefined;
  let refresh: Promise<void> | null = null;

  const sendState = (patch: Partial<StudioTeamTerminalState>) => {
    state = { ...state, ...patch };
    const role = state.projection?.role;
    const participantRole = state.presence?.participants.find((entry) => entry.actorId === actorId)?.role;
    const allowed = role === "owner" && actorId === target.ownerId
      || (role === "editor" && participantRole === "editor" && state.presence?.inputMode === "shared");
    state = { ...state, canType: state.status === "connected" && Boolean(connectionId && sender && allowed) };
    events.onState(state);
  };
  const dispose = () => {
    abort.abort();
    sender = null;
    connectionId = null;
    unsubscribe?.();
    unsubscribe = undefined;
  };
  const unavailable = (code: UnavailableCode) => {
    if (abort.signal.aborted) return;
    dispose();
    events.onClear();
    sendState({ status: "unavailable", projection: undefined, presence: undefined, controlPending: false,
      error: undefined, unavailableCode: code });
  };
  const read = async () => {
    const value = await client.request(target.scopeId, "GET", `${path}/team`, undefined, undefined, abort.signal, expectedSession);
    const projection = TeamTerminalProjectionSchema.parse(value);
    if (projection.scopeId !== target.scopeId || projection.owner.actorId !== target.ownerId
      || (incarnation !== undefined && projection.incarnation !== incarnation)) {
      throw new CollaborationDirectError("denied");
    }
    return projection;
  };
  const refreshProjection = () => {
    refresh ??= read().then((projection) => {
      if (abort.signal.aborted) return;
      if (projection.status === "exited") unavailable("exited");
      else sendState({ projection });
    }).catch((error: unknown) => {
      if (abort.signal.aborted) return;
      if (error instanceof CollaborationDirectError && (error.code === "host_offline" || error.code === "unavailable")) return;
      unavailable("unavailable");
    }).finally(() => { refresh = null; });
    return refresh;
  };
  const start = async () => {
    if (!scope.success) { unavailable("unavailable"); return; }
    try {
      const projection = await read();
      if (abort.signal.aborted) return;
      if (projection.status === "exited") { unavailable("exited"); return; }
      incarnation = projection.incarnation;
      sendState({ projection });
      unsubscribe = client.subscribeTerminal(scope.data, {
        expectedIncarnation: incarnation,
        expectedSession,
        onReady(frame) {
          if (abort.signal.aborted) return;
          if (frame.terminal.status === "exited") { unavailable("exited"); return; }
          const reconnecting = state.status === "reconnecting";
          connectionId = frame.connectionId;
          sendState({ status: "connected", error: undefined });
          if (reconnecting) void refreshProjection();
        },
        onOutput: (frame) => { if (!abort.signal.aborted) events.onOutput(frame.data); },
        onState(frame) {
          if (frame.terminal.status === "exited") unavailable("exited");
          else if (!abort.signal.aborted) void refreshProjection();
        },
        onRefreshRequired() {
          if (abort.signal.aborted) return;
          events.onClear();
          return refreshProjection();
        },
        onDisconnected() {
          connectionId = null;
          if (!abort.signal.aborted) sendState({ status: "reconnecting", presence: undefined, error: undefined });
        },
        onUnavailable: unavailable,
        onPresence: (presence) => { if (!abort.signal.aborted) sendState({ presence, error: undefined }); },
        onInputRejected(frame) {
          if (abort.signal.aborted) return;
          sendState({ error: frame.code, ...(frame.code !== "rate_limited" ? { presence: undefined } : {}) });
        },
        onSender(next) {
          sender = next;
          if (!abort.signal.aborted) sendState({});
        },
      });
    } catch (error: unknown) {
      if (abort.signal.aborted) return;
      if (error instanceof CollaborationDirectError && (error.code === "host_offline" || error.code === "unavailable")) {
        sendState({ status: "offline" });
      } else unavailable("unavailable");
    }
  };
  void start();

  return {
    dispose,
    sendInput(data: string, type: "input_shared" | "paste_shared" = "input_shared"): boolean {
      if (!state.canType || !sender) return false;
      const action = CollaborationTeamTerminalInputActionSchema.safeParse({
        type, data, connectionId, incarnation, clientRequestId: crypto.randomUUID(),
      });
      return action.success && sender(action.data);
    },
    async setInputMode(mode: CollaborationTeamTerminalInputMode): Promise<void> {
      if (abort.signal.aborted || state.status !== "connected" || actorId !== target.ownerId
        || state.projection?.role !== "owner" || state.controlPending || !incarnation) return;
      sendState({ controlPending: true, error: undefined });
      try {
        const result = CollaborationTeamTerminalInputModeResultSchema.parse(await client.request(target.scopeId, "POST", `${path}/actions`, {
          type: "input_mode", mode, incarnation, clientRequestId: crypto.randomUUID(),
        }, undefined, abort.signal, expectedSession));
        if (abort.signal.aborted) return;
        if (result.scopeId !== target.scopeId || result.incarnation !== incarnation) {
          unavailable("unavailable");
          return;
        }
        const projection = state.projection;
        if (projection) sendState({
          projection: { ...projection, inputMode: result.inputMode },
          presence: state.presence && { ...state.presence, inputMode: result.inputMode },
          controlPending: false,
        });
      } catch (error: unknown) {
        if (abort.signal.aborted) return;
        if (error instanceof CollaborationDirectError && (error.code === "denied" || error.code === "not_found")) {
          unavailable("unavailable");
        } else sendState({ error: "control", controlPending: false });
      }
    },
  };
}
