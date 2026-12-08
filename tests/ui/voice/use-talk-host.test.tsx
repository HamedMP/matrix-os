// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { useActiveTalkController, useTalkAvailability, useTalkHost, useTalkShortcut } from "../../../packages/ui/src/voice/use-talk-host";
import { VoiceTransportError, type VoiceTransport } from "../../../packages/ui/src/voice/talk-controller";

afterEach(cleanup);

it("keeps one hold across window and app keys, and releases it when Talk is disabled", async () => {
  type Listener = (phase: "down" | "up", source: object) => void;
  let receive: Listener | undefined;
  const subscribe = vi.fn((listener: Listener) => {
    receive = listener;
    return () => { receive = undefined; };
  });
  const { result, rerender } = renderHook(({ enabled }) => {
    const controller = useTalkHost({ transport: transport("available"), surface: "web_desktop" });
    const active = useActiveTalkController();
    useTalkShortcut(active, enabled, subscribe);
    return { controller, active };
  }, { initialProps: { enabled: false } });
  await waitFor(() => expect(result.current.active).toBe(result.current.controller));
  const press = vi.spyOn(result.current.controller, "press").mockResolvedValue(undefined);
  const release = vi.spyOn(result.current.controller, "release").mockImplementation(() => undefined);
  expect(subscribe).not.toHaveBeenCalled();

  rerender({ enabled: true });
  expect(subscribe).toHaveBeenCalledOnce();
  const frame = {};
  receive?.("down", frame);
  window.dispatchEvent(new KeyboardEvent("keydown", { code: "Space", ctrlKey: true, shiftKey: true }));
  receive?.("up", {});
  expect(press).toHaveBeenCalledOnce();
  expect(release).not.toHaveBeenCalled();
  receive?.("up", frame);
  expect(release).toHaveBeenCalledOnce();

  receive?.("down", frame);
  rerender({ enabled: false });
  expect(release).toHaveBeenCalledTimes(2);
  expect(receive).toBeUndefined();
  window.dispatchEvent(new KeyboardEvent("keydown", { code: "Space", ctrlKey: true, shiftKey: true }));
  expect(press).toHaveBeenCalledTimes(2);
});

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
