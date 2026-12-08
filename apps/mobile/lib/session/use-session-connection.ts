import { useCallback, useEffect, useReducer, useRef, useState } from "react";

import { useMobileClient } from "@/lib/client";
import {
  EMPTY_HELD_INPUT,
  HELD_INPUT_WINDOW_MS,
  droppedNotice,
  expireHeldInput,
  discardHeldInput,
  holdInput,
  lapseHeldInput,
  reopenHeldInput,
  replayHeldInput,
  startOutage,
  type HeldInput,
} from "@/lib/session/held-input";
import { INITIAL_SESSION_MODE, inputRoute, leaseTakenOver, reduceSessionMode, type SessionMode } from "@/lib/session/session-mode";
import type { MobileTerminalConnection, TerminalServerFrame } from "@/lib/terminal-client";

const HANDSHAKE_TIMEOUT_MS = 15_000;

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
  /** "N keystrokes were not sent" after an outage longer than 5 s. */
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
 * Attaches to one terminal tab on one computer, observer first (MB-V1), and
 * holds typed keys across a reconnect (MB-V7).
 */
export function useSessionConnection(computerId: string, sessionId: string, surface: { current: SessionSurface | null }): SessionConnection {
  const client = useMobileClient();
  const [mode, dispatch] = useReducer(reduceSessionMode, INITIAL_SESSION_MODE);
  const [held, setHeld] = useState<HeldInput>(EMPTY_HELD_INPUT);
  const [attempt, setAttempt] = useState(0);
  const connection = useRef<MobileTerminalConnection | null>(null);
  const grid = useRef({ cols: 80, rows: 24 });
  /** The lease number this connection last wrote under; a reconnect is checked against it. */
  const writerLease = useRef<number | null>(null);
  const wantsControl = mode.wantsControl;

  const onFrame = useCallback((frame: TerminalServerFrame) => {
    const view = surface.current;
    switch (frame.type) {
      case "attached": {
        view?.clear();
        view?.resize(frame.canonicalSize.cols, frame.canonicalSize.rows);
        if (frame.ownership === "observer") {
          writerLease.current = null;
          dispatch({ type: "attached", ownership: "observer" });
          // Back as a watcher: another device writes now, so held keys are never sent.
          setHeld((value) => discardHeldInput(value));
          return;
        }
        const lease = frame.leaseEpoch ?? null;
        if (leaseTakenOver(writerLease.current, lease)) {
          // The reconnect took the lease back from a device that claimed it during the outage.
          // The terminal is no longer as this device left it: drop the held keys and let go,
          // exactly as if the `lease-revoked` frame it missed had arrived.
          writerLease.current = null;
          view?.blur();
          setHeld((value) => discardHeldInput(value));
          dispatch({ type: "lease-revoked" });
          return;
        }
        writerLease.current = lease;
        dispatch({ type: "attached", ownership: "writer" });
        view?.focus();
        // Writing again ends the outage: the next one gets its own window, even with nothing left to send.
        setHeld((value) => reopenHeldInput(value, Date.now()));
        return;
      }
      case "lease-revoked":
        writerLease.current = null;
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

  useEffect(() => {
    let active = true;
    const timeout = setTimeout(() => {
      if (active) dispatch({ type: "socket-failed" });
    }, HANDSHAKE_TIMEOUT_MS);
    // Runs from the first drop of an outage until this device is attached again.
    let lapse: ReturnType<typeof setTimeout> | null = null;
    const stopLapse = () => {
      if (lapse) clearTimeout(lapse);
      lapse = null;
    };
    void (async () => {
      try {
        const next = await client.computer(computerId).terminals.connect({
          sessionId,
          cols: grid.current.cols,
          rows: grid.current.rows,
          ownership: wantsControl ? "exclusive" : "observe",
          onMessage: (frame) => {
            if (!active) return;
            if (frame.type === "attached" || frame.type === "exit" || frame.type === "error") clearTimeout(timeout);
            if (frame.type === "attached") stopLapse();
            onFrame(frame);
          },
          onStatus: (status) => {
            if (!active || status !== "closed") return;
            dispatch({ type: "socket-closed" });
            // The 5 s window runs from this drop, not from the first held key, and failed retries do not restart it.
            setHeld((value) => startOutage(value, Date.now()));
            lapse ??= setTimeout(() => {
              lapse = null;
              if (!active) return;
              // Away too long: held keys are dropped, and the reconnect stops asking for the
              // writer lease (the effect reattaches as an observer), so it cannot take control
              // back from a device that took over meanwhile.
              setHeld((value) => lapseHeldInput(value));
              dispatch({ type: "control-lapsed" });
            }, HELD_INPUT_WINDOW_MS);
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
      stopLapse();
      connection.current?.detach();
      connection.current = null;
      writerLease.current = null;
    };
  }, [client, computerId, sessionId, wantsControl, attempt, onFrame]);

  // Held keys go out, in order, once this device writes again.
  useEffect(() => {
    if (mode.phase !== "controlling" || held.frames.length === 0) return;
    const current = connection.current;
    if (!current) return;
    setHeld((value) => replayHeldInput(reopenHeldInput(value), (data, binary) => (binary ? current.sendBinary(data) : current.sendInput(data))));
  }, [mode.phase, held.frames.length]);

  // Held keys expire with the 5 s outage window and are reported, never sent late.
  const heldSince = held.since;
  useEffect(() => {
    if (heldSince === null) return;
    const timer = setTimeout(() => setHeld((value) => expireHeldInput(value, Date.now())), Math.max(0, heldSince + HELD_INPUT_WINDOW_MS - Date.now()) + 1);
    return () => clearTimeout(timer);
  }, [heldSince]);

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
