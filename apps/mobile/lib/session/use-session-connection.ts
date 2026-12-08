import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { AppState } from "react-native";

import { useMobileClient } from "@/lib/client";
import {
  EMPTY_HELD_INPUT,
  HELD_INPUT_WINDOW_MS,
  droppedNotice,
  expireHeldInput,
  discardHeldInput,
  holdInput,
  replayHeldInput,
  startOutage,
  type HeldInput,
} from "@/lib/session/held-input";
import { INITIAL_SESSION_MODE, inputRoute, reduceSessionMode, type SessionMode } from "@/lib/session/session-mode";
import type { MobileTerminalConnection, TerminalServerFrame } from "@/lib/terminal-client";

const HANDSHAKE_TIMEOUT_MS = 15_000;
const OFFLINE_AFTER_MS = 5_000;

export interface SessionSurface {
  write(data: string): void;
  reset(): void;
  clear(): void;
  resize(cols: number, rows: number): void;
  focus(): void;
  blur(): void;
}

export interface SessionConnection {
  mode: SessionMode;
  inputPaused: boolean;
  /** "N keystrokes were not sent": keys typed while the socket was down. */
  notSentNotice: string | null;
  send(data: string): void;
  /** Byte-valued xterm reports (legacy mouse): never re-encoded as UTF-8 text. */
  sendBinary(data: string): void;
  takeControl(): void;
  releaseControl(): void;
  retry(): void;
  resize(cols: number, rows: number): void;
}

/**
 * Attaches to one terminal tab on one computer, observer first (MB-V1). A
 * dropped socket reconnects watching, and keys typed while it was down are
 * reported as not sent, never replayed (MB-V7, tightened: see session-mode.ts).
 */
