export interface TerminalAppearanceTarget {
  element?: HTMLElement;
  rows: number;
  options: {
    theme: unknown;
    minimumContrastRatio: number;
    fontFamily: string;
    fontSize: number;
    cursorBlink: boolean;
    cursorStyle: "block" | "bar" | "underline";
    smoothScrollDuration: number;
    lineHeight?: number;
    scrollback?: number;
    macOptionIsMeta?: boolean;
  };
  refresh: (start: number, end: number) => void;
}

export interface TerminalFitTarget {
  fit: () => void;
}

interface TerminalAppearanceOptions {
  theme: unknown;
  minimumContrastRatio: number;
  fontFamily: string;
  fontSize: number;
  cursorBlink: boolean;
  cursorStyle: "block" | "bar" | "underline";
  smoothScrollDuration: number;
  ligatures: boolean;
  fit?: boolean;
  /** Account look only (spec 2772 T5); absent keeps xterm's current value. */
  lineHeight?: number;
  scrollback?: number;
  macOptionIsMeta?: boolean;
  /** Inner padding in px, set on the xterm element so fit subtracts it. */
  padding?: number;
}

export function applyTerminalAppearance(
  term: TerminalAppearanceTarget,
  fitAddon: TerminalFitTarget,
  options: TerminalAppearanceOptions,
): void {
  term.options.theme = options.theme;
  term.options.minimumContrastRatio = options.minimumContrastRatio;
  term.options.fontFamily = options.fontFamily;
  term.options.fontSize = options.fontSize;
  term.options.cursorBlink = options.cursorBlink;
  term.options.cursorStyle = options.cursorStyle;
  term.options.smoothScrollDuration = options.smoothScrollDuration;
  if (options.lineHeight !== undefined) term.options.lineHeight = options.lineHeight;
  if (options.scrollback !== undefined) term.options.scrollback = options.scrollback;
  if (options.macOptionIsMeta !== undefined) term.options.macOptionIsMeta = options.macOptionIsMeta;
  if (term.element) {
    term.element.style.fontVariantLigatures = options.ligatures ? "normal" : "none";
    if (options.padding !== undefined) term.element.style.padding = `${options.padding}px`;
  }
  if (options.fit !== false) {
    fitAddon.fit();
  }
  if (term.rows > 0) {
    term.refresh(0, term.rows - 1);
  }
}
