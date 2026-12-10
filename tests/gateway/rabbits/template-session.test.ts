import { createHash, createHmac } from "node:crypto";
import { Hono } from "hono";
import { SignJWT } from "jose";
import { afterEach, describe, expect, it, vi } from "vitest";
import { authMiddleware } from "../../../packages/gateway/src/auth.js";
import { requireRequestPrincipal } from "../../../packages/gateway/src/request-principal.js";
import { createRabbitHarness, FLAGS_ON, OWNER } from "./support.js";

const jwtSecret = "fixture-only-template-session-sync-secret";
const runtimeAuth = "fixture-only-template-runtime-auth";
const syncBearer = "fixture-only-template-store-bearer";
const proofHeader = "x-matrix-rabbit-template-session";
const runtimeSlot = "selected";
const handle = "template-computer";
const machineId = "8b97cfc9-94c5-4581-9ae8-21b48ea8ec93";

let harness: Awaited<ReturnType<typeof createRabbitHarness>> | undefined;
afterEach(async () => { await harness?.close(); harness = undefined; vi.unstubAllEnvs(); });

describe("Rabbit template session admission", () => {
  it("rejects service JWT credentials, and verifies a platform proof for the exact routed owner request", async () => {
    const env = { ...FLAGS_ON, NODE_ENV: "production", MATRIX_USER_ID: OWNER, MATRIX_CLERK_USER_ID: OWNER,
      MATRIX_AUTH_TOKEN: runtimeAuth, PLATFORM_JWT_SECRET: jwtSecret, MATRIX_SYNC_RUNTIME_TOKEN: syncBearer,
      PLATFORM_INTERNAL_URL: "https://platform.fixture.invalid", MATRIX_HANDLE: handle, MATRIX_RUNTIME_SLOT: runtimeSlot, MATRIX_MACHINE_ID: machineId };
    for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
    vi.stubEnv("PLATFORM_JWT_PUBLIC_KEY", undefined);
    let reply: "pass" | "denied" | "wrong-body" | "expired" = "pass";
    const platform = vi.fn<typeof fetch>(async (input, init) => {
      const target = new URL(String(input));
      expect(target).toEqual(new URL(`https://platform.fixture.invalid/internal/containers/${handle}/rabbit-template-sessions/verify?runtimeSlot=${runtimeSlot}`));
      const headers = new Headers(init?.headers);
      expect(headers.get("authorization")).toBe(`Bearer ${syncBearer}`);
      expect(headers.get(proofHeader)).toBe("fixture-owner-proof");
      const tuple = JSON.parse(String(init?.body));
      expect(tuple).toEqual({ ownerId: OWNER, machineId, runtimeSlot, method: "POST",
        path: "/api/rabbits/templates/import-file", query: "?clientRequestId=req_file_test",
        bodySha256: createHash("sha256").update("{}").digest("hex") });
      if (reply === "denied") return Response.json({ error: "forbidden" }, { status: 403 });
      return Response.json({ verified: { ...tuple, expiresAt: Date.now() + (reply === "expired" ? -1 : 15_000),
        ...(reply === "wrong-body" ? { bodySha256: "1".repeat(64) } : {}) } });
    });
    harness = await createRabbitHarness({ env, getPrincipal: requireRequestPrincipal, templateStoreFetch: platform });
    const app = new Hono();
    app.use("*", authMiddleware(runtimeAuth));
    app.route("/", harness.rabbits.routes);
    const serviceJwt = await new SignJWT({ handle, runtime_slot: runtimeSlot, gateway_url: "https://test.invalid" })
      .setSubject(OWNER).setIssuer("matrix-os-platform").setAudience("matrix-os-sync").setIssuedAt().setExpirationTime("5m")
      .setProtectedHeader({ alg: "HS256" }).sign(new TextEncoder().encode(jwtSecret));
    const proxyHeaders = { authorization: `Bearer ${runtimeAuth}`, "x-platform-user-id": OWNER,
      "x-platform-verified": createHmac("sha256", runtimeAuth).update(OWNER).digest("hex") };
    const path = "/api/rabbits/templates/import-file?clientRequestId=req_file_test";
    const request = (headers: Record<string, string>) => app.request(path, { method: "POST", body: "{}", headers });

    expect((await request({ authorization: `Bearer ${serviceJwt}`, [proofHeader]: "fixture-owner-proof" })).status).toBe(403);
    expect((await request(proxyHeaders)).status).toBe(403);
    expect(platform).not.toHaveBeenCalled();
    const proven = { ...proxyHeaders, [proofHeader]: "fixture-owner-proof" };
    for (const failure of ["denied", "wrong-body", "expired"] as const) {
      reply = failure;
      expect((await request(proven)).status).toBe(403);
    }
    reply = "pass";
    // The verified request reaches document validation, which rejects this empty fixture.
    expect((await request(proven)).status).toBe(400);
    expect(platform).toHaveBeenCalledTimes(4);
  });
});
