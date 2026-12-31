import type {
  LiveControlCommand, LiveControlElement, LiveControlEndReason, LiveControlErrorCode, LiveControlPhase, LiveControlReviewAction, LiveControlServerFrame,
} from "@matrix-os/contracts/live-control";

export type LiveControlEntryKind = "you" | "matrix" | "action" | "notice";
export interface LiveControlEntry { id: number; kind: LiveControlEntryKind; text: string }
export interface LiveControlReview { reviewId: string; action: LiveControlReviewAction; elementName?: string; expiresAt: number }

export interface LiveControlState {
  status: "off" | "connecting" | "live" | "ended";
  phase: LiveControlPhase | null;
  /** Oldest first; never more than `LIVE_CONTROL_FEED_MAX`. */
  entries: LiveControlEntry[];
  review: LiveControlReview | null;
  ended: LiveControlEndReason | "connection_lost" | null;
  nextId: number;
}

export type LiveControlEvent =
  | { type: "opening" }
  | { type: "frame"; frame: LiveControlServerFrame; now: number }
  | { type: "sent"; text: string }
  | { type: "closed" }
  | { type: "reset" };

export const LIVE_CONTROL_FEED_MAX = 40;
export const INITIAL_LIVE_CONTROL_STATE: LiveControlState = { status: "off", phase: null, entries: [], review: null, ended: null, nextId: 1 };

const quote = (text: string) => `“${text}”`;
const KEY_LABELS: Record<string, string> = { meta: "Cmd", ctrl: "Ctrl", alt: "Option", shift: "Shift", enter: "Enter", escape: "Esc", backspace: "Backspace", arrowup: "Up", arrowdown: "Down", arrowleft: "Left", arrowright: "Right" };
const keyLabel = (key: string) => KEY_LABELS[key] ?? (key.length === 1 ? key.toUpperCase() : key.charAt(0).toUpperCase() + key.slice(1));

/** What one command did, in words an owner can read at a glance. */
export function describeLiveControlCommand(command: LiveControlCommand, element?: LiveControlElement): string {
  const on = element?.name ? ` ${quote(element.name)}` : "";
  switch (command.kind) {
    case "click": return `Click${on || " the control"}`;
    case "type": return `Type ${quote(command.text)}${element?.name ? ` into ${quote(element.name)}` : ""}`;
    case "select": return `Choose ${quote(command.option)}${element?.name ? ` in ${quote(element.name)}` : ""}`;
    case "press": return `Press ${command.keys.map(keyLabel).join("+")}`;
    case "scroll": return `Scroll ${command.direction}`;
    case "open": return `Open ${command.target}`;
    case "focus": return `Switch to ${command.target}`;
    case "tab_new": return command.target ? `Open ${command.target} in a new tab` : "Open a new tab";
    case "tab_switch": return `Switch to tab ${command.tab}`;
    case "tab_close": return command.tab === "all" ? "Close all tabs" : command.tab === "current" ? "Close this tab" : `Close tab ${command.tab}`;
    case "show": return command.surface === "desktop" ? "Look at Matrix" : "Look at the Browser";
    case "wait": return "Wait a moment";
    case "look": return "Look at the screen";
    case "say": return command.text;
    case "done": return command.summary;
    case "point": return `Look at${on || " this"}${command.label ? `: ${command.label}` : ""}`;
    case "circle": return `Look at${on || " this"}`;
    case "clear": return "Cleared the markers";
  }
}

