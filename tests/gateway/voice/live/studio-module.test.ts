import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { serve } from "@hono/node-server";
import { WebSocket } from "ws";
import { CreateVoiceSessionResponseSchema, VoiceServerFrameSchema, type VoiceServerFrame } from "@matrix-os/contracts/voice-session";
import { createNodeWebSocket } from "@hono/node-ws";
import { clearOperationHandlers } from "../../../../packages/gateway/src/public-api/operation-handlers.js";
import { authMiddleware } from "../../../../packages/gateway/src/auth.js";
import { getOptionalRequestPrincipal, requireRequestPrincipal } from "../../../../packages/gateway/src/request-principal.js";
import { startVoiceStudio, VOICE_INTERVIEW_PORT } from "../../../../packages/gateway/src/voice/live/studio.js";
import { startStudioV2, type StudioV2StartupContext } from "../../../../packages/gateway/src/server/studio-v2-startup.js";

const savedEnv = { ...process.env };
afterEach(() => { process.env = { ...savedEnv }; });

async function expectSessionDrained(
  app: Hono, ws: ReturnType<typeof createNodeWebSocket>, token: string,
  session: { ticket: string; sessionId: string; wsPath: string }, closeStudio: () => Promise<void>,
) {
  const server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" });
  ws.injectWebSocket(server);
  try {
    if (!server.listening) await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing test listener");
    const url = new URL(session.wsPath, `ws://127.0.0.1:${address.port}`);
    url.searchParams.set("ticket", session.ticket);
    const client = new WebSocket(url, { headers: { Authorization: `Bearer ${token}` } });
    try {
      const frames: VoiceServerFrame[] = [];
      client.on("message", data => frames.push(VoiceServerFrameSchema.parse(JSON.parse(String(data)))));
      await once(client, "open");
      client.send(JSON.stringify({ type: "start", turnMode: "hands_free", input: { codec: "pcm_s16le", sampleRateHz: 16000 } }));
      await expect.poll(() => frames.find(frame => frame.type === "ready")).toMatchObject({ sessionId: session.sessionId });
      await closeStudio();
      await expect.poll(() => frames.at(-1)).toMatchObject({ type: "ended", reason: "server_shutdown" });
    } finally {
      client.terminate();
    }
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
}

describe("WS-14 Studio v2 module", () => {
  it.each([
    { studio: true, voice: true, status: 201 },
    { studio: true, voice: false, status: 503 },
    { studio: false, voice: true, status: 503 },
    // The local override stays enabled after Studio clears the shared feature-gate port.
    { studio: false, voice: false, devFlags: "studio_v2,studio_v2_voice", status: 201 },
  ])("mounts the registered voice routes with studio=$studio, voice=$voice and expected status $status", async ({ studio, voice, devFlags, status }) => {
    const home = await mkdtemp(join(tmpdir(), "voice-studio-"));
    const token = "s".repeat(48);
    const handle = "test-voice";
    const platform = "https://platform.invalid";
    const snapshotUrl = new URL(`/internal/containers/${handle}/feature-flags`, platform);
    const snapshot = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
      if (String(url) !== snapshotUrl.href) throw new Error("Unexpected request");
      return Response.json({ flags: { studio_v2: studio, studio_v2_voice: voice } });
    });
    try {
      process.env.MATRIX_AUTH_TOKEN = token;
      process.env.MATRIX_USER_ID = "owner";
      const app = new Hono();
      app.use("*", authMiddleware(token));
      const ws = createNodeWebSocket({ app });
      const ctx = {
        app, upgradeWebSocket: ws.upgradeWebSocket, homePath: home, handle,
        env: { NODE_ENV: "test", MATRIX_FLAGS: devFlags, PLATFORM_INTERNAL_URL: platform, UPGRADE_TOKEN: "test-only" },
        ownerId: "owner", ownerIds: ["owner"], requirePrincipal: requireRequestPrincipal,
        optionalPrincipal: getOptionalRequestPrincipal, kysely: null, chatKysely: null, ownerKysely: null,
        pushAdapter: { setDecorator: vi.fn() },
        terminalAgents: { agents: { observeWaits: () => () => undefined }, setOrchestration: vi.fn() },
      } as unknown as StudioV2StartupContext;
      const started = await startStudioV2(ctx, console.warn);
      const createTalk = () => app.request("/api/voice/sessions", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ turnMode: "hands_free", surface: "web_desktop" }),
      });
      try {
        expect(started.started).toEqual(expect.arrayContaining(["ws2-public-api", "ws14-voice"]));
        expect((await app.request("/api/voice/capabilities", { headers: { Authorization: `Bearer ${token}` } })).status)
          .toBe(status === 201 ? 200 : 503);
        const response = await createTalk();
        expect(response.status).toBe(status);
        if (status === 201) {
          const session = CreateVoiceSessionResponseSchema.parse(await response.json());
          await expectSessionDrained(app, ws, token, session, started.close);
        }
        expect(snapshot).toHaveBeenCalledWith(snapshotUrl, expect.anything());
      } finally {
        await started.close();
      }
      expect((await createTalk()).status).toBe(503);
    } finally {
      clearOperationHandlers();
      snapshot.mockRestore();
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
      expect(() => {
        provided!.registerBrief("late-interview");
        provided!.openForRespondent({ principalId: "owner", briefId: "late-interview" });
      }).toThrow(/unavailable/i);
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
