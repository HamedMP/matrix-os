// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { resolveTabSurface, studioCommands, tabSurfaces, visibleEntries } from "../../../packages/ui/src/studio/index.js";
import { registerChatMemoryStudio } from "../../../desktop/src/renderer/src/features/memory/register-chat-memory-studio.js";

// Fault: ⌘K "Memory" is missing, opens the wrong surface, or shows while studio_v2_chat is off.
it("registers the Memory tab and ⌘K command once, behind studio_v2_chat", () => {
  const host = { openTab: vi.fn(), openSettings: vi.fn() };
  registerChatMemoryStudio(host);
  registerChatMemoryStudio(host);
  const ref = { kind: "builtin" as const, computerId: "local", path: "__memory__" };
  expect(resolveTabSurface(ref)?.id).toBe("builtin:__memory__");
  const command = studioCommands.list().filter((entry) => entry.id === "memory.open");
  expect(command).toHaveLength(1);
  command[0]!.run();
  expect(host.openTab).toHaveBeenCalledWith(ref, { title: "Memory" });
  expect(visibleEntries(command, () => false)).toEqual([]);
  expect(visibleEntries(tabSurfaces.list().filter((entry) => entry.id === "builtin:__memory__"), (flag) => flag === "studio_v2_chat")).toHaveLength(1);
});