export const LIVE_CONTROL_REVIEW_COPY: Record<LiveControlReviewAction, string> = {
  send: "send this", publish: "publish this", delete: "delete this", pay: "make this payment", sign_out: "sign you out",
};
/** Fixed copy for every code the gateway can send. Nothing from the server is shown verbatim. */
export const LIVE_CONTROL_ERROR_COPY: Record<LiveControlErrorCode, string> = {
  unavailable: "Live Control can't reach the screen right now.",
  busy: "Another agent is using the browser. Stop it there, then try again.",
  screen_changed: "The screen changed, so that step was skipped.",
  refused: "That was refused for safety.",
  review_timeout: "No answer, so nothing was done.",
  rate_limited: "Too many actions at once. Give it a moment.",
  invalid_frame: "Something went wrong. Start Live Control again.",
  internal: "Something went wrong. Try again.",
  owner_page: "The Browser gave this page to you. Finish it there and press Resume agent, or ask for another address.",
};
export const LIVE_CONTROL_END_COPY: Record<LiveControlEndReason | "connection_lost", string> = {
  stopped: "Live Control ended.",
  superseded: "Live Control was started somewhere else.",
  idle: "Live Control ended after a quiet spell.",
  expired: "Live Control reached its time limit.",
  disconnected: "Live Control ended.",
  shutdown: "Your computer is restarting. Start Live Control again in a moment.",
  unavailable: "Live Control is unavailable right now.",
  connection_lost: "The connection was lost.",
};

function add(state: LiveControlState, kind: LiveControlEntryKind, text: string, merge = false): LiveControlState {
  const trimmed = text.trim();
  if (!trimmed) return state;
  const last = state.entries[state.entries.length - 1];
  // The same notice twice in a row tells the owner nothing new.
  if (kind === "notice" && last?.kind === "notice" && last.text === trimmed) return state;
  // Speech arrives in pieces; keep one line per speaker turn.
  if (merge && last?.kind === kind) {
    const joined = `${last.text}${/^[.,!?;:]/.test(trimmed) ? "" : " "}${trimmed}`.slice(0, 600);
    return { ...state, entries: [...state.entries.slice(0, -1), { ...last, text: joined }] };
  }
  const entries = [...state.entries, { id: state.nextId, kind, text: trimmed.slice(0, 600) }].slice(-LIVE_CONTROL_FEED_MAX);
  return { ...state, entries, nextId: state.nextId + 1 };
}

/** Pure state for the Live Control bar. Every transition returns a new object. */
export function reduceLiveControl(state: LiveControlState, event: LiveControlEvent): LiveControlState {
  switch (event.type) {
    case "reset": return INITIAL_LIVE_CONTROL_STATE;
    case "opening": return { ...INITIAL_LIVE_CONTROL_STATE, status: "connecting", phase: "connecting" };
    case "sent": return state.status === "live" ? add(state, "you", event.text) : state;
    case "closed":
      if (state.status === "off" || state.status === "ended") return state;
      return add({ ...state, status: "ended", phase: "ended", review: null, ended: "connection_lost" }, "notice", LIVE_CONTROL_END_COPY.connection_lost);
    case "frame": {
      if (state.status === "off" || state.status === "ended") return state;
      const { frame } = event;
      switch (frame.type) {
        case "ready": return { ...state, status: "live" };
        case "state": return { ...state, phase: frame.phase, review: frame.phase === "reviewing" ? state.review : null };
        case "command": {
          const marker = frame.command.kind === "point" || frame.command.kind === "circle" || frame.command.kind === "clear";
          if (frame.command.kind === "say" || frame.command.kind === "done") return add(state, "matrix", describeLiveControlCommand(frame.command));
          return add(state, marker ? "notice" : "action", describeLiveControlCommand(frame.command, frame.element));
        }
        case "say": return add(state, "matrix", frame.text);
        case "caption": return add(state, frame.role === "owner" ? "you" : "matrix", frame.text, true);
        case "review.request":
          return { ...state, review: { reviewId: frame.reviewId, action: frame.action, ...(frame.element?.name ? { elementName: frame.element.name } : {}), expiresAt: event.now + frame.expiresInMs } };
        case "review.closed": {
          const cleared = state.review?.reviewId === frame.reviewId ? { ...state, review: null } : state;
          return frame.outcome === "allowed" ? cleared : add(cleared, "notice", frame.outcome === "timeout" ? LIVE_CONTROL_ERROR_COPY.review_timeout : "Not done.");
        }
        case "error": return frame.code === "review_timeout" ? state : add(state, "notice", LIVE_CONTROL_ERROR_COPY[frame.code]);
        case "ended": return add({ ...state, status: "ended", phase: "ended", review: null, ended: frame.reason }, "notice", LIVE_CONTROL_END_COPY[frame.reason]);
        default: return state;
      }
    }
  }
}
