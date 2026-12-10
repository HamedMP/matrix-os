import { DEFAULT_TERMINAL_APPEARANCE } from "@matrix-os/contracts/terminal-appearance";
import { describe, expect, it } from "vitest";
import { chosenXtermTheme, isDefaultLook } from "./appearance";

describe("terminal look a pane uses", () => {
  it("keeps the Figma term tokens for the default look", () => {
    expect(isDefaultLook(DEFAULT_TERMINAL_APPEARANCE)).toBe(true);
    expect(chosenXtermTheme("dark", DEFAULT_TERMINAL_APPEARANCE, [])).toBeNull();
  });

  it("uses the chosen look for the app's mode, or the pinned one in both", () => {
    const paper = { ...DEFAULT_TERMINAL_APPEARANCE, lightThemeId: "paper" };
    expect(isDefaultLook(paper)).toBe(false);
    const light = chosenXtermTheme("light", paper, []);
    const dark = chosenXtermTheme("dark", paper, []);
    expect(light?.background).toBeTruthy();
    expect(dark?.background).not.toBe(light?.background);

    const pinned = { ...DEFAULT_TERMINAL_APPEARANCE, themeSource: "pinned" as const, pinnedThemeId: "midnight" };
    expect(chosenXtermTheme("light", pinned, [])).toEqual(chosenXtermTheme("dark", pinned, []));
  });

  it("falls back to the default look when a chosen id no longer exists", () => {
    const gone = { ...DEFAULT_TERMINAL_APPEARANCE, themeSource: "pinned" as const, pinnedThemeId: "deleted-theme" };
    expect(chosenXtermTheme("dark", gone, [])?.background).toBeTruthy();
  });
});
