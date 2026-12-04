import { errorCode } from "./copy";
import type { CloseReason, ErrorCode, GridSize, MatrixTerminal, SendFrame, Stream, TerminalFrame, TerminalRef } from "./matrix-os";
import { splitInput } from "./split-input";

export type SessionState =
  | { status: "connecting" }
  | { status: "open"; role: "writer" | "observer"; notice?: ErrorCode | "paste_too_large" }
  | { status: "refused"; code: ErrorCode }
  | { status: "closed"; reason: CloseReason; exitCode?: number | null };

/** The emulator is the only place terminal output goes. It is untrusted text: never log, store or render it. */
export interface Screen {
  write(data: string): void;
  /** Applies after everything written before it. */
  resize(size: GridSize): void;
}

const FULL_RESET = "\u001bc";

/** One terminal tab, through as many attachments as the owner asks for. */
export function createSession({ terminal, ref, screen, size, onState }: {
  terminal: MatrixTerminal;
  ref: TerminalRef;
  screen: Screen;
  size(): GridSize;
  onState(state: SessionState): void;
}) {
  /** Only the newest attachment may touch the screen or the state. */
  let attempt = 0;
  let stream: Stream<SendFrame> | null = null;
  /** The output sequence to continue from. Kept across attachments. */
  let nextSeq = 0;
  /** The last size this attachment asked for. */
  let asked = "";
  let exitCode: number | null | undefined;
  /** This attachment had its first `attached`. The gateway decides who has the input after it. */
  let attached = false;
  let state: SessionState = { status: "connecting" };

  function change(next: SessionState): void {
    state = next;
    onState(next);
  }

  function receive(frame: TerminalFrame): void {
    switch (frame.type) {
      case "attached": {
        const first = !attached;
        attached = true;
        screen.resize(frame.canonicalSize);
        // The first one only says that the app has no input yet. Leaving now could still take it.
        if (first && frame.ownership === "observer") break;
        change({ status: "open", role: frame.ownership === "observer" ? "observer" : "writer" });
        // The pane may have changed since the attach was sent, for example during the approval prompt.
        asked = "";
        askForSize();
        break;
      }
      case "snapshot":
        // A snapshot is the whole screen, also when resuming. The reset goes through the same queue as output.
        screen.resize(frame.canonicalSize);
        screen.write(FULL_RESET + frame.ansi);
        nextSeq = Math.max(nextSeq, frame.seq + 1);
        break;
      case "output":
        screen.write(frame.data);
        nextSeq = Math.max(nextSeq, frame.seq + 1);
        break;
      case "canonical-size":
        screen.resize(frame.canonicalSize);
        break;
      case "lease-revoked":
        change({ status: "open", role: "observer" });
        break;
      case "exit":
        exitCode = frame.exitCode;
        break;
      case "error":
        if (state.status !== "open") break;
        // `busy` can mean that another window has the input, but only `lease-revoked` says so.
        change({ ...state, notice: frame.code });
        break;
      // `replay-end` carries the cursor the gateway settled on; the other replay frames need no action.
      case "replay-end":
        nextSeq = Math.max(nextSeq, frame.nextSeq);
        break;
    }
  }

  function send(frame: SendFrame): void {
    try { stream?.send(frame); }
    catch (error: unknown) {
      const code = errorCode(error);
      console.warn("[terminal-lite] send failed", code);
      if (state.status === "open") change({ ...state, notice: code });
    }
  }

  function release(): void {
    const open = stream;
    stream = null;
    open?.close();
  }

  const writing = () => state.status === "open" && state.role === "writer";

  function askForSize(): void {
    if (!writing()) return;
    const next = size();
    const key = `${next.cols}x${next.rows}`;
    if (key === asked) return;
    asked = key;
    send({ type: "resize", size: next });
  }

  return {
    /** Attaches, or attaches again to resume or take over. `control` takes the input from any other window. */
    async connect(): Promise<void> {
      const mine = ++attempt;
      let ended = false;
      release();
      exitCode = undefined;
      attached = false;
      change({ status: "connecting" });
      try {
        const opened = await terminal.tab.attach(
          { ref, mode: "control", ...size(), ...(nextSeq > 0 ? { fromSeq: nextSeq } : {}) },
          {
            onEvent(frame) { if (mine === attempt) receive(frame); },
            onClose(reason) {
              ended = true;
              if (mine !== attempt) return;
              stream = null;
              change({ status: "closed", reason, ...(exitCode === undefined ? {} : { exitCode }) });
            },
          },
        );
        // The app may have unmounted while Matrix asked for approval.
        if (mine !== attempt) opened.close();
        else if (!ended) stream = opened;
      } catch (error: unknown) {
        const code = errorCode(error);
        console.warn("[terminal-lite] attach refused", code);
        if (mine === attempt) change({ status: "refused", code });
      }
    },
    input(text: string): void {
      if (!writing()) return;
      const parts = splitInput(text);
      if (!parts) {
        change({ status: "open", role: "writer", notice: "paste_too_large" });
        return;
      }
      // A refusal stays until the owner attaches again: more typing would only hide the way out.
      if (state.status === "open" && state.notice && state.notice !== "busy") change({ status: "open", role: "writer" });
      for (const data of parts) send({ type: "input", data });
    },
    /** Mouse reports that are not valid text. */
    binary(data: string): void {
      if (writing()) send({ type: "binary", dataBase64: btoa(data) });
    },
    /** The pane changed. Only the writer asks for its size. */
    resize: askForSize,
    /** Detaches. The terminal itself keeps running. */
    dispose(): void {
      attempt++;
      release();
    },
  };
}
export type Session = ReturnType<typeof createSession>;
