import { describe, expect, it } from "vitest";
import {
  STUDIO_V2_FLAGS, STUDIO_V2_FLAG_NAMES, parseMatrixFlagsEnv, resolveStudioV2Flags, studioV2FlagChain,
} from "@matrix-os/contracts/public-api";

const none = { env: {}, platform: null, devOverride: {} };

describe("Studio v2 flags", () => {
  it("has one umbrella per workstream 1-17 under studio_v2", () => {
    const umbrellas = STUDIO_V2_FLAG_NAMES.filter((flag) => STUDIO_V2_FLAGS[flag].parent === "studio_v2");
    expect(new Set(umbrellas.map((flag) => STUDIO_V2_FLAGS[flag].workstream))).toEqual(new Set(Array.from({ length: 17 }, (_, i) => i + 1)));
  });

  it("every chain ends at studio_v2 (no cycles, no orphan parents)", () => {
    for (const flag of STUDIO_V2_FLAG_NAMES) expect(studioV2FlagChain(flag).at(-1), flag).toBe("studio_v2");
  });

  // Fault: a gateway that never fetched a snapshot turns features on.
  it("reads every flag off when nothing is known", () => {
    expect(Object.values(resolveStudioV2Flags(none)).some(Boolean)).toBe(false);
  });

  it("needs the whole chain on", () => {
    expect(resolveStudioV2Flags({ ...none, platform: { studio_v2_api: true } }).studio_v2_api).toBe(false);
    expect(resolveStudioV2Flags({ ...none, platform: { studio_v2: true, studio_v2_api: true } }).studio_v2_api).toBe(true);
    expect(resolveStudioV2Flags({ ...none, platform: { studio_v2: true, studio_v2_third_party_views: true } }).studio_v2_third_party_views).toBe(false);
  });

  it("lets the env kill switch beat both the platform and the dev override", () => {
    const flags = resolveStudioV2Flags({ env: { MATRIX_PUBLIC_API: "off" }, platform: { studio_v2: true, studio_v2_api: true }, devOverride: { studio_v2_api: true } });
    expect(flags.studio_v2_api).toBe(false);
    expect(flags.studio_v2_third_party_views).toBe(false);
  });

  // Fault (D19): MATRIX_FLAGS=all turned on the *_kill switches and so killed routed browser and file transfer in the dev build.
  it("never turns on a kill switch with all; only by its explicit name", () => {
    const all = parseMatrixFlagsEnv("all");
    expect(all.ws9_routed_browser_kill).toBeUndefined();
    expect(all.ws9_file_transfer_kill).toBeUndefined();
    expect(all.studio_v2_ws9).toBe(true);
    expect(parseMatrixFlagsEnv("all,ws9_routed_browser_kill").ws9_routed_browser_kill).toBe(true);
    expect(STUDIO_V2_FLAG_NAMES.filter((flag) => flag.endsWith("_kill")).length).toBeGreaterThan(0);
  });

  it("lets MATRIX_FLAGS turn flags on and off for local dev", () => {
    expect(parseMatrixFlagsEnv("all,-studio_v2_voice, nope ,studio_v2")).toMatchObject({ studio_v2: true, studio_v2_api: true, studio_v2_voice: false });
    expect(parseMatrixFlagsEnv("nope")).toEqual({});
    const flags = resolveStudioV2Flags({ env: {}, platform: { studio_v2: false }, devOverride: parseMatrixFlagsEnv("studio_v2,studio_v2_api") });
    expect(flags.studio_v2_api).toBe(true);
    expect(flags.studio_v2_agents).toBe(false);
  });
});
