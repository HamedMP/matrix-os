import { createTeamTerminalRequests } from "@matrix-os/client";
import {
  CollaborationIdSchema,
  CollaborationTeamTerminalInputActionSchema,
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
  status: "connecting" | "connected" | "reconnecting" | "offline" | "unreachable" | "unavailable";
  projection?: TeamTerminalProjection;
  presence?: CollaborationTeamTerminalPresenceFrame;
  canType: boolean;
  canRequestControl?: boolean;
  requestNotice?: "sent" | "failed";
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
  const requests = createTeamTerminalRequests(target.scopeId, (method, path, body) =>
    client.request(target.scopeId, method, path, body, undefined, abort.signal, expectedSession));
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
    const connected = state.status === "connected" && Boolean(connectionId && sender);
    const editor = role === "editor" && participantRole === "editor";
    const allowed = role === "owner" && actorId === target.ownerId
      || (editor && state.presence?.inputMode === "shared");
    const canRequestControl = connected && editor && state.projection?.controlRequests === true && state.presence?.inputMode === "owner";
    state = { ...state, canType: connected && allowed, canRequestControl, requestNotice: canRequestControl ? state.requestNotice : undefined };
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
    const projection = await requests.read({ includeControlRequests: true });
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
          if (!abort.signal.aborted) sendState({ status: "reconnecting", presence: undefined, error: undefined, controlPending: false });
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
        sendState({ status: error.code === "host_offline" ? "offline" : "unreachable" });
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
    async requestControl(): Promise<void> {
      if (abort.signal.aborted || !state.canRequestControl || state.controlPending || !incarnation) return;
      const attached = connectionId;
      sendState({ controlPending: true, requestNotice: undefined });
      try {
        const result = await requests.requestControl({ incarnation, clientRequestId: crypto.randomUUID() });
        if (abort.signal.aborted || connectionId !== attached) return;
        if (result.scopeId !== target.scopeId || result.incarnation !== incarnation) {
          unavailable("unavailable");
          return;
        }
        sendState({ controlPending: false, requestNotice: "sent" });
      } catch (error: unknown) {
        if (abort.signal.aborted || connectionId !== attached) return;
        if (error instanceof CollaborationDirectError && error.code === "not_found") unavailable("unavailable");
        else sendState({ controlPending: false, requestNotice: "failed" });
      }
    },
    async setInputMode(mode: CollaborationTeamTerminalInputMode): Promise<void> {
      if (abort.signal.aborted || state.status !== "connected" || actorId !== target.ownerId
        || state.projection?.role !== "owner" || state.controlPending || !incarnation) return;
      sendState({ controlPending: true, error: undefined });
      try {
        const result = await requests.setInputMode({ mode, incarnation, clientRequestId: crypto.randomUUID() });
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
