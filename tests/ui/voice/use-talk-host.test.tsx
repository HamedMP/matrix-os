// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { useActiveTalkController, useTalkAvailability, useTalkHost } from "../../../packages/ui/src/voice/use-talk-host";
import { VoiceTransportError, type VoiceTransport } from "../../../packages/ui/src/voice/talk-controller";

afterEach(cleanup);

function transport(status: "available" | "unavailable"): VoiceTransport {
  return {
    capabilities: vi.fn(async () => ({
      contractVersion: 1 as never, audioLocalityDefault: "cloud" as const, dictation: { cloudLive: false },
      talk: { status, ...(status === "unavailable" ? { reason: "no_provider" as never } : {}), personas: [], supportsSpeed: false, maxSessionMs: 60_000 },
    })),
    createSession: vi.fn(), openSocket: vi.fn(), endSession: vi.fn(async () => undefined),
  };
}

describe("useTalkHost", () => {
  it("offers talk (the mic and the shortcut) only when the computer says talk is available", async () => {
    const available = transport("available");
    const { result } = renderHook(() => { useTalkHost({ transport: available, surface: "web_desktop" }); return useActiveTalkController(); });
    await waitFor(() => expect(result.current).not.toBeNull());
  });

  it("reports an older computer that needs an update for talk", async () => {
    const old: VoiceTransport = { ...transport("available"), capabilities: vi.fn(async () => { throw new VoiceTransportError("update_required"); }) };
    const { result } = renderHook(() => { useTalkHost({ transport: old, surface: "web_desktop" }); return { active: useActiveTalkController(), availability: useTalkAvailability() }; });
    await waitFor(() => expect(result.current.availability).toBe("update_required"));
    expect(result.current.active).toBeNull();
  });

  it("offers no mic on a computer where talk is unavailable", async () => {
    const unavailable = transport("unavailable");
    const { result } = renderHook(() => { useTalkHost({ transport: unavailable, surface: "web_desktop" }); return useActiveTalkController(); });
    await waitFor(() => expect(unavailable.capabilities).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(result.current).toBeNull();
  });
});
