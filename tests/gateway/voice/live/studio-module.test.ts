import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Hono } from "hono";
import { createNodeWebSocket } from "@hono/node-ws";
import { authMiddleware } from "../../../../packages/gateway/src/auth.js";
import { getOptionalRequestPrincipal, requireRequestPrincipal } from "../../../../packages/gateway/src/request-principal.js";
import { getVoiceInterviewPorts } from "../../../../packages/gateway/src/voice/live/studio.js";
import { runStudioV2Modules, STUDIO_V2_MODULES, type StudioV2StartupContext } from "../../../../packages/gateway/src/server/studio-v2-startup.js";

const savedEnv = { ...process.env };
afterEach(() => { process.env = { ...savedEnv }; });

describe("WS-14 Studio v2 module", () => {
  it("is listed last, so it closes first, and mounts voice behind the flag", async () => {
    expect(STUDIO_V2_MODULES.at(-1)?.id).toBe("ws14-voice");
    const home = await mkdtemp(join(tmpdir(), "voice-studio-"));
    try {
      const token = "s".repeat(48);
      process.env.MATRIX_AUTH_TOKEN = token;
      process.env.MATRIX_USER_ID = "owner";
      const app = new Hono();
      app.use("*", authMiddleware(token));
      const ws = createNodeWebSocket({ app });
      const ctx = { app, upgradeWebSocket: ws.upgradeWebSocket, env: { NODE_ENV: "test", MATRIX_FLAGS: "all" }, homePath: home, requirePrincipal: requireRequestPrincipal, optionalPrincipal: getOptionalRequestPrincipal } as unknown as StudioV2StartupContext;
      const started = await runStudioV2Modules(ctx, STUDIO_V2_MODULES.filter((module) => module.id === "ws14-voice"), { log: () => undefined });
      expect(started.started).toEqual(["ws14-voice"]);
      const response = await app.request("/api/voice/capabilities", { headers: { Authorization: `Bearer ${token}` } });
      expect(response.status).toBe(200);
      expect(getVoiceInterviewPorts()).not.toBeNull();
      await started.close();
      expect(getVoiceInterviewPorts()).toBeNull();
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
});
