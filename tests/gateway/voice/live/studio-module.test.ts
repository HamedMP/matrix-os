import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Hono } from "hono";
import { createNodeWebSocket } from "@hono/node-ws";
import { authMiddleware } from "../../../../packages/gateway/src/auth.js";
import { getOptionalRequestPrincipal, requireRequestPrincipal } from "../../../../packages/gateway/src/request-principal.js";
import { startVoiceStudio, VOICE_INTERVIEW_PORT } from "../../../../packages/gateway/src/voice/live/studio.js";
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
      const ctx = { app, upgradeWebSocket: ws.upgradeWebSocket, env: { NODE_ENV: "test", MATRIX_FLAGS: "all" }, homePath: home, ownerId: "owner", ownerIds: ["owner"], requirePrincipal: requireRequestPrincipal, optionalPrincipal: getOptionalRequestPrincipal } as unknown as StudioV2StartupContext;
      const started = await runStudioV2Modules(ctx, STUDIO_V2_MODULES.filter((module) => module.id === "ws14-voice"), { log: () => undefined });
      expect(started.started).toEqual(["ws14-voice"]);
      const response = await app.request("/api/voice/capabilities", { headers: { Authorization: `Bearer ${token}` } });
      expect(response.status).toBe(200);
      await started.close();
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  it("provides the interview ports to other modules through ctx.ports", async () => {
    const home = await mkdtemp(join(tmpdir(), "voice-studio-"));
    try {
      const values = new Map<string, unknown>();
      const ports = { provide: (port: { id: string }, value: unknown) => { values.set(port.id, value); }, get: (port: { id: string }) => values.get(port.id) ?? null };
      const app = new Hono();
      const ws = createNodeWebSocket({ app });
      const handle = await startVoiceStudio({ app, upgradeWebSocket: ws.upgradeWebSocket, env: { NODE_ENV: "test", MATRIX_FLAGS: "all" }, homePath: home, requirePrincipal: requireRequestPrincipal, optionalPrincipal: getOptionalRequestPrincipal, ports } as never);
      const provided = ports.get(VOICE_INTERVIEW_PORT) as { registerBrief(id: string): () => void; openForRespondent(input: object): unknown } | null;
      expect(provided).not.toBeNull();
      expect(() => provided!.openForRespondent({ principalId: "owner", briefId: "her-life" })).toThrow(/Unknown interview brief/);
      provided!.registerBrief("her-life");
      expect(provided!.openForRespondent({ principalId: "owner", briefId: "her-life" })).toMatchObject({ wsPath: "/ws/voice/session" });
      expect(() => provided!.registerBrief("../etc")).toThrow();
      await handle.close?.();
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
});

describe("WS-14 owner fence (the composer's resolved owner)", () => {
  /** Starts the module with the owner the gateway resolved and a principal the gateway's auth produced. */
  async function capabilitiesStatus(input: { env: Record<string, string>; ownerId?: string; ownerIds: readonly string[]; principal: { userId: string; source: string } }) {
    const home = await mkdtemp(join(tmpdir(), "voice-studio-"));
    try {
      const values = new Map<string, unknown>();
      const ports = { provide: (port: { id: string }, value: unknown) => { values.set(port.id, value); }, get: (port: { id: string }) => values.get(port.id) ?? null };
      const app = new Hono();
      const ws = createNodeWebSocket({ app });
      const handle = await startVoiceStudio({
        app, upgradeWebSocket: ws.upgradeWebSocket, env: { MATRIX_FLAGS: "all", ...input.env }, homePath: home, ownerId: input.ownerId, ownerIds: input.ownerIds,
        requirePrincipal: () => input.principal, optionalPrincipal: () => input.principal, ports,
      } as never);
      const status = (await app.request("/api/voice/capabilities")).status;
      await handle.close?.();
      return status;
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  }

  it("refuses a signed-in non-owner on a host whose owner is known only by MATRIX_CLERK_USER_ID", async () => {
    // MATRIX_USER_ID is unset on this host; the gateway resolved the owner from MATRIX_CLERK_USER_ID.
    const host = { env: { NODE_ENV: "production", MATRIX_CLERK_USER_ID: "user_clerk_owner" }, ownerId: "user_clerk_owner", ownerIds: ["user_clerk_owner"] };
    expect(await capabilitiesStatus({ ...host, principal: { userId: "user_someone_else", source: "jwt" } })).toBe(403);
    expect(await capabilitiesStatus({ ...host, principal: { userId: "user_clerk_owner", source: "jwt" } })).toBe(200);
  });

  it("refuses everyone in production when the gateway resolved no owner", async () => {
    const host = { env: { NODE_ENV: "production" }, ownerIds: [] };
    expect(await capabilitiesStatus({ ...host, principal: { userId: "user_anyone", source: "jwt" } })).toBe(403);
    expect(await capabilitiesStatus({ ...host, principal: { userId: "default", source: "dev-default" } })).toBe(403);
  });

  it("keeps local dev working for the gateway's single dev principal only", async () => {
    // Local dev: the gateway resolves the owner to its dev principal, `default`.
    const dev = { env: { NODE_ENV: "development" }, ownerIds: ["default"] };
    expect(await capabilitiesStatus({ ...dev, principal: { userId: "default", source: "dev-default" } })).toBe(200);
    expect(await capabilitiesStatus({ ...dev, principal: { userId: "user_someone_else", source: "jwt" } })).toBe(403);
    // No resolved owner at all outside production: still only the dev principal, never a signed-in stranger.
    const bare = { env: { NODE_ENV: "development" }, ownerIds: [] };
    expect(await capabilitiesStatus({ ...bare, principal: { userId: "default", source: "dev-default" } })).toBe(200);
    expect(await capabilitiesStatus({ ...bare, principal: { userId: "user_someone_else", source: "jwt" } })).toBe(403);
  });
});

describe("WS-14 Studio module start order", () => {
  it("mounts no route when a fallible step fails", async () => {
    const home = await mkdtemp(join(tmpdir(), "voice-studio-"));
    try {
      const app = new Hono();
      const ws = createNodeWebSocket({ app });
      const ports = { provide: () => { throw new Error("port taken"); }, get: () => null };
      await expect(startVoiceStudio({ app, upgradeWebSocket: ws.upgradeWebSocket, env: { NODE_ENV: "test", MATRIX_FLAGS: "all" }, homePath: home, requirePrincipal: requireRequestPrincipal, optionalPrincipal: getOptionalRequestPrincipal, ports } as never)).rejects.toThrow("port taken");
      expect((await app.request("/api/voice/capabilities")).status).toBe(404);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
});

describe("WS-14 voice flag through WS-2's feature gate (D25)", () => {
  it("asks the gate at request time and falls back to MATRIX_FLAGS only without it", async () => {
    const home = await mkdtemp(join(tmpdir(), "voice-studio-"));
    try {
      const token = "g".repeat(48);
      process.env.MATRIX_AUTH_TOKEN = token;
      process.env.MATRIX_USER_ID = "owner";
      let gateOn = false;
      const values = new Map<string, unknown>();
      const ports = { provide: (port: { id: string }, value: unknown) => { values.set(port.id, value); }, get: (port: { id: string }) => values.get(port.id) ?? null };
      const app = new Hono();
      app.use("*", authMiddleware(token));
      const ws = createNodeWebSocket({ app });
      // MATRIX_FLAGS says on; the gate decides once it is provided.
      const handle = await startVoiceStudio({ app, upgradeWebSocket: ws.upgradeWebSocket, env: { NODE_ENV: "test", MATRIX_FLAGS: "all" }, homePath: home, ownerId: "owner", ownerIds: ["owner"], requirePrincipal: requireRequestPrincipal, optionalPrincipal: getOptionalRequestPrincipal, ports } as never);
      const status = async () => (await app.request("/api/voice/capabilities", { headers: { Authorization: `Bearer ${token}` } })).status;
      expect(await status()).toBe(200);
      values.set("public-api.featureGate", { isEnabled: async (flag: string) => flag === "studio_v2" || (flag === "studio_v2_voice" && gateOn) });
      expect(await status()).toBe(503);
      gateOn = true;
      expect(await status()).toBe(200);
      values.set("public-api.featureGate", { isEnabled: async () => { throw new Error("snapshot down"); } });
      expect(await status()).toBe(503);
      await handle.close?.();
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  /** The module with WS-2's gate provided; `flags` is what the gate answers for each flag. */
  async function withGate(env: Record<string, string>, flags: Record<string, boolean>) {
    const home = await mkdtemp(join(tmpdir(), "voice-studio-"));
    const asked: string[] = [];
    const values = new Map<string, unknown>([["public-api.featureGate", { isEnabled: async (flag: string) => { asked.push(flag); return flags[flag] === true; } }]]);
    const ports = { provide: (port: { id: string }, value: unknown) => { values.set(port.id, value); }, get: (port: { id: string }) => values.get(port.id) ?? null };
    const app = new Hono();
    const ws = createNodeWebSocket({ app });
    const owner = { userId: "owner", source: "jwt" };
    const handle = await startVoiceStudio({ app, upgradeWebSocket: ws.upgradeWebSocket, env: { NODE_ENV: "test", ...env }, homePath: home, ownerId: "owner", ownerIds: ["owner"], requirePrincipal: () => owner, optionalPrincipal: () => owner, ports } as never);
    return {
      asked,
      status: async (path = "/api/voice/capabilities", init?: RequestInit) => (await app.request(path, init)).status,
      close: async () => { await handle.close?.(); await rm(home, { recursive: true, force: true }); },
    };
  }

  it("keeps the host kill switch off even when the gate says the flags are on", async () => {
    const voice = await withGate({ MATRIX_VOICE_LIVE_ENABLED: "off" }, { studio_v2: true, studio_v2_voice: true });
    try {
      expect(await voice.status()).toBe(503);
      expect(await voice.status("/api/voice/preferences")).toBe(503);
      expect(await voice.status("/api/voice/sessions", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ turnMode: "hands_free", surface: "web_desktop" }) })).toBe(503);
      // The switch is the host's own: it is decided before, and without, asking the gate.
      expect(voice.asked).toEqual([]);
    } finally { await voice.close(); }
    const on = await withGate({}, { studio_v2: true, studio_v2_voice: true });
    try {
      expect(await on.status()).toBe(200);
    } finally { await on.close(); }
  });

  it("needs both studio_v2 and studio_v2_voice from the gate", async () => {
    for (const flags of [{ studio_v2: false, studio_v2_voice: true }, { studio_v2: true, studio_v2_voice: false }, {}]) {
      const voice = await withGate({}, flags);
      try {
        expect(await voice.status(), JSON.stringify(flags)).toBe(503);
      } finally { await voice.close(); }
    }
  });
});
