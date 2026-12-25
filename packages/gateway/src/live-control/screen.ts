import type { LiveControlClientFrame, LiveControlCommand, LiveControlElement } from "@matrix-os/contracts/live-control";

/** One reading of a screen: what is on it and the controls that can be acted on. */
export interface ScreenReading {
  id: string;
  title?: string;
  url?: string;
  /** Visible text, already bounded by the adapter. Untrusted. */
  text?: string;
  /** Base64 JPEG of the screen, when one was asked for and could be taken. */
  frame?: string;
  elements: LiveControlElement[];
}

export type ScreenCommand = Extract<LiveControlCommand, { kind: "click" | "type" | "select" | "press" | "scroll" | "open" }>;

export class LiveScreenError extends Error {
  constructor(readonly code: "busy" | "screen_changed" | "unavailable" | "unsupported") {
    super(`Live Control screen: ${code}`);
    this.name = "LiveScreenError";
  }
}

/**
 * What a session acts on. An adapter reads the screen and runs one command on
 * the reading it is given; it never decides what to do or whether it is safe.
 */
export interface LiveScreen {
  /** `frame` asks for a picture too; a reading is still returned when none can be taken. */
  observe(signal: AbortSignal, options?: { frame?: boolean }): Promise<ScreenReading>;
  /** `element` is the freshly resolved control from the reading named by `readingId`. */
  execute(command: ScreenCommand, target: { readingId: string; element?: LiveControlElement }, signal: AbortSignal): Promise<void>;
  /** `paused` while the owner has taken the screen back. */
  phase(): "ready" | "paused";
  /** For a screen the client runs: the client's answers to reads and commands. */
  receive?(frame: LiveControlClientFrame): void;
  close(): Promise<void>;
}
