import { type TerminalFontFamily } from "@/stores/terminal-settings";

const NERD_FONT_FALLBACK = '"Symbols Nerd Font Mono", ui-monospace, SFMono-Regular, Menlo, monospace';

const TERMINAL_FONT_STACKS = {
  "MesloLGS NF": '"MesloLGS NF"',
  "Berkeley Mono": '"Berkeley Mono", "Berkeley Mono Variable", "MesloLGS NF", "JetBrains Mono"',
  "JetBrains Mono": '"JetBrains Mono", "MesloLGS NF"',
  "Fira Code": '"Fira Code", "MesloLGS NF", "JetBrains Mono"',
} satisfies Record<TerminalFontFamily, string>;

export function buildTerminalFontStack(fontFamily: TerminalFontFamily | string, themeMono: string | undefined): string {
  const fallback = themeMono ? `${themeMono}, ${NERD_FONT_FALLBACK}` : NERD_FONT_FALLBACK;
  // An account font (spec 2772 T5) may be any validated family; a missing one falls back.
  const stack = Object.hasOwn(TERMINAL_FONT_STACKS, fontFamily)
    ? TERMINAL_FONT_STACKS[fontFamily as TerminalFontFamily]
    : `"${fontFamily.replace(/["\\]/g, "")}"`;
  return `${stack}, ${fallback}`;
}
