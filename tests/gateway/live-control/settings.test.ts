import { mkdtemp, readFile, rm, symlink, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_LIVE_CONTROL_SETTINGS, LIVE_CONTROL_INSTRUCTIONS_MAX, LiveControlSettingsSchema } from "../../../packages/contracts/src/live-control.js";
import { createLiveControlSettingsStore, LiveControlSettingsConflictError, LiveControlSettingsUnavailableError } from "../../../packages/gateway/src/live-control/settings-store.js";

// Outcome: the owner's action speed, voice replies and standing instructions
// survive a restart, and two open windows cannot silently overwrite each other.
const homes: string[] = [];
afterEach(async () => { await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true }))); });
async function home() { const dir = await mkdtemp(join(tmpdir(), "live-control-settings-")); homes.push(dir); return dir; }

describe("Live Control settings", () => {
  it("starts from the defaults and keeps what the owner saves, across a new store", async () => {
    const homePath = await home();
    const store = createLiveControlSettingsStore({ homePath });
    expect(await store.load()).toEqual(DEFAULT_LIVE_CONTROL_SETTINGS);
    const saved = await store.save({ ...DEFAULT_LIVE_CONTROL_SETTINGS, actionSpeed: "deliberate", instructions: "Use Apple Mail for email." });
    expect(saved).toMatchObject({ revision: 1, actionSpeed: "deliberate", instructions: "Use Apple Mail for email." });
    expect(await createLiveControlSettingsStore({ homePath }).load()).toEqual(saved);
    expect(JSON.parse(await readFile(join(homePath, "system/live-control.json"), "utf8"))).toEqual(saved);
  });

  it("refuses a save based on a stale revision, leaving the newer settings in place", async () => {
    const store = createLiveControlSettingsStore({ homePath: await home() });
    const first = await store.save({ ...DEFAULT_LIVE_CONTROL_SETTINGS, voiceReplies: true });
    await expect(store.save({ ...DEFAULT_LIVE_CONTROL_SETTINGS, actionSpeed: "fast" })).rejects.toBeInstanceOf(LiveControlSettingsConflictError);
    expect(await store.load()).toEqual(first);
  });

  it("rejects settings outside the contract before touching the file", async () => {
    const homePath = await home();
    const store = createLiveControlSettingsStore({ homePath });
    for (const bad of [
      { ...DEFAULT_LIVE_CONTROL_SETTINGS, actionSpeed: "ludicrous" },
      { ...DEFAULT_LIVE_CONTROL_SETTINGS, instructions: "x".repeat(LIVE_CONTROL_INSTRUCTIONS_MAX + 1) },
      { ...DEFAULT_LIVE_CONTROL_SETTINGS, ownerId: "someone-else" },
    ]) {
      expect(LiveControlSettingsSchema.safeParse(bad).success).toBe(false);
      await expect(async () => store.save(bad as never)).rejects.toThrow();
    }
    expect(await store.load()).toEqual(DEFAULT_LIVE_CONTROL_SETTINGS);
  });

  it("does not follow a system directory that has been replaced by a link", async () => {
    const homePath = await home();
    const elsewhere = await home();
    await mkdir(join(elsewhere, "target"));
    await symlink(join(elsewhere, "target"), join(homePath, "system"));
    const store = createLiveControlSettingsStore({ homePath });
    await expect(store.save({ ...DEFAULT_LIVE_CONTROL_SETTINGS, voiceReplies: true })).rejects.toBeInstanceOf(LiveControlSettingsUnavailableError);
  });
});
