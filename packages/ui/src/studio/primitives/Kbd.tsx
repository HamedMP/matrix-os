import { formatShortcut } from "./primitive-model.js";

export interface KbdProps {
  /** A shortcut such as "Mod+K", or literal text when `raw`. */
  shortcut: string;
  raw?: boolean;
  mac?: boolean;
}

/** Figma Kbd `3030:59`: 18 px, hairline, muted. */
export function Kbd({ shortcut, raw, mac }: KbdProps) {
  return <kbd className="st-kbd">{raw ? shortcut : formatShortcut(shortcut, mac)}</kbd>;
}
