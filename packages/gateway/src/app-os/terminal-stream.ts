import type { TerminalRef, TerminalTabServerFrameSchema } from "@matrix-os/contracts";
import {
  APP_OS_ERROR_MESSAGES,
  APP_OS_OPERATIONS,
  AppOsTerminalAttachInputSchema,
  type AppOsTerminalSendSchema,
  type AppOsSubscribeName,
} from "@matrix-os/contracts/app-os";
import { isHerdrTerminalRef } from "@matrix-os/contracts/herdr-terminals";
import type { z } from "zod/v4";
import type { RequestPrincipal } from "../request-principal.js";
import { terminalRuntimeOwnerAccess, terminalRuntimeRefAccess } from "../shell/index.js";
import { createTerminalTabSession, type TerminalTabSessionDeps } from "../terminal/tab-session.js";
import type { TerminalEventHub } from "../terminal-agent/events.js";
import type { AppOsRefusalCode, AppOsStreamHandle, AppOsStreamSink } from "./stream.js";

export interface AppOsTerminalDeps {
  terminal: TerminalTabSessionDeps;
  terminalEvents: Pick<TerminalEventHub, "subscribe"> & Partial<Pick<TerminalEventHub, "isHerdrWorkspace">>;
}

type ServerFrame = z.infer<typeof TerminalTabServerFrameSchema>;
type AttachInput = z.output<typeof AppOsTerminalAttachInputSchema>;

/** Well inside the 90 s ownership and 120 s viewer lifetimes. */
const KEEPALIVE_MS = 20_000;

/**
 * Native error codes an app may tell apart. Every other one is `unavailable`. A
 * native `conflict` is a terminal in use, not a replaced app.
 */
const ERROR_CODES: ReadonlyMap<string, AppOsRefusalCode> = new Map([
  ["invalid_request", "invalid_request"],
  ["invalid_message", "invalid_request"],
  ["not_found", "not_found"],
  ["conflict", "busy"],
  ["busy", "busy"],
]);

/** Check what an app asked to open. A Herdr terminal does not exist for apps. */
export function parseAppOsStreamInput(
  operation: AppOsSubscribeName,
  input: unknown,
): { ok: true; input: unknown } | { ok: false; code: AppOsRefusalCode } {
  const ref = typeof input === "object" && input !== null && "ref" in input ? input.ref : undefined;
  if (typeof ref === "object" && ref !== null && "workspaceId" in ref && typeof ref.workspaceId === "string"
    && isHerdrTerminalRef({ workspaceId: ref.workspaceId })) return { ok: false, code: "not_found" };
  const parsed = APP_OS_OPERATIONS[operation].input.safeParse(input);
  return parsed.success ? { ok: true, input: parsed.data } : { ok: false, code: "invalid_request" };
}

