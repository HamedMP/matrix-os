// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { act, renderHook, waitFor } from "@testing-library/react";
import { DEFAULT_VOICE_PREFERENCES, applyVoicePreferencesPatch, type VoicePreferences } from "@matrix-os/contracts/voice-preferences";
import { useVoicePreferences } from "../../../packages/ui/src/voice-settings/use-voice-preferences";
import type { VoicePreferencesClient } from "../../../packages/ui/src/voice-settings/preferences-client";

describe("useVoicePreferences", () => {
  it("ignores a save announced by a view of another account or computer", async () => {
    const client = { scope: "rt:2", get: vi.fn(async () => DEFAULT_VOICE_PREFERENCES), update: vi.fn() } as unknown as VoicePreferencesClient;
    const { result } = renderHook(() => useVoicePreferences(client));
    await waitFor(() => expect(result.current.state.status).toBe("ready"));
    const other = { ...DEFAULT_VOICE_PREFERENCES, revision: 9, voice: { ...DEFAULT_VOICE_PREFERENCES.voice, persona: "atlas" as const } };
    act(() => { window.dispatchEvent(new CustomEvent("matrix:voice-preferences-saved", { detail: { scope: "rt:1", preferences: other } })); });
    expect(result.current.state.shown?.voice.persona).toBe(DEFAULT_VOICE_PREFERENCES.voice.persona);
    act(() => { window.dispatchEvent(new CustomEvent("matrix:voice-preferences-saved", { detail: { scope: "rt:2", preferences: other } })); });
    expect(result.current.state.shown?.voice.persona).toBe("atlas");
  });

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
