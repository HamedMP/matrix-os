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
