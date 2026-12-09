// Outcome: signing in from signed-out Studio opens the signed-in Studio.
// Fault detected (bugs/visual-electron-signin-lands-in-desktop.md): FirstRunGate sets Studio active before
// the signed-in shell mounts; that shell's prefs load then replaced it with the saved (inactive) value, so the
// user landed in the legacy Desktop.
import { describe, expect, it, vi } from "vitest";

const stored = vi.hoisted(() => ({ value: { version: 1, active: false, lastNonStudioView: "desktop" } as unknown }));
vi.mock("@desktop/renderer/src/lib/operator", () => ({
  invoke: vi.fn(async (channel: string, payload: { key?: string; value?: unknown }) => {
    if (channel === "state:get") return { value: stored.value };
    if (channel === "state:set") stored.value = payload.value;
    return { value: null };
  }),
  onEvent: vi.fn(() => () => {}),
}));

import { useStudioShell } from "@desktop/renderer/src/stores/studio/studio-shell";

describe("Electron Studio prefs load", () => {
  it("a view chosen before the prefs load wins over the saved value, and is saved", async () => {
    useStudioShell.getState().setView("studio");
    await useStudioShell.getState().load();
    expect(useStudioShell.getState()).toMatchObject({ hydrated: true, active: true });
    useStudioShell.getState().flush();
    await Promise.resolve();
    expect(stored.value).toMatchObject({ active: true });
  });
});