/** Attach to one tab. The app never chooses a Chat, an attachment token, a lease or a hard size. */
async function openTerminalTab(
  deps: TerminalTabSessionDeps,
  principal: RequestPrincipal,
  input: AttachInput,
  sink: AppOsStreamSink,
): Promise<AppOsStreamHandle | null> {
  const terminalRef: TerminalRef = input.ref;
  // The session makes this check again. Here it gives the refusal its own code.
  const access = await terminalRuntimeRefAccess(
    principal, deps.terminalRuntimeOwnerIds, deps.terminalWorkspaceRuntime, terminalRef,
  );
  if (access === "not_found" || access === "unavailable" || access === "chat_required") {
    sink.end("denied", access === "chat_required" ? "denied" : access);
    return null;
  }
  if (!sink.isOpen()) return null;

  let attached = false;
  let exited = false;
  let lastKeepalive = Date.now();
  const fail = (code: AppOsRefusalCode) => {
    if (attached) sink.event({ type: "error", code, message: APP_OS_ERROR_MESSAGES[code] } as { type: string });
  };
  const session = createTerminalTabSession(deps, {
    principal,
    terminalRef,
    client: "app",
    lease: input.mode === "control" ? "exclusive" : "observe",
    cols: input.cols,
    rows: input.rows,
    fromSeq: input.fromSeq ?? 0,
    binaryInput: true,
    nativeScroll: false,
    readyBy: sink.deadline,
    confirmLease: () => sink.confirm(),
    confirmInput: () => sink.confirmCurrent(),
    isConfirmed: () => sink.isCurrent(),
  }, {
    send(raw) {
      const frame = raw as ServerFrame;
      switch (frame.type) {
        case "scroll-state":
        case "pong":
          return;
        case "error":
          // An observer may never type. A controller that cannot has lost its lease.
          if (frame.code === "read_only") fail(input.mode === "control" ? "busy" : "denied");
          else fail(ERROR_CODES.get(frame.code) ?? "unavailable");
          return;
        case "safe-error":
          fail(ERROR_CODES.get(frame.error.code) ?? "unavailable");
          return;
        default:
          exited ||= frame.type === "exit";
          // The runtime sends `attached` first. Its `ownership` covers an earlier `lease-revoked`.
          if (!attached && frame.type !== "attached") return;
          attached = true;
          sink.opened();
          sink.event(frame);
      }
    },
    close(code) {
      sink.end(code === 1013 ? "overflow" : exited ? "ended" : "unavailable", code === 1013 ? "too_large" : "unavailable");
    },
  });
  return {
    settled: session.settled,
    receive(frame) {
      session.receive({ ...frame as z.output<typeof AppOsTerminalSendSchema>, terminalRef });
    },
    touch() {
      if (!attached || Date.now() - lastKeepalive < KEEPALIVE_MS) return;
      lastKeepalive = Date.now();
      session.receive({ type: "ping", terminalRef });
    },
    close: () => { session.close(); },
  };
}

/** Terminal names and status, without Herdr terminals. */
async function openTerminalEvents(deps: AppOsTerminalDeps, principal: RequestPrincipal, sink: AppOsStreamSink): Promise<AppOsStreamHandle | null> {
  const access = terminalRuntimeOwnerAccess(principal, deps.terminal.terminalRuntimeOwnerIds);
  if (access !== "allowed") { sink.end("denied", access); return null; }
  const subscription = deps.terminalEvents.subscribe({
    send(frame) {
      // The hub sends a snapshot first, once it has read the terminals.
      if (frame.type === "snapshot") sink.opened();
      if (frame.type === "snapshot" || frame.type === "event" || frame.type === "missed") sink.event(frame);
    },
    close: () => { sink.end("unavailable"); },
    // Above 1 MiB the hub skips changes and sends a new snapshot once this drains.
    backlog: () => sink.backlog(),
    // Neither Herdr terminals nor adopted Herdr spaces (spec 2772 herdr-import) reach App OS.
    visible: (ref) => !isHerdrTerminalRef(ref) && !deps.terminalEvents.isHerdrWorkspace?.(ref.workspaceId),
  });
  return {
    receive() { /* This stream has no `send` schema, so the socket never forwards a frame to it. */ },
    touch: () => { subscription.touch(); },
    close: () => { subscription.close(); },
  };
}

/** Open the source of one stream. `input` is the output of `parseAppOsStreamInput`. */
export function openAppOsSource(
  deps: AppOsTerminalDeps,
  principal: RequestPrincipal,
  operation: AppOsSubscribeName,
  input: unknown,
  sink: AppOsStreamSink,
): Promise<AppOsStreamHandle | null> {
  switch (operation) {
    case "terminal.tab.attach": return openTerminalTab(deps.terminal, principal, AppOsTerminalAttachInputSchema.parse(input), sink);
    case "terminal.events": return openTerminalEvents(deps, principal, sink);
    // Public API streams (spec 2773 S5) are served at /api/v1/stream/<operation>, not on this socket.
    default:
      sink.end("unavailable");
      return Promise.resolve(null);
  }
}