export function useSessionConnection(
  computerId: string,
  sessionId: string,
  surface: { current: SessionSurface | null },
  /** False while another screen covers this one or the terminal is listed as done: the socket and lease go, like on app background. */
  active: boolean = true,
): SessionConnection {
  const client = useMobileClient();
  const [mode, dispatch] = useReducer(reduceSessionMode, INITIAL_SESSION_MODE);
  const [held, setHeld] = useState<HeldInput>(EMPTY_HELD_INPUT);
  const [attempt, setAttempt] = useState(0);
  const connection = useRef<MobileTerminalConnection | null>(null);
  const grid = useRef({ cols: 80, rows: 24 });
  const wantsControl = mode.wantsControl;
  // A locked phone or another app: the socket and its writer lease go at once, not when the OS
  // drops them. Coming back attaches watching, like any reconnect (Codex run 3 P1-4).
  const [foreground, setForeground] = useState(() => AppState.currentState !== "background");
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "background") {
        dispatch({ type: "release-control" });
        setForeground(false);
      } else if (state === "active") {
        setForeground(true);
      }
    });
    return () => subscription.remove();
  }, []);
  useEffect(() => {
    if (!active) dispatch({ type: "release-control" });
  }, [active]);
  const attached = foreground && active;

  const onFrame = useCallback((frame: TerminalServerFrame) => {
    const view = surface.current;
    switch (frame.type) {
      case "attached":
        view?.clear();
        view?.resize(frame.canonicalSize.cols, frame.canonicalSize.rows);
        // Every attach ends the outage and drops what was typed during it, counted and reported.
        // Nothing held crosses an attach, as a watcher or as the writer: the terminal may have
        // changed under another device, and the computer cannot say that it did not.
        // Dropped before the mode changes, so no render sees held keys in a controlling session.
        setHeld((value) => discardHeldInput(value));
        dispatch({ type: "attached", ownership: frame.ownership === "observer" ? "observer" : "writer" });
        if (frame.ownership !== "observer") view?.focus();
        return;
      case "lease-revoked":
        view?.blur();
        setHeld((value) => discardHeldInput(value));
        dispatch({ type: "lease-revoked" });
        return;
      case "canonical-size":
        view?.resize(frame.canonicalSize.cols, frame.canonicalSize.rows);
        return;
      case "snapshot":
        if (frame.canonicalSize) view?.resize(frame.canonicalSize.cols, frame.canonicalSize.rows);
        view?.reset();
        view?.write(frame.ansi);
        return;
      case "output":
        view?.write(frame.data);
        return;
      case "exit":
        view?.blur();
        dispatch({ type: "exit", exitCode: typeof frame.exitCode === "number" ? frame.exitCode : null });
        return;
      case "error":
        dispatch({ type: "socket-failed" });
        return;
      default:
        return;
    }
  }, [surface]);

  // An ended terminal is not attached again until Restart or Retry (Greptile #4132).
  const ended = mode.phase === "ended";
  useEffect(() => {
    if (ended || !attached) return;
    let active = true;
    const timeout = setTimeout(() => {
      if (active) dispatch({ type: "socket-failed" });
    }, HANDSHAKE_TIMEOUT_MS);
    void (async () => {
      try {
        const next = await client.computer(computerId).terminals.connect({
          sessionId,
          cols: grid.current.cols,
          rows: grid.current.rows,
          // Only "Take control" asks for the writer lease. A drop clears `wantsControl`, so this
          // effect reattaches watching, and the connection's own retries only ever watch too.
          ownership: wantsControl ? "exclusive" : "observe",
          reconnectOwnership: "observe",
          onMessage: (frame) => {
            if (!active) return;
            if (frame.type === "attached" || frame.type === "exit" || frame.type === "error") clearTimeout(timeout);
            onFrame(frame);
          },
          onStatus: (status) => {
            if (!active || status !== "closed") return;
            dispatch({ type: "socket-closed" });
            // The 5 s window runs from this drop, not from the first held key, and failed retries do not restart it.
            setHeld((value) => startOutage(value, Date.now()));
          },
        });
        if (!active) {
          next?.detach();
          return;
        }
        if (!next) {
          clearTimeout(timeout);
          dispatch({ type: "socket-failed" });
          return;
        }
        connection.current = next;
      } catch (error: unknown) {
        console.warn("[session] attach failed", error instanceof Error ? error.name : typeof error);
        clearTimeout(timeout);
        if (active) dispatch({ type: "socket-failed" });
      }
    })();
    return () => {
      active = false;
      clearTimeout(timeout);
      connection.current?.detach();
      connection.current = null;
    };
  }, [client, computerId, sessionId, wantsControl, attempt, onFrame, ended, attached]);

  // A key the open socket refused is retried on that same socket, in order. Keys typed while the
  // socket was down never reach here: every attach drops them before the session controls again.
  useEffect(() => {
    if (mode.phase !== "controlling" || held.frames.length === 0) return;
    const current = connection.current;
    if (!current) return;
    setHeld((value) => replayHeldInput(value, (data, binary) => (binary ? current.sendBinary(data) : current.sendInput(data))));
  }, [mode.phase, held.frames.length]);

  // Five seconds after the socket dropped, held keys are reported as not sent and typing stops being collected.
  const heldSince = held.since;
  useEffect(() => {
    if (heldSince === null) return;
    const timer = setTimeout(() => {
      setHeld((value) => expireHeldInput(value, Date.now()));
      dispatch({ type: "control-lapsed" });
    }, Math.max(0, heldSince + HELD_INPUT_WINDOW_MS - Date.now()) + 1);
    return () => clearTimeout(timer);
  }, [heldSince]);

  // An outage is offline after 5 s (MB-S4): Can't reach with Retry, even while the connector keeps
  // retrying on its own. A later successful attach returns to watching.
  const reconnecting = mode.phase === "reconnecting";
  useEffect(() => {
    if (!reconnecting) return;
    const timer = setTimeout(() => dispatch({ type: "socket-failed" }), OFFLINE_AFTER_MS);
    return () => clearTimeout(timer);
  }, [reconnecting]);

  const write = useCallback((data: string, binary: boolean) => {
    if (!data) return;
    const route = inputRoute(mode);
    if (route === "send") {
      const current = connection.current;
      if (current && (binary ? current.sendBinary(data) : current.sendInput(data))) {
        setHeld((value) => (value.dropped > 0 || value.closed ? { ...value, dropped: 0, closed: false } : value));
        return;
      }
      setHeld((value) => holdInput(value, data, Date.now(), binary).held);
      return;
    }
    if (route === "hold") setHeld((value) => holdInput(value, data, Date.now(), binary).held);
  }, [mode]);
  const send = useCallback((data: string) => write(data, false), [write]);
  const sendBinary = useCallback((data: string) => write(data, true), [write]);

  return {
    mode,
    inputPaused: held.paused,
    notSentNotice: droppedNotice(held),
    send,
    sendBinary,
    takeControl: () => dispatch({ type: "take-control" }),
    releaseControl: () => dispatch({ type: "release-control" }),
    retry: () => {
      dispatch({ type: "retry" });
      setAttempt((value) => value + 1);
    },
    resize: (cols, rows) => {
      grid.current = { cols, rows };
      connection.current?.resize(cols, rows);
    },
  };
}
