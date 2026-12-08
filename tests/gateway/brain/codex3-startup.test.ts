import { Hono } from "hono";
import { expect, it, vi } from "vitest";
import type { Kysely } from "kysely";
import { defineStudioV2Port, runStudioV2Modules, STUDIO_V2_MODULES, type StudioV2StartupContext } from "../../../packages/gateway/src/server/studio-v2-startup.js";
import { markAuthContextReady, setPlatformVerifiedPrincipal } from "../../../packages/gateway/src/request-principal.js";
import { createBrainHarness, OWNER } from "./brain-test-support.js";

const brainModules = STUDIO_V2_MODULES.filter(({ id }) => id === "ws7-brain");

function context(app: Hono, homePath: string, kysely: Kysely<any>) {
  app.use("*", async (c, next) => {
    markAuthContextReady(c);
    setPlatformVerifiedPrincipal(c, OWNER);
    await next();
  });
  return { app, homePath, kysely, ownerIds: [OWNER], env: { MATRIX_FLAGS: "all" } } as StudioV2StartupContext;
}

it("starts Brain from the composer and resolves a gate installed by a later module", async () => {
  const h = await createBrainHarness({ watchVault: false });
  try {
    const app = new Hono();
    const enabled = vi.fn(async () => false);
    const started = await runStudioV2Modules(context(app, h.home, h.db), [
      ...brainModules,
      { id: "late-gate", start: async ({ ports }) => {
        ports.provide(defineStudioV2Port("public-api.featureGate"), { isEnabled: enabled });
        expect(ports.get(defineStudioV2Port("brain.capture"))).toBeTruthy();
        expect(ports.get(defineStudioV2Port("brain.search"))).toBeTruthy();
      } },
    ], { log: vi.fn() });
    try {
      expect(started.started).toEqual(["ws7-brain", "late-gate"]);
      expect((await app.request("/api/brain/settings")).status).toBe(503);
      enabled.mockResolvedValue(true);
      expect((await app.request("/api/brain/settings")).status).toBe(200);
    } finally {
      await started.close();
    }
  } finally {
    await h.close();
  }
});

it("serves Brain unavailable after the migration deadline even if the driver is blocked", async () => {
  vi.useFakeTimers();
  try {
    const app = new Hono();
    const execute = vi.fn(() => new Promise(() => undefined));
    const db = { transaction: () => ({ execute }) } as unknown as Kysely<any>;
    const pending = runStudioV2Modules(context(app, "/unused", db), brainModules, { log: vi.fn() });
    await vi.advanceTimersByTimeAsync(15_000);
    const started = await pending;
    try {
      expect(execute).toHaveBeenCalledOnce();
      expect(started.started).toContain("ws7-brain");
      expect((await app.request("/api/brain/settings")).status).toBe(503);
    } finally {
      await started.close();
    }
  } finally {
    vi.useRealTimers();
  }
});
