import { describe, expect, it } from "vitest";
import { formatShortcut } from "../../packages/ui/src/studio/primitives/primitive-model";

// Hamed 2026-12-13: the ⌘K palette showed "CmdT" for New terminal. Electron's effective bindings use
// accelerator names (Cmd, CmdOrCtrl, Command, Option); every Kbd must render them as symbols.
describe("formatShortcut", () => {
  it.each(["Cmd+T", "CmdOrCtrl+T", "CommandOrControl+T", "Command+T", "Mod+T"])("renders %s as ⌘T on macOS", (shortcut) => {
    expect(formatShortcut(shortcut, true)).toBe("⌘T");
  });

  it("renders accelerator names with the platform's words elsewhere", () => {
    expect(formatShortcut("CmdOrCtrl+Shift+T", false)).toBe("Ctrl+Shift+T");
    expect(formatShortcut("Opt+Cmd+N", true)).toBe("⌥⌘N");
  });
});
