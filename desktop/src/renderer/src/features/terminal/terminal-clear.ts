/** Asks the terminal view showing this session to clear its scrollback (pane menu › Clear scrollback). */
export const TERMINAL_CLEAR_SCROLLBACK = "matrix:terminal-clear-scrollback";

export function clearTerminalScrollback(sessionName: string): void {
  window.dispatchEvent(new CustomEvent<string>(TERMINAL_CLEAR_SCROLLBACK, { detail: sessionName }));
}
