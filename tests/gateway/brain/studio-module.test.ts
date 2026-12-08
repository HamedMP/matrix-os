import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { markAuthContextReady, setPlatformVerifiedPrincipal } from "../../../packages/gateway/src/request-principal.js";
import { STUDIO_V2_MODULES, type StudioV2ModuleContext } from "../../../packages/gateway/src/server/studio-v2-startup.js";
import { BRAIN_CAPTURE_PORT, BRAIN_DAILY_PORT, BRAIN_ENTITIES_PORT, BRAIN_SEARCH_PORT, FEATURE_GATE_PORT } from "../../../packages/gateway/src/brain/ports.js";
import { BRAIN_FILE_MOVES_PORT as FILES_MOVE_PORT } from "../../../packages/gateway/src/files/brain-file-moves.js";
import { withOwnerFileMutation } from "../../../packages/gateway/src/owner-file-mutations.js";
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
    const provided = new Map<string, unknown>();
    const ports = { provide: (port: { id: string }, value: unknown) => { provided.set(port.id, value); }, get: (port: { id: string }) => provided.get(port.id) ?? null };
    const ctx = { app, homePath: home, kysely: store.db, ownerIds: [OWNER], env, fundedCredentialProvider: undefined, ports } as unknown as StudioV2ModuleContext;
    const handle = await startBrainStudio(ctx);
    try {
      const status = await app.request("/api/brain/status");
      expect(status.status).toBe(200);
      expect(await status.json()).toMatchObject({ enabled: true, computerName: "Module Mac" });
      const capture = ctx.ports.get(BRAIN_CAPTURE_PORT)!;
      const saved = await capture.capture(OWNER, { clientCaptureId: "8b1f8a4e-1b9e-4c1e-9a52-0c8b9d2b7e11", text: "From Telegram", channel: "telegram", localDate: "2026-12-08", localTime: "07:00" });
      expect(saved).toMatchObject({ targetPath: "Daily/2026-12-08.md", status: "saved" });
      expect((await ctx.ports.get(BRAIN_SEARCH_PORT)!.search("telegram", 5)).groups[0]?.total).toBe(1);
      // WS-6 routines read the day and what Brain learned, without taking Brain's locks.
      const daily = await ctx.ports.get(BRAIN_DAILY_PORT)!.get(OWNER, "2026-12-08");
      expect(daily).toMatchObject({ date: "2026-12-08", path: "Daily/2026-12-08.md" });
      expect(daily.captured.map((entry) => entry.text)).toEqual(["From Telegram"]);
      const filesPort = ctx.ports.get(FILES_MOVE_PORT)!;
      const move = { from: "brain/Daily/2026-12-08.md", to: "brain/Daily/Renamed.md" };
      await withOwnerFileMutation(home, async () => {
        const plan = await filesPort.prepare(OWNER, [move]);
        expect(plan.kind).toBe("tracked");
        if (plan.kind === "tracked") await plan.settle!({ ...move, outcome: "rolled_back" });
      });
      expect(await store.db.selectFrom("brain_file_move_intents").select("id").execute()).toEqual([]);
      expect(await ctx.ports.get(BRAIN_ENTITIES_PORT)!.list(OWNER, { kind: "subscription", status: "confirmed" })).toEqual([]);
      env.MATRIX_FLAGS = "studio_v2";
      expect((await app.request("/api/brain/status")).status).toBe(503);
      // D25: once WS-2's gate is provided it decides, read per request (MATRIX_FLAGS no longer does).
      let enabled = true;
      provided.set(FEATURE_GATE_PORT.id, { isEnabled: async (flag: string) => enabled && flag.length > 0 });
      expect((await app.request("/api/brain/status")).status).toBe(200);
      enabled = false;
      expect((await app.request("/api/brain/status")).status).toBe(503);
    } finally {
      await handle.close?.();
      await store.destroy();
      await rm(home, { recursive: true, force: true });
    }
  });
});
