import { afterEach, describe, expect, it, vi } from "vitest";
import { railItems, studioCommands } from "../../../packages/ui/src/studio/registry/registries.js";
import { registerBrainStudio } from "../../../packages/ui/src/brain/studio-registration.js";

describe("Brain Studio registration", () => {
  afterEach(() => { railItems.clear(); studioCommands.clear(); });

  it("takes the brain rail slot after rabbits and adds flagged commands, and removes them all", () => {
    const openBrain = vi.fn();
    const openCapture = vi.fn();
    const remove = registerBrainStudio({ openBrain, openCapture });
    railItems.register({ id: "rabbits", label: "Rabbits", icon: (() => null) as never });
    railItems.register({ id: "apps", label: "Apps", icon: (() => null) as never });
    expect(railItems.list().map((item) => item.id)).toEqual(["rabbits", "brain", "apps"]);
    expect(railItems.get("brain")?.flag).toBe("studio_v2_brain");
    railItems.get("brain")?.onSelect?.();
    expect(openBrain).toHaveBeenCalledOnce();
    expect(studioCommands.get("brain.capture")).toMatchObject({ shortcut: "⌘⇧C", flag: "studio_v2_brain" });
    remove();
    expect(railItems.get("brain")).toBeUndefined();
    expect(studioCommands.list()).toEqual([]);
  });

  it("omits the capture command when the host has no overlay", () => {
    registerBrainStudio({ openBrain: vi.fn() });
    expect(studioCommands.list().map((command) => command.id)).toEqual(["brain.open"]);
  });
});
