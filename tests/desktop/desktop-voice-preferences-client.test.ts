import { describe, expect, it, vi } from "vitest";
import { DEFAULT_VOICE_PREFERENCES } from "@matrix-os/contracts/voice-preferences";
import { createDesktopVoicePreferencesClient } from "@desktop/renderer/src/features/voice/desktop-voice-preferences-client";
import { advanceRuntimeGeneration } from "@desktop/renderer/src/stores/runtime-generation";
import type { ApiClient } from "@desktop/renderer/src/lib/api";

function api() {
  return {
    get: vi.fn(async () => DEFAULT_VOICE_PREFERENCES),
    patch: vi.fn(async () => ({ ...DEFAULT_VOICE_PREFERENCES, revision: 1 })),
  } as unknown as ApiClient & { get: ReturnType<typeof vi.fn>; patch: ReturnType<typeof vi.fn> };
}

describe("Electron voice preferences client", () => {
  it("never sends a save after an account or computer switch", async () => {
    const http = api();
    const client = createDesktopVoicePreferencesClient(http);
    advanceRuntimeGeneration();
    await expect(client.update({ talk: { turnMode: "push_to_talk" } }, 0, new AbortController().signal)).resolves.toEqual({ status: "failed" });
    expect(http.patch).not.toHaveBeenCalled();
  });

  it("discards a save that settles after a switch", async () => {
    const http = api();
    let finish: (value: unknown) => void = () => undefined;
    http.patch.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const client = createDesktopVoicePreferencesClient(http);
    const saving = client.update({ talk: { turnMode: "push_to_talk" } }, 0, new AbortController().signal);
    advanceRuntimeGeneration();
    finish({ ...DEFAULT_VOICE_PREFERENCES, revision: 1 });
    await expect(saving).resolves.toEqual({ status: "failed" });
  });

  it("sends every request through the session it was created in, so the trusted core cancels it after a switch", async () => {
    const bound = api();
    const forSession = vi.fn(() => bound);
    const client = createDesktopVoicePreferencesClient({ forSession } as unknown as ApiClient, { authGeneration: 7, runtimeSlot: "work" });
    await client.update({ talk: { turnMode: "push_to_talk" } }, 0, new AbortController().signal);
    expect(forSession).toHaveBeenCalledWith({ authGeneration: 7, runtimeSlot: "work" });
    expect(bound.patch).toHaveBeenCalled();
  });

  it("names its scope so saves only reach views of the same computer", () => {
    const first = createDesktopVoicePreferencesClient(api());
    advanceRuntimeGeneration();
    const second = createDesktopVoicePreferencesClient(api());
    expect(first.scope).toBeDefined();
    expect(first.scope).not.toBe(second.scope);
  });
});
