import { useEffect, useReducer, useRef, useState } from "react";
import { LiveControlServerFrameSchema, LIVE_CONTROL_LIMITS, type LiveControlClientFrame, type LiveControlClientReading, type LiveControlCommand, type LiveControlElement } from "@matrix-os/contracts/live-control";
import type { LiveControlMic, LiveControlMicCapture } from "./mic.js";
import { INITIAL_LIVE_CONTROL_STATE, reduceLiveControl } from "./state.js";

export type LiveControlScreenFailure = "screen_changed" | "unsupported" | "unavailable" | "needs_permission" | "refused";
/**
 * A screen this client runs itself: an app on the owner's Mac, read and driven
 * by Electron Desktop. Without one, the session drives the Matrix Browser.
 */
export interface LiveControlClientScreen {
  /** Shown in the bar so the owner always sees what is being driven. */
  label: string;
  observe(): Promise<{ ok: true; reading: LiveControlClientReading } | { ok: false; code: LiveControlScreenFailure }>;
  execute(input: { readingId: string; command: LiveControlCommand; element?: LiveControlElement }): Promise<{ ok: true } | { ok: false; code: LiveControlScreenFailure }>;
}

/** What a host (the web shell or Electron Desktop) supplies. The shared code never builds a URL or holds a credential. */
export interface LiveControlPorts {
  /** An open-or-opening socket to `/ws/live-control`, authenticated the host's way. */
  openSocket(): Promise<WebSocket>;
  mic?: LiveControlMic;
  /** Opens or focuses a Matrix app or window by name; false when there is none. */
  runShellAction?(kind: "open" | "focus", target: string): boolean | Promise<boolean>;
  /** A session is starting, so the host can bring the Matrix Browser into view. */
  onSessionStart?(): void;
  /** Set to drive a screen this client runs instead of the Matrix Browser. Read when a session starts. */
  screen?: LiveControlClientScreen;
  /** The Matrix desktop this client shows, operated beside the Matrix Browser in the same session. */
  desktop?: LiveControlClientScreen;
  /** Names of the apps `runShellAction` can open, so they can be asked for by name. */
  appNames?(): readonly string[];
}

const PING_MS = 25_000;
const report = (context: string, error: unknown) => console.warn(`[live-control] ${context}`, error instanceof Error ? error.name : "UnknownError");

/**
 * One Live Control session from the client's side: it opens the host's socket,
 * turns server frames into bar state, and sends the owner's words, microphone
 * audio and answers. Closing the bar or unmounting ends the session and
 * releases the microphone.
 */
