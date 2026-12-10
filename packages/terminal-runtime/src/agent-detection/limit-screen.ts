/**
 * Account-limit screens of terminal agents (spec 2772 limit producer, spec 2792 LC-19).
 *
 * Claude Code prints "You've hit your weekly limit · resets Dec 15, 2am (Europe/Berlin)"
 * and Codex prints "You’ve hit your usage limit. … or try again at 3:42 PM." as the
 * agent's last message. Screen text only suggests a limit: it cannot attest the
 * account, model or conversation, so the pool treats it as an observation.
 */

export interface AgentLimitObservation {
  agent: "claude" | "codex";
  window: "5h" | "week" | "unknown";
  /** ISO time the agent says the limit resets; null when it can't be read. */
  resetsAt: string | null;
  /** The limit message as shown, wrapped lines joined. */
  line: string;
}

/** The limit must be the agent's latest message: within this many non-blank bottom lines. */
const BOTTOM_LINES = 12;
const MAX_LINE_CHARS = 400;
const LIMIT_START = /^You['’]ve hit your\b/;
const MARKER = /^[\s⎿■•●│▌>]+/;
const CHROME = /^[╭╰│▌╮╯─]|^\? for shortcuts|^⏎/;
const SHELL_PROMPT = /[$#%]\s*$/;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const CLAUDE_RESET = /resets\s+(?:([A-Z][a-z]{2})\s+(\d{1,2}),\s*)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)\s*\(([^)\s]{1,64})\)/i;
const CODEX_RESET = /try again at\s+(?:([A-Z][a-z]{2})\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(?:(\d{4}),?\s+)?(?:at\s+)?)?(\d{1,2}):(\d{2})\s*(AM|PM)/i;

function agentKind(agent: string | null): AgentLimitObservation["agent"] | null {
  if (agent === "claude" || agent === "claude-code") return "claude";
  if (agent === "codex") return "codex";
  return null;
}

/** The limit message block, or null when the bottom of the screen shows none. */
function limitBlock(screen: string): string | null {
  const bottom = screen.split("\n").filter((line) => line.trim() !== "").slice(-BOTTOM_LINES);
  const raw = screen.split("\n").slice(-200);
  const startInBottom = bottom.findIndex((line) => LIMIT_START.test(line.replace(MARKER, "")));
  if (startInBottom < 0) return null;
  // Walk the raw lines so a blank line ends the message.
  const target = bottom[startInBottom];
  const start = raw.lastIndexOf(target!);
  const parts: string[] = [];
  let index = start;
  for (; index < raw.length; index += 1) {
    const line = raw[index]!.replace(MARKER, "").trim();
    if (line === "" || CHROME.test(raw[index]!.trim())) break;
    if (index > start && SHELL_PROMPT.test(line)) return null;
    parts.push(line);
  }
  // A shell prompt after the message means the agent is gone; the text is just output.
  if (raw.slice(index).some((line) => SHELL_PROMPT.test(line.trim()) && !CHROME.test(line.trim()))) return null;
  return parts.join(" ").slice(0, MAX_LINE_CHARS);
}

function windowOf(label: string): AgentLimitObservation["window"] {
  if (/5-hour|session/i.test(label)) return "5h";
  if (/week/i.test(label)) return "week";
  return "unknown";
}

function zoneParts(ms: number, timeZone: string): { year: number; month: number; day: number; offsetMs: number } {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", second: "numeric",
  }).formatToParts(ms).map((part) => [part.type, part.value]));
  const wall = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute), Number(parts.second));
  return { year: Number(parts.year), month: Number(parts.month) - 1, day: Number(parts.day), offsetMs: wall - Math.floor(ms / 1000) * 1000 };
}

/** The UTC instant of a wall-clock time in a zone. */
function zonedToUtc(year: number, month: number, day: number, hour: number, minute: number, timeZone: string): number {
  const wall = Date.UTC(year, month, day, hour, minute);
  let guess = wall;
  for (let pass = 0; pass < 2; pass += 1) guess = wall - zoneParts(guess, timeZone).offsetMs;
  return guess;
}

function resolveReset(input: {
  month?: string; day?: string; year?: string; hour: string; minute?: string; meridiem: string; timeZone: string; nowMs: number;
}): string | null {
  try {
    let hour = Number(input.hour) % 12;
    if (input.meridiem.toLowerCase() === "pm") hour += 12;
    const minute = Number(input.minute ?? "0");
    if (hour > 23 || minute > 59) return null;
    const today = zoneParts(input.nowMs, input.timeZone);
    if (input.month) {
      const month = MONTHS.indexOf(input.month.slice(0, 1).toUpperCase() + input.month.slice(1, 3).toLowerCase());
      const day = Number(input.day);
      if (month < 0 || day < 1 || day > 31) return null;
      let year = input.year ? Number(input.year) : today.year;
      let at = zonedToUtc(year, month, day, hour, minute, input.timeZone);
      // "Dec 15" without a year that lies well in the past means next year.
      if (!input.year && at < input.nowMs - 24 * 3600_000) at = zonedToUtc(++year, month, day, hour, minute, input.timeZone);
      return new Date(at).toISOString();
    }
    let at = zonedToUtc(today.year, today.month, today.day, hour, minute, input.timeZone);
    if (at <= input.nowMs) at = zonedToUtc(today.year, today.month, today.day + 1, hour, minute, input.timeZone);
    return new Date(at).toISOString();
  } catch (error: unknown) {
    // An unknown zone name throws RangeError: the limit stands, its reset is unknown.
    if (error instanceof RangeError) return null;
    throw error;
  }
}

/** The account limit the agent's last message reports, or null. Pure; bounded input. */
export function detectAgentLimit(screen: string, options: {
  agent: string | null;
  nowMs: number;
  /** The machine's zone, for Codex's local retry time. Default: this process's zone. */
  timeZone?: string;
}): AgentLimitObservation | null {
  const agent = agentKind(options.agent);
  if (!agent) return null;
  const line = limitBlock(screen.slice(-16 * 1024));
  if (!line) return null;
  if (agent === "claude") {
    const label = /^You['’]ve hit your\b(.*?)\blimit\b/.exec(line)?.[1]?.trim() ?? "";
    const reset = CLAUDE_RESET.exec(line);
    return {
      agent, window: windowOf(label), line,
      resetsAt: reset ? resolveReset({
        month: reset[1], day: reset[2], hour: reset[3]!, minute: reset[4], meridiem: reset[5]!, timeZone: reset[6]!, nowMs: options.nowMs,
      }) : null,
    };
  }
  if (!/^You['’]ve hit your usage limit\b/.test(line)) return null;
  const reset = CODEX_RESET.exec(line);
  const timeZone = options.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  return {
    agent, window: "unknown", line,
    resetsAt: reset ? resolveReset({
      month: reset[1], day: reset[2], year: reset[3], hour: reset[4]!, minute: reset[5], meridiem: reset[6]!, timeZone, nowMs: options.nowMs,
    }) : null,
  };
}
