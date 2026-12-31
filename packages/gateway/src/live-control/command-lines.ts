import {
  LIVE_CONTROL_LIMITS, LIVE_CONTROL_MODIFIER_KEYS, LIVE_CONTROL_NAMED_KEYS, LiveControlCommandSchema, type LiveControlCommand,
} from "@matrix-os/contracts/live-control";

/**
 * Splits streamed planner text into finished lines. A line is released when its
 * newline arrives so it can run at once. The buffer is bounded: an over-long
 * line is cut to one character past the limit, which the parser then rejects.
 */
export function createCommandLineStream() {
  const cap = LIVE_CONTROL_LIMITS.lineMax + 1;
  let buffer = "";
  const finish = (lines: string[]) => {
    const line = buffer.trim();
    buffer = "";
    if (line) lines.push(line);
  };
  return {
    push(text: string): string[] {
      const lines: string[] = [];
      let start = 0;
      for (;;) {
        const newline = text.indexOf("\n", start);
        const piece = newline < 0 ? text.slice(start) : text.slice(start, newline);
        if (buffer.length < cap) buffer += piece.slice(0, cap - buffer.length);
        if (newline < 0) return lines;
        finish(lines);
        start = newline + 1;
      }
    },
    end(): string[] {
      const lines: string[] = [];
      finish(lines);
      return lines;
    },
  };
}

const KEY_ALIASES: Record<string, string> = {
  cmd: "meta", command: "meta", super: "meta", win: "meta", control: "ctrl", option: "alt", opt: "alt",
  return: "enter", esc: "escape", del: "delete", up: "arrowup", down: "arrowdown", left: "arrowleft", right: "arrowright",
};
const MODIFIERS = new Set<string>(LIVE_CONTROL_MODIFIER_KEYS);
const NAMED_KEYS = new Set<string>(LIVE_CONTROL_NAMED_KEYS);

/** `cmd+shift+T` becomes `["meta", "shift", "t"]`: distinct modifiers, then exactly one key. */
export function parseKeyChord(text: string): string[] | null {
  const parts = text.split("+").map((part) => part.trim().toLowerCase()).map((part) => KEY_ALIASES[part] ?? part);
  if (parts.length < 1 || parts.length > LIVE_CONTROL_LIMITS.chordKeysMax) return null;
  const key = parts[parts.length - 1]!;
  const modifiers = parts.slice(0, -1);
  if (MODIFIERS.has(key) || !(NAMED_KEYS.has(key) || /^[a-z0-9]$/.test(key))) return null;
  if (modifiers.some((modifier) => !MODIFIERS.has(modifier)) || new Set(modifiers).size !== modifiers.length) return null;
  return [...modifiers, key];
}

const QUOTED = String.raw`"((?:[^"\\]|\\.)*)"`;
const unquote = (text: string) => text.replace(/\\(.)/g, "$1");
const ELEMENT = String.raw`#(\d{1,3})`;
const rule = (source: string) => new RegExp(`^${source}$`, "i");

const RULES: Array<[RegExp, (match: RegExpExecArray) => unknown]> = [
  [rule(String.raw`click\s+${ELEMENT}`), (m) => ({ kind: "click", element: Number(m[1]) })],
  [rule(String.raw`type\s+${ELEMENT}\s+${QUOTED}`), (m) => ({ kind: "type", element: Number(m[1]), text: unquote(m[2]!) })],
  [rule(String.raw`type\s+${QUOTED}`), (m) => ({ kind: "type", text: unquote(m[1]!) })],
  [rule(String.raw`select\s+${ELEMENT}\s+${QUOTED}`), (m) => ({ kind: "select", element: Number(m[1]), option: unquote(m[2]!) })],
  [rule(String.raw`press\s+(\S+)`), (m) => { const keys = parseKeyChord(m[1]!); return keys && { kind: "press", keys }; }],
  [rule(String.raw`scroll\s+(up|down)(?:\s+(\d{1,3}))?`), (m) => ({ kind: "scroll", direction: m[1]!.toLowerCase(), steps: m[2] === undefined ? 3 : Number(m[2]) })],
  [rule(String.raw`open\s+${QUOTED}`), (m) => ({ kind: "open", target: unquote(m[1]!) })],
  [rule(String.raw`focus\s+${QUOTED}`), (m) => ({ kind: "focus", target: unquote(m[1]!) })],
  [rule(String.raw`new\s+tab(?:\s+${QUOTED})?`), (m) => ({ kind: "tab_new", ...(m[1] === undefined ? {} : { target: unquote(m[1]) }) })],
  [rule(String.raw`tab\s+(\d{1,3})`), (m) => ({ kind: "tab_switch", tab: Number(m[1]) })],
  [rule(String.raw`close\s+all\s+tabs`), () => ({ kind: "tab_close", tab: "all" })],
  [rule(String.raw`close\s+tab(?:\s+(\d{1,3}))?`), (m) => ({ kind: "tab_close", tab: m[1] === undefined ? "current" : Number(m[1]) })],
  [rule(String.raw`show\s+(page|desktop)`), (m) => ({ kind: "show", surface: m[1]!.toLowerCase() })],
  [rule(String.raw`wait\s+(\d{1,5})`), (m) => ({ kind: "wait", ms: Number(m[1]) })],
  [rule("look"), () => ({ kind: "look" })],
  [rule(String.raw`say\s+${QUOTED}`), (m) => ({ kind: "say", text: unquote(m[1]!) })],
  [rule(String.raw`done\s+${QUOTED}`), (m) => ({ kind: "done", summary: unquote(m[1]!) })],
  [rule(String.raw`point\s+${ELEMENT}(?:\s+${QUOTED})?`), (m) => ({ kind: "point", element: Number(m[1]), ...(m[2] === undefined ? {} : { label: unquote(m[2]) }) })],
  [rule(String.raw`circle\s+${ELEMENT}`), (m) => ({ kind: "circle", element: Number(m[1]) })],
  [rule("clear"), () => ({ kind: "clear" })],
];

/**
 * One planner line to one command, or null. The whole line must be a command:
 * prose, markdown and anything trailing a command are rejected, and the result
 * always satisfies the shared contract.
 */
export function parseCommandLine(line: string): LiveControlCommand | null {
  const text = line.trim();
  if (!text || text.length > LIVE_CONTROL_LIMITS.lineMax) return null;
  for (const [pattern, build] of RULES) {
    const match = pattern.exec(text);
    if (!match) continue;
    const parsed = LiveControlCommandSchema.safeParse(build(match));
    return parsed.success ? parsed.data : null;
  }
  return null;
}
