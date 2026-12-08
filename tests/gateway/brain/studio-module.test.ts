import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { markAuthContextReady, setPlatformVerifiedPrincipal } from "../../../packages/gateway/src/request-principal.js";
import { STUDIO_V2_MODULES, type StudioV2StartupContext } from "../../../packages/gateway/src/server/studio-v2-startup.js";
import { startBrainStudio } from "../../../packages/gateway/src/startup/brain.js";
import { createBrainDb, OWNER } from "./brain-test-support.js";

describe("Brain Studio v2 module (D18)", () => {
  it("is registered once in STUDIO_V2_MODULES", () => {
    expect(STUDIO_V2_MODULES.filter((module) => module.id === "ws7-brain").map((module) => module.start)).toEqual([startBrainStudio]);
  });

  it("mounts /api/brain from the shared context, gated by MATRIX_FLAGS, and closes", async () => {
    const home = await mkdtemp(join(tmpdir(), "brain-module-"));
    const store = await createBrainDb();
    const app = new Hono();
    app.use("*", async (c, next) => { markAuthContextReady(c); setPlatformVerifiedPrincipal(c, OWNER); await next(); });
    const env: Record<string, string | undefined> = { MATRIX_FLAGS: "studio_v2,studio_v2_brain", MATRIX_COMPUTER_NAME: "Module Mac" };
    const ctx = { app, homePath: home, kysely: store.db, ownerIds: [OWNER], env, fundedCredentialProvider: undefined } as unknown as StudioV2StartupContext;
    const handle = await startBrainStudio(ctx);
    try {
      const status = await app.request("/api/brain/status");
      expect(status.status).toBe(200);
      expect(await status.json()).toMatchObject({ enabled: true, computerName: "Module Mac" });
      env.MATRIX_FLAGS = "studio_v2";
      expect((await app.request("/api/brain/status")).status).toBe(503);
    } finally {
      await handle.close?.();
      await store.destroy();
      await rm(home, { recursive: true, force: true });
    }
  });
});
