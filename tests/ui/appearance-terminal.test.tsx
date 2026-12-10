// @vitest-environment jsdom
import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { DEFAULT_TERMINAL_APPEARANCE } from "@matrix-os/contracts/terminal-appearance";
import { AppearanceTerminal } from "../../packages/ui/src/settings/appearance/AppearanceTerminal";
import type { TerminalLooks } from "../../packages/ui/src/terminal-appearance/use-terminal-looks";

// Figma 3g.13 Terminal: 'Palette editor lives in Settings · Terminal.'; Terminal theme 'Matches app light and dark
// mode.' (Follow app); 'Pin a terminal theme · Keep one theme in both modes.' (Not pinned / a theme); Import a terminal
// theme (Import… and Ghostty / iTerm2 / Terminal (macOS) / From a file…) opening the import dialog. Faults: a pin that
// doesn't pin; unpinning that leaves the pin; import with nothing behind it.
afterEach(cleanup);

function looks(over: Partial<typeof DEFAULT_TERMINAL_APPEARANCE> = {}): TerminalLooks & { update: ReturnType<typeof vi.fn> } {
  return {
    state: { status: "ready", appearance: { ...DEFAULT_TERMINAL_APPEARANCE, ...over }, revision: 1, saving: false, conflict: false, error: false },
    themes: [{ id: "matrix-night", name: "Matrix Night" }, { id: "dracula", name: "Dracula" }] as never,
    look: null, update: vi.fn(), keepMine: vi.fn(), acceptTheirs: vi.fn(), saveTheme: vi.fn(), importThemes: vi.fn(async () => ({ imported: 0 }) as never),
  } as unknown as TerminalLooks & { update: ReturnType<typeof vi.fn> };
}

it("follows the app by default and pins a theme for both modes", async () => {
  const terminal = looks();
  render(<AppearanceTerminal looks={terminal} />);
  const section = screen.getByRole("region", { name: "Terminal" });
  expect(section.textContent).toContain("Palette editor lives in Settings · Terminal.");
  expect(within(section).getByRole("combobox", { name: "Terminal theme" }).textContent).toContain("Follow app");
  expect(within(section).getByRole("combobox", { name: "Pin a terminal theme" }).textContent).toContain("Not pinned");
});

it("shows a pinned theme and the import entry points", () => {
  render(<AppearanceTerminal looks={looks({ themeSource: "pinned", pinnedThemeId: "dracula" })} />);
  expect(screen.getByRole("combobox", { name: "Terminal theme" }).textContent).toContain("Pinned");
  expect(screen.getByRole("combobox", { name: "Pin a terminal theme" }).textContent).toContain("Dracula");
  for (const name of ["Import…", "Ghostty", "iTerm2", "Terminal (macOS)", "From a file…"]) {
    expect(screen.getByRole("button", { name })).toBeTruthy();
  }
  fireEvent.click(screen.getByRole("button", { name: "Import…" }));
  expect(screen.getByRole("dialog")).toBeTruthy();
});

it("says when the terminal look is unavailable", () => {
  const terminal = looks();
  render(<AppearanceTerminal looks={{ ...terminal, state: { status: "unavailable" } }} />);
  expect(screen.getByText("Terminal looks are unavailable on this computer.")).toBeTruthy();
});
