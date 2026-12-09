import { createHmac } from "node:crypto";
import { Hono } from "hono";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { authMiddleware } from "../../../packages/gateway/src/auth.js";
import { requireRequestPrincipal } from "../../../packages/gateway/src/request-principal.js";
import { mountAgentOrchestration, type AgentOrchestrationMount } from "../../../packages/gateway/src/server/agents-routes.js";
import { issueSyncJwt } from "../../../packages/platform/src/sync-jwt.js";
import { createAgentsTestDb, OWNER } from "./support.js";

const RUNTIME_TOKEN = "test-gateway-runtime-bearer";
const LOCAL_TOKEN = "c".repeat(64);
const JWT_SECRET = "test-platform-jwt-secret-at-least-32-characters";
const DEVICE = "x-matrix-verified-human-device";
const NATIVE = "x-matrix-native-app-session";
const UNVERIFIED = "x-matrix-human-unverified";
const UUID = "00000000-0000-4000-8000-000000000abc";
const APPROVAL_DECIDE = `/api/agents/approvals/${UUID}/decision`;
const APPROVAL_REVOKE = `/api/agents/approvals/${UUID}/revoke`;
const DECISION_CHOOSE = `/api/agents/decisions/${UUID}/choose`;
const nowSeconds = () => Math.floor(Date.now() / 1000);

// WS-15 wire format from setVerifiedHumanDeviceProxyHeader at 51a173a653.
function deviceProof({ client = "matrix-os-desktop", exp = String(nowSeconds() + 600), userId = OWNER, key = RUNTIME_TOKEN } = {}) {
  const digest = createHmac("sha256", key).update(`matrix-human-device:v1\0${userId}\0${client}\0${exp}`).digest("hex");
  return `${client}.${exp}.${digest}`;
}

function proxiedHeaders(proof: string): Record<string, string> {
  return {
    Authorization: `Bearer ${RUNTIME_TOKEN}`,
    "x-platform-user-id": OWNER,
    "x-platform-verified": createHmac("sha256", RUNTIME_TOKEN).update(OWNER).digest("hex"),
    [NATIVE]: "1",
    [DEVICE]: proof,
  };
}

// A 400 invalid_request means the human gate let the malformed body reach validation.
// A 403 forbidden means authorization stopped it before the human could answer.
describe("platform-signed desktop proofs on agent routes", () => {
  const app = new Hono();
  let fixture: Awaited<ReturnType<typeof createAgentsTestDb>>;
  let mount: AgentOrchestrationMount;

  beforeAll(async () => {
    fixture = await createAgentsTestDb();
    app.use("*", authMiddleware(RUNTIME_TOKEN, { localTerminalAgentToken: () => LOCAL_TOKEN }));
    mount = mountAgentOrchestration({
      app,
      upgradeWebSocket: (() => () => new Response(null)) as never,
      db: fixture.db,
      ownerIds: [OWNER],
      getPrincipal: (c) => requireRequestPrincipal(c, { configuredUserId: OWNER, isTrustedSingleUserGateway: true }),
      env: { MATRIX_FLAGS: "all", NODE_ENV: "production" },
    });
  });

  afterEach(() => vi.unstubAllEnvs());
  afterAll(async () => {
    await mount?.close();
    await fixture?.close();
  });

  function post(path: string, headers: Record<string, string>, remoteAddress = "203.0.113.9") {
    return app.request(path, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: "{oops",
    }, { incoming: { socket: { remoteAddress } } });
  }

  it.each([APPROVAL_DECIDE, APPROVAL_REVOKE, DECISION_CHOOSE])("accepts a signed Electron proof on %s", async (path) => {
    const response = await post(path, proxiedHeaders(deviceProof()));
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: "invalid_request" });
  });

  it("accepts a verified macOS proof even when the native session is marked human-unverified", async () => {
    const response = await post(DECISION_CHOOSE, { ...proxiedHeaders(deviceProof({ client: "matrix-os-macos" })), [UNVERIFIED]: "1" });
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: "invalid_request" });
  });

  it.each([
    ["unknown client", () => deviceProof({ client: "matrixos-cli" })],
    ["expired", () => deviceProof({ exp: String(nowSeconds() - 1) })],
    ["expires now", () => deviceProof({ exp: String(nowSeconds()) })],
    ["tampered hex", () => deviceProof().replace(/[0-9a-f]$/, (digit) => digit === "0" ? "1" : "0")],
    ["another user", () => deviceProof({ userId: "another_user" })],
    ["another key", () => deviceProof({ key: "another-runtime-bearer" })],
    ["missing expiry", () => deviceProof({ exp: "" })],
    ["non-decimal expiry", () => deviceProof({ exp: "9e9" })],
    ["extra dot", () => `${deviceProof()}.extra`],
    ["short digest", () => deviceProof().slice(0, -1)],
    ["uppercase hex", () => deviceProof().replace(/[0-9a-f]{64}$/, (digest) => digest.toUpperCase())],
  ] as const)("refuses a native session with a %s proof", async (_reason, proof) => {
    const response = await post(DECISION_CHOOSE, proxiedHeaders(proof()));
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({ error: "forbidden" });
  });

  it("still refuses a native session with both markers and a proof for another user", async () => {
    const headers = proxiedHeaders(deviceProof({ userId: "another_user" }));
    expect((await post(DECISION_CHOOSE, { ...headers, [UNVERIFIED]: "1" })).status).toBe(403);
  });

  it("requires the platform user proof as well as the device proof", async () => {
    const headers = proxiedHeaders(deviceProof());
    delete headers["x-platform-verified"];
    expect((await post(DECISION_CHOOSE, headers)).status).toBe(403);
  });

  it("ignores a valid device proof on browser requests without the native marker", async () => {
    const headers = proxiedHeaders(deviceProof());
    delete headers[NATIVE];
    expect((await post(DECISION_CHOOSE, headers)).status).toBe(400);
    expect((await post(DECISION_CHOOSE, { ...headers, [UNVERIFIED]: "1" })).status).toBe(403);
  });

  it("ignores the proxy proof when a direct CLI JWT authenticates the request", async () => {
    vi.stubEnv("PLATFORM_JWT_SECRET", JWT_SECRET);
    vi.stubEnv("PLATFORM_JWT_PUBLIC_KEY", undefined);
    vi.stubEnv("MATRIX_HANDLE", "owner-agents");
    vi.stubEnv("MATRIX_RUNTIME_SLOT", "primary");
    const { token } = await issueSyncJwt({
      secret: JWT_SECRET, clerkUserId: OWNER, handle: "owner-agents", gatewayUrl: "https://example.test",
      sessionProvenance: "clerk-device",
    });
    const headers = { ...proxiedHeaders(deviceProof()), Authorization: `Bearer ${token}` };
    expect((await post(DECISION_CHOOSE, headers)).status).toBe(403);
  });

  it("ignores the proxy proof on a loopback terminal-token request", async () => {
    const headers = { Authorization: `Bearer ${LOCAL_TOKEN}`, [NATIVE]: "1", [DEVICE]: deviceProof() };
    expect((await post("/api/agents/decisions", headers, "127.0.0.1")).status).toBe(400);
    expect((await post(DECISION_CHOOSE, headers, "127.0.0.1")).status).toBe(401);
  });
});
