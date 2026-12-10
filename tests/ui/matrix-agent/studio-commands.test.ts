import { describe, expect, it } from "vitest";
import { matrixAgentStudioCommands } from "../../../packages/ui/src/matrix-agent/studio-commands";
import { matrixAgentStore } from "../../../packages/ui/src/matrix-agent/matrix-agent-store";
import { studioCommands } from "../../../packages/ui/src/studio/registry/registries";

describe("WS-14 Studio commands", () => {
  it("puts open, dock and talk in ⌘K behind the voice flag, with unique ids", () => {
    const commands = matrixAgentStudioCommands("mac");
    expect(commands.map((command) => command.title)).toEqual(["Open Matrix agent", "Dock Matrix agent in the side panel", "Talk to Matrix"]);
    expect(commands.every((command) => command.flag === "studio_v2_voice")).toBe(true);
    expect(commands.map((command) => command.shortcut)).toEqual(["⌘J", "⌘⌥J", "⌘⇧Space"]);
    expect(matrixAgentStudioCommands("other").map((command) => command.shortcut)).toEqual(["Ctrl+J", "Ctrl+Alt+J", "Ctrl+Shift+Space"]);
    const unregister = commands.map((command) => studioCommands.register(command));
    try {
      expect(() => studioCommands.register(commands[0]!)).toThrow();
    } finally { for (const off of unregister) off(); }
  });

  it("opens the overlay and docks the same agent in the side panel", () => {
    const [open, dock] = matrixAgentStudioCommands("mac");
    matrixAgentStore.close();
    open!.run();
    expect(matrixAgentStore.getSnapshot()).toMatchObject({ open: true });
    dock!.run();
    expect(matrixAgentStore.getSnapshot()).toMatchObject({ open: true, surface: "panel" });
    matrixAgentStore.close();
    matrixAgentStore.setSurface("overlay");
  });
});
