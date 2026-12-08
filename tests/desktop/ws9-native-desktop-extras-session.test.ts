// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { useNativeDesktopExtras } from "../../desktop/src/renderer/src/features/desktop-shell/use-native-desktop-extras";
import { useConnection } from "../../desktop/src/renderer/src/stores/connection";

/**
 * Codex r3 P0: Electron's Desktop extras requests had no request session, so a write queued
 * before a computer switch could leave with the next computer's credential. Each request now
 * carries the computer and sign-in it was built for; the main process cancels stale ones.
 */
describe("Electron Desktop extras are bound to their computer and sign-in", () => {
  afterEach(() => { useConnection.setState({ api: null } as never); });

  it("reads through a session-bound client and rebuilds it on a switch", async () => {
    const seen: unknown[] = [];
    const make = (session: unknown = null): unknown => ({
      forRuntime: () => make(session),
      forSession: (next: unknown) => make(next),
      get: async () => { seen.push(session); return null; },
      patch: async () => { seen.push(session); return null; },
    });
    const api = make();
    useConnection.setState({ api, runtimeSlot: "primary", authGeneration: 3, status: "signed-in" } as never);
    const hook = renderHook(() => useNativeDesktopExtras(useConnection.getState().api as never));
    await waitFor(() => expect(seen).toContainEqual({ runtimeSlot: "primary", authGeneration: 3 }));
    act(() => { useConnection.setState({ runtimeSlot: "build", authGeneration: 4 } as never); });
    hook.rerender();
    await waitFor(() => expect(seen).toContainEqual({ runtimeSlot: "build", authGeneration: 4 }));
    expect(seen).not.toContain(null);
  });
});