export function useLiveControl(ports: LiveControlPorts) {
  const [state, dispatch] = useReducer(reduceLiveControl, INITIAL_LIVE_CONTROL_STATE);
  const [micOn, setMicOn] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const [micError, setMicError] = useState(false);
  const socketRef = useRef<WebSocket | null>(null);
  const micRef = useRef<LiveControlMicCapture | null>(null);
  const generationRef = useRef(0);
  const [screenLabel, setScreenLabel] = useState<string | undefined>(undefined);
  const portsRef = useRef(ports);
  useEffect(() => { portsRef.current = ports; });

  function send(frame: LiveControlClientFrame): boolean {
    const socket = socketRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN) return false;
    try { socket.send(JSON.stringify(frame)); return true; }
    catch (error: unknown) { report("send failed", error); return false; }
  }
  function stopMic() {
    micRef.current?.stop();
    micRef.current = null;
    setMicOn(false);
    setMicLevel(0);
  }
  function teardown() {
    generationRef.current += 1;
    stopMic();
    const socket = socketRef.current;
    socketRef.current = null;
    if (socket && socket.readyState <= WebSocket.OPEN) {
      try { if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "end" } satisfies LiveControlClientFrame)); socket.close(); }
      catch (error: unknown) { report("close failed", error); }
    }
  }

  async function startMic() {
    const mic = portsRef.current.mic;
    if (!mic?.isSupported() || micRef.current) return;
    const generation = generationRef.current;
    setMicError(false);
    try {
      const capture = await mic.start({ onChunk: (data) => { send({ type: "audio", data }); }, onLevel: setMicLevel });
      // The session may have ended while the permission prompt was open.
      if (generation !== generationRef.current || socketRef.current?.readyState !== WebSocket.OPEN) { capture.stop(); return; }
      micRef.current = capture;
      setMicOn(true);
    } catch (error: unknown) {
      report("microphone unavailable", error);
      setMicError(true);
    }
  }

  async function start(options: { voice?: boolean } = {}) {
    teardown();
    const generation = generationRef.current;
    dispatch({ type: "opening" });
    let socket: WebSocket;
    try { socket = await portsRef.current.openSocket(); }
    catch (error: unknown) { report("connection failed", error); if (generation === generationRef.current) dispatch({ type: "closed" }); return; }
    if (generation !== generationRef.current) { socket.close(); return; }
    socketRef.current = socket;
    // The screen is fixed for the session: picking another app takes a new session.
    const screen = portsRef.current.screen;
    setScreenLabel(screen?.label);
    // With no screen of its own, the client may still offer its desktop beside the Browser.
    const desktop = screen ? undefined : portsRef.current.desktop;
    const ownScreen = screen ?? desktop;
    const apps = [...new Set((portsRef.current.appNames?.() ?? []).map((name) => name.trim().slice(0, LIVE_CONTROL_LIMITS.labelMax)).filter(Boolean))].slice(0, LIVE_CONTROL_LIMITS.appsMax);
    const answerScreen = (requestId: string, work: Promise<{ ok: true; reading?: LiveControlClientReading } | { ok: false; code: LiveControlScreenFailure }>) => {
      void work.catch((error: unknown) => { report("screen request failed", error); return { ok: false as const, code: "unavailable" as const }; }).then((result) => {
        if (generation !== generationRef.current) return;
        if (!result.ok) send({ type: "screen.failed", requestId, code: result.code });
        else if (result.reading) send({ type: "screen.reading", requestId, reading: result.reading });
        else send({ type: "screen.result", requestId, ok: true });
      });
    };
    const begin = () => {
      if (generation !== generationRef.current) return;
      send({ type: "start", screen: screen ? "mac" : "matrix_browser", ...(desktop ? { desktop: true } : {}), ...(apps.length ? { apps } : {}) });
      if (!screen) portsRef.current.onSessionStart?.();
      if (options.voice) void startMic();
    };
    socket.onmessage = (event: MessageEvent) => {
      if (generation !== generationRef.current || typeof event.data !== "string" || event.data.length > 256 * 1024) return;
      let json: unknown;
      try { json = JSON.parse(event.data); } catch (error: unknown) { report("unreadable frame", error); return; }
      const parsed = LiveControlServerFrameSchema.safeParse(json);
      if (!parsed.success) return;
      const frame = parsed.data;
      if (frame.type === "shell.action") {
        void Promise.resolve().then(() => portsRef.current.runShellAction?.(frame.kind, frame.target) ?? false)
          .catch((error: unknown) => { report("shell action failed", error); return false; })
          .then((ok) => { if (generation === generationRef.current) send({ type: "shell.result", actionId: frame.actionId, ok }); });
        return;
      }
      if (frame.type === "screen.observe" || frame.type === "screen.execute") {
        if (!ownScreen) send({ type: "screen.failed", requestId: frame.requestId, code: "unavailable" });
        else if (frame.type === "screen.observe") answerScreen(frame.requestId, ownScreen.observe());
        else answerScreen(frame.requestId, ownScreen.execute({ readingId: frame.readingId, command: frame.command, ...(frame.element ? { element: frame.element } : {}) }).then((result) => (result.ok ? { ok: true as const } : result)));
        return;
      }
      dispatch({ type: "frame", frame, now: Date.now() });
      if (frame.type === "ended") teardown();
    };
    socket.onclose = () => {
      if (generation !== generationRef.current) return;
      socketRef.current = null;
      stopMic();
      dispatch({ type: "closed" });
    };
    socket.onerror = () => { report("socket error", new Error("socket")); };
    if (socket.readyState === WebSocket.OPEN) begin();
    else socket.onopen = begin;
  }

  useEffect(() => {
    if (state.status !== "live") return;
    const timer = setInterval(() => { send({ type: "ping" }); }, PING_MS);
    return () => clearInterval(timer);
  }, [state.status]);
  // Leaving the page must not leave a session listening or the microphone on.
  useEffect(() => () => { teardown(); }, []);

  return {
    state, micOn, micLevel, micError, screenLabel,
    micSupported: Boolean(ports.mic?.isSupported()),
    start,
    end() { teardown(); dispatch({ type: "reset" }); },
    sendText(text: string) {
      const trimmed = text.trim().slice(0, LIVE_CONTROL_LIMITS.requestTextMax);
      if (!trimmed || !send({ type: "text", text: trimmed })) return false;
      dispatch({ type: "sent", text: trimmed });
      return true;
    },
    stop() { send({ type: "stop" }); },
    answerReview(allow: boolean) { if (state.review) send({ type: "review.answer", reviewId: state.review.reviewId, allow }); },
    toggleMic() { if (micRef.current) stopMic(); else void startMic(); },
  };
}
export type LiveControlController = ReturnType<typeof useLiveControl>;
