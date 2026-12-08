// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { DEFAULT_VOICE_PREFERENCES, applyVoicePreferencesPatch, type VoicePreferences } from "@matrix-os/contracts/voice-preferences";
import { useVoicePreferences } from "../../../packages/ui/src/voice-settings/use-voice-preferences";
import type { VoicePreferencesClient } from "../../../packages/ui/src/voice-settings/preferences-client";

describe("useVoicePreferences", () => {
  it("still saves edits queued behind a pending save when Settings closes", async () => {
    let finishFirst: (value: Awaited<ReturnType<VoicePreferencesClient["update"]>>) => void = () => undefined;
    const update = vi.fn<VoicePreferencesClient["update"]>()
      .mockImplementationOnce(() => new Promise((resolve) => { finishFirst = resolve; }))
      .mockImplementation(async (patch, revision) => ({ status: "saved", preferences: { ...applyVoicePreferencesPatch(DEFAULT_VOICE_PREFERENCES, patch), revision: revision + 1 } as VoicePreferences }));
    const client = { get: vi.fn(async () => DEFAULT_VOICE_PREFERENCES), update } as unknown as VoicePreferencesClient;
    const { result, unmount } = renderHook(() => useVoicePreferences(client));
    await waitFor(() => expect(result.current.state.status).toBe("ready"));
    act(() => result.current.edit({ talk: { turnMode: "push_to_talk" } }));
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    act(() => result.current.edit({ voice: { persona: "atlas" } }));
    act(() => result.current.edit({ privacy: { saveTranscripts: true } }));
    unmount();
    await act(async () => { finishFirst({ status: "saved", preferences: { ...DEFAULT_VOICE_PREFERENCES, revision: 1, talk: { ...DEFAULT_VOICE_PREFERENCES.talk, turnMode: "push_to_talk" } } }); });
    await waitFor(() => expect(update).toHaveBeenCalledTimes(2));
    expect(update.mock.calls[1]![0]).toMatchObject({ voice: { persona: "atlas" } });
    expect(update.mock.calls[1]![1]).toBe(1);
  });
});
