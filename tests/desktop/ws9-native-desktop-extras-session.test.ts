// @vitest-environment jsdom
import { renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useNativeDesktopExtras } from "../../desktop/src/renderer/src/features/desktop-shell/use-native-desktop-extras";

/**
 * Codex r3 P0: Electron's Desktop extras requests had no request session, so a write queued
 * before a computer switch could leave with the next computer's credential. Each request now
 * carries the computer and sign-in it was built for; the main process cancels stale ones.
 */
describe("Electron Desktop extras are bound to their computer and sign-in", () => {
  it("reads through the caller's session and rebuilds the client on a switch", async () => {
    const seen: unknown[] = [];
    const make = (session: unknown = null): unknown => ({
      forRuntime: () => make(session),
      forSession: (next: unknown) => make(next),
      get: async () => { seen.push(session); return null; },
      patch: async () => { seen.push(session); return null; },
    });
    const api = make() as Parameters<typeof useNativeDesktopExtras>[0];
    const hook = renderHook((session: { runtimeSlot: string; authGeneration: number }) => useNativeDesktopExtras(api, session), {
      initialProps: { runtimeSlot: "primary", authGeneration: 3 },
    });
    await waitFor(() => expect(seen).toContainEqual({ runtimeSlot: "primary", authGeneration: 3 }));
    hook.rerender({ runtimeSlot: "build", authGeneration: 4 });
    await waitFor(() => expect(seen).toContainEqual({ runtimeSlot: "build", authGeneration: 4 }));
    expect(seen).not.toContain(null);
  });
});
