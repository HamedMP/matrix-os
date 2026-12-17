import { describe, expect, it } from "vitest";
import { parseMatrixFlags, resolveVoiceFlag } from "../../../packages/ui/src/matrix-agent/flags";

describe("WS-14 flag stub (mirrors WS-2 parseMatrixFlagsEnv)", () => {
  it("parses all, names and -name", () => {
    expect(parseMatrixFlags("all")).toEqual({ studio_v2: true, studio_v2_voice: true, studio_v2_voice_local_stt: true });
    expect(parseMatrixFlags("all,-studio_v2_voice_local_stt")).toMatchObject({ studio_v2_voice_local_stt: false, studio_v2_voice: true });
    expect(parseMatrixFlags(" studio_v2 , studio_v2_voice ,unknown")).toEqual({ studio_v2: true, studio_v2_voice: true });
    expect(parseMatrixFlags(undefined)).toEqual({});
  });

  it("is on only when the whole chain is on", () => {
    expect(resolveVoiceFlag("studio_v2_voice", [parseMatrixFlags("studio_v2_voice")], {})).toBe(false);
    expect(resolveVoiceFlag("studio_v2_voice", [parseMatrixFlags("studio_v2,studio_v2_voice")], {})).toBe(true);
    expect(resolveVoiceFlag("studio_v2_voice_local_stt", [parseMatrixFlags("all,-studio_v2")], {})).toBe(false);
  });

  it("lets the override win over PostHog in both directions, and defaults off", () => {
    expect(resolveVoiceFlag("studio_v2_voice", [], { studio_v2: true, studio_v2_voice: true })).toBe(true);
    expect(resolveVoiceFlag("studio_v2_voice", [parseMatrixFlags("-studio_v2_voice")], { studio_v2: true, studio_v2_voice: true })).toBe(false);
    expect(resolveVoiceFlag("studio_v2_voice", [parseMatrixFlags("all")], {})).toBe(true);
    expect(resolveVoiceFlag("studio_v2_voice", [], {})).toBe(false);
    // The first override that names a flag decides it.
    expect(resolveVoiceFlag("studio_v2_voice", [parseMatrixFlags("-studio_v2_voice"), parseMatrixFlags("all")], {})).toBe(false);
  });
});

import { createVoiceFlagStore } from "../../../packages/ui/src/matrix-agent/flags";

describe("shared voice flag store", () => {
  it("opens one PostHog subscription per flag however many readers there are", () => {
    const listeners = new Map<string, (enabled: boolean | undefined) => void>();
    const subscribe = (key: string, listener: (enabled: boolean | undefined) => void) => { listeners.set(key, listener); return () => listeners.delete(key); };
    let subscriptions = 0;
    const store = createVoiceFlagStore({ subscribe: (key, listener) => { subscriptions += 1; return subscribe(key, listener); } });
    const offs = Array.from({ length: 6 }, () => store.subscribe(() => undefined));
    expect(subscriptions).toBe(3);
    expect(store.getSnapshot().voice).toBe(false);
    listeners.get("studio_v2")?.(true);
    listeners.get("studio_v2_voice")?.(true);
    expect(store.getSnapshot().voice).toBe(true);
    listeners.get("studio_v2")?.(false);
    expect(store.getSnapshot().voice).toBe(false);
    for (const off of offs) off();
    expect(listeners.size).toBe(0);
  });
});
