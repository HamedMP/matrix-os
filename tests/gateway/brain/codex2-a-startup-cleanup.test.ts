import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BrainEventBus } from "../../../packages/gateway/src/brain/events.js";
import { BrainSettingsService } from "../../../packages/gateway/src/brain/settings-service.js";
import { VaultService } from "../../../packages/gateway/src/brain/vault-service.js";
import { startBrain } from "../../../packages/gateway/src/startup/brain.js";
import { createBrainDb, flagsOn, OWNER } from "./brain-test-support.js";

describe("Codex r2 P1-10: a failed Brain startup stops the event bus it started", () => {
  const cleanups: Array<() => Promise<void>> = [];
  afterEach(async () => {
    vi.restoreAllMocks();
    for (const cleanup of cleanups.splice(0)) await cleanup();
  });

  async function startWithFailure() {
    const home = await mkdtemp(join(tmpdir(), "brain-startup-"));
    const store = await createBrainDb();
    cleanups.push(async () => { await store.destroy(); await rm(home, { recursive: true, force: true }); });
    const close = vi.spyOn(BrainEventBus.prototype, "close");
    const brain = await startBrain({ app: new Hono(), homePath: home, db: store.db, ownerIds: [OWNER], flags: flagsOn(), env: {}, watchVault: false });
    cleanups.unshift(() => brain.close());
    return { brain, close };
  }

  it("closes the bus when the settings read throws", async () => {
    vi.spyOn(BrainSettingsService.prototype, "get").mockRejectedValue(new Error("settings read failed"));
    const { brain, close } = await startWithFailure();
    expect(brain.runtime).toBeNull();
    // No runtime means shutdown cannot reach the bus: startup itself has to stop its timers.
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("closes the bus when the first temp sweep throws", async () => {
    vi.spyOn(VaultService.prototype, "sweepTemps").mockRejectedValue(new Error("sweep failed"));
    const { brain, close } = await startWithFailure();
    expect(brain.runtime).toBeNull();
    expect(close).toHaveBeenCalledTimes(1);
  });
});
