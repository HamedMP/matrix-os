import { describe, expect, it } from "vitest";
import {
  STUDIO_V2_FLAGS, STUDIO_V2_FLAG_NAMES, parseMatrixFlagsEnv, resolveStudioV2Flags, studioV2FlagChain,
} from "@matrix-os/contracts/public-api";

const none = { env: {}, platform: null, devOverride: {} };

describe("Studio v2 flags", () => {
  it("has one umbrella per workstream 1-18 under studio_v2", () => {
    const umbrellas = STUDIO_V2_FLAG_NAMES.filter((flag) => STUDIO_V2_FLAGS[flag].parent === "studio_v2");
    expect(new Set(umbrellas.map((flag) => STUDIO_V2_FLAGS[flag].workstream))).toEqual(new Set(Array.from({ length: 18 }, (_, i) => i + 1)));
  });

  // Fault: a section skeleton flag hangs off the wrong umbrella, so its workstream's kill switch misses it.
  it("puts the section skeleton flags under their owning umbrellas", () => {
    expect(STUDIO_V2_FLAGS.browser_agent_runs.parent).toBe("studio_v2_ws9");
    expect(STUDIO_V2_FLAGS.agents_mission_control.parent).toBe("studio_v2_agents");
    expect(STUDIO_V2_FLAGS.studio_v2_academy_teams.parent).toBe("studio_v2_academy");
    expect(STUDIO_V2_FLAGS.studio_v2_compute_nodes).toMatchObject({ parent: "studio_v2", workstream: 3 });
    expect(STUDIO_V2_FLAGS.studio_v2_setup_import).toMatchObject({ parent: "studio_v2", workstream: 16 });
    const on = resolveStudioV2Flags({ ...none, devOverride: parseMatrixFlagsEnv("studio_v2,studio_v2_ws9,browser_agent_runs,studio_v2_academy") });
    expect(on.browser_agent_runs).toBe(true);
    expect(on.studio_v2_academy_teams).toBe(false);
    expect(resolveStudioV2Flags({ ...none, devOverride: parseMatrixFlagsEnv("studio_v2,browser_agent_runs") }).browser_agent_runs).toBe(false);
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
