import type { Terminal } from "@xterm/xterm";

type Key = Pick<KeyboardEvent, "key" | "code" | "shiftKey" | "altKey" | "ctrlKey" | "repeat" | "type">;
type Param = number | number[] | undefined;
const scalar = (param: Param) => (typeof param === "number" ? param : 0);
const special: Record<string, number> = { Enter: 13, Tab: 9, Backspace: 127, Escape: 27 };
const modifiers: Record<string, number> = {
  ShiftLeft: 57441,
  ControlLeft: 57442,
  AltLeft: 57443,
  ShiftRight: 57447,
  ControlRight: 57448,
  AltRight: 57449,
};
const navigation: Record<string, string> = {
  ArrowUp: "1A",
  ArrowDown: "1B",
  ArrowRight: "1C",
  ArrowLeft: "1D",
  Home: "1H",
  End: "1F",
  Insert: "2~",
  Delete: "3~",
  PageUp: "5~",
  PageDown: "6~",
  F1: "1P",
  F2: "1Q",
  F3: "13~",
  F4: "1S",
  F5: "15~",
  F6: "17~",
  F7: "18~",
  F8: "19~",
  F9: "20~",
  F10: "21~",
  F11: "23~",
  F12: "24~",
};
const unshifted = new Map([...'~!@#$%^&*()_+{}|:"<>?'].map((char, index) => [char, "`1234567890-=[]\\;',./"[index]]));
const plainKey = (event: Key) => {
  if (event.altKey && /^Key[A-Z]$/.test(event.code)) return event.code.slice(3).toLowerCase();
  const key = event.key.toLowerCase();
  return event.shiftKey ? (unshifted.get(key) ?? key) : key;
};

export const encodeKey = (event: Key, flags: number, modify: number) => {
  if (event.type !== "keydown" && event.type !== "keyup") return;
  const release = event.type === "keyup";
  const report = Boolean(flags & 2);
  if (release && !report) return;
  const all = Boolean(flags & 8);
  const disambiguate = Boolean(flags & 1);
  const modified = event.altKey || event.ctrlKey;
  const mask = 1 + Number(event.shiftKey) + 2 * Number(event.altKey) + 4 * Number(event.ctrlKey);
  const suffix = report && (release || event.repeat) ? (release ? ":3" : ":2") : "";
  const mods = mask + suffix;
  const nav = navigation[event.key];
  if (nav) {
    if (!flags || (!suffix && mask === 1)) return;
    return "\x1b[" + nav.slice(0, -1) + ";" + mods + nav.slice(-1);
  }
  const action = special[event.key];
  const modifier = modifiers[event.code];
  const text = [...event.key].length === 1;
  if (!action && !text && !(modifier && all)) return;
  const base = plainKey(event);
  const code = action ?? modifier ?? base.codePointAt(0);
  if (!code) return;
  if (!flags) {
    if (!modify || mask === 1 || (!action && !modified)) return;
    if (modify === 1 && !action && (event.altKey || /^[a-z]$/.test(base))) return;
    return "\x1b[27;" + mask + ";" + (action ?? (event.shiftKey ? event.key.codePointAt(0) : code)) + "~";
  }
  if (!all) {
    if (action && mask === 1 && action !== 27) return;
    if (!action && !modified) return;
    if (!disambiguate && !report) return;
  }
  const shifted = flags & 4 && text && event.shiftKey && event.key !== base ? ":" + event.key.codePointAt(0) : "";
  const layout =
    flags & 4 && text && /^Key[A-Z]$/.test(event.code) && event.code.slice(3).toLowerCase() !== base
      ? (shifted ? "" : ":") + ":" + event.code.toLowerCase().codePointAt(3)
      : "";
  const associated = all && flags & 16 && text && !modified && !release ? ";" + event.key.codePointAt(0) : "";
  return (
    "\x1b[" + code + shifted + layout + (mask === 1 && !suffix && !associated ? "" : ";" + mods) + associated + "u"
  );
};

export class KeyboardMode {
  flags = 0;
  modify = 0;
  private stack: number[] = [];
  change(prefix: string, params: Param[]) {
    const n = scalar(params[0]);
    if (prefix === ">") {
      if (this.stack.length >= 16) this.stack.shift();
      this.stack.push(this.flags);
      this.flags = n & 31;
    } else if (prefix === "<") {
      const count = Math.max(1, n);
      this.flags = this.stack.at(-count) ?? 0;
      this.stack.length = Math.max(0, this.stack.length - count);
    } else {
      const mode = scalar(params[1]);
      if (mode === 2) this.flags |= n & 31;
      else if (mode === 3) this.flags &= ~n;
      else this.flags = n & 31;
    }
  }
}

export const terminalKeyboard = (term: Terminal, shortcut: (event: KeyboardEvent) => boolean) => {
  let normal = new KeyboardMode(),
    alternate = new KeyboardMode();
  const current = () => (term.buffer.active.type === "normal" ? normal : alternate);
  const reset = () => {
    normal = new KeyboardMode();
    alternate = new KeyboardMode();
    return false;
  };
  const parser = term.parser;
  for (const prefix of [">", "<", "="])
    parser.registerCsiHandler({ prefix, final: "u" }, (params) => {
      current().change(prefix, params);
      return true;
    });
  // The engine answers terminal queries, including CSI ? u, once per PTY.
  parser.registerCsiHandler({ prefix: ">", final: "m" }, (params) => {
    const resource = scalar(params[0]);
    if (resource === 4 || !resource) current().modify = resource ? Math.min(2, scalar(params[1])) : 0;
    return true;
  });
  parser.registerCsiHandler({ prefix: ">", final: "n" }, (params) => {
    if (scalar(params[0]) === 4) current().modify = 0;
    return true;
  });
  parser.registerEscHandler({ final: "c" }, reset);
  parser.registerCsiHandler({ intermediates: "!", final: "p" }, reset);
  term.attachCustomKeyEventHandler((event) => {
    if (event.isComposing || event.keyCode === 229 || event.key === "Dead" || event.getModifierState("AltGraph"))
      return true;
    if (shortcut(event)) return false;
    const mode = current();
    if (!mode.flags && !mode.modify) return true;
    const sequence = encodeKey(event, mode.flags, mode.modify);
    if (!sequence) return true;
    event.preventDefault();
    term.input(sequence, true);
    return false;
  });
  return reset;
};
