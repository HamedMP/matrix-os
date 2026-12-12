// What a viewer tells herdr-core about its colours (spec 2772 T3), so programs
// asking OSC 10/11/12 see the terminal's real look.
import type { TerminalTheme } from "@matrix-os/contracts/terminal-themes";

export interface HerdrDisplayColors {
  fg: string;
  bg: string;
  cursor: string;
}

export function herdrDisplayColors(theme: TerminalTheme): HerdrDisplayColors {
  return { fg: theme.foreground.toLowerCase(), bg: theme.background.toLowerCase(), cursor: theme.cursor.toLowerCase() };
}
