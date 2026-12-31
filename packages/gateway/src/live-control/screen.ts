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
  /** The Browser's tabs, on a reading meant for the model. `url` is empty for a page that did not load. */
  tabs?: Array<{ number: number; url: string; current: boolean }>;
  /** Which of a two-part screen this reading shows. */
  surface?: LiveSurface;
  /** Names of the buttons closest to the cursor, where the screen can tell. Enter is judged by these alone. */
  near?: string[];
  /** The screen holds nothing that can be read, such as a browser error page. */
  unreadable?: true;
  /** The owner has this page: the Browser handed it to them, or they took the Browser. Always with `unreadable`. */
  owner?: true;
}

/** The page in the Matrix Browser, or the Matrix desktop around it. */
export type LiveSurface = "page" | "desktop";

export type ScreenCommand = Extract<LiveControlCommand, { kind: "click" | "type" | "select" | "press" | "scroll" | "open" | "tab_new" | "tab_switch" | "tab_close" }>;

export class LiveScreenError extends Error {
  constructor(readonly code: "busy" | "screen_changed" | "unavailable" | "unsupported" | "load_failed" | "bad_address" | "no_tab" | "owner_page") {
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
  /** For a screen with two parts: which one the next reading shows. Returns whether that changed anything. */
  show?(surface: LiveSurface): boolean;
  /** For a screen the client runs: the client's answers to reads and commands. */
  receive?(frame: LiveControlClientFrame): void;
  close(): Promise<void>;
}
