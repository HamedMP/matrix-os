import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { createClerkAuth } from "../../packages/platform/src/clerk-auth.js";
import { insertUserMachine } from "../../packages/platform/src/db.js";
import { createApp } from "../../packages/platform/src/main.js";
import { verifySyncJwt } from "../../packages/platform/src/sync-jwt.js";
import { requestDeviceCode, pollForToken } from "../../packages/sync-client/src/auth/oauth.js";
import { authFilePathForProfile } from "../../packages/sync-client/src/auth/token-store.js";
import { createMcpProfileContext } from "../../packages/sync-client/src/mcp/profile-context.js";
import { createTestPlatformDb } from "./native-platform-db-test-helper.js";
import { JWT_SECRET, cleanupProxyRoutingTest, stubOrchestrator } from "./proxy-routing-test-utils.js";

const config = { platformUrl: "https://app.matrix-os.com", clientId: "matrixos-cli" };

async function approveLogin(app: ReturnType<typeof createApp>, dir: string) {
  const code = await requestDeviceCode(config);
  const page = await app.request("/auth/device?user_code=" + code.userCode);
  const csrf = page.headers.get("set-cookie")?.match(/device_csrf=([^;]+)/)?.[1] ?? "";
  const approval = await app.request("/auth/device/approve", {
    method: "POST",
    headers: {
      authorization: "Bearer clerk-test",
      cookie: "device_csrf=" + csrf,
      "content-type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({ userCode: code.userCode, csrf, runtimeSlot: "primary" }).toString(),
  });
  expect(approval.status).toBe(200);
  return pollForToken(config, code.deviceCode, 0, code.expiresIn, authFilePathForProfile("cloud", dir));
}

it("rejects an expired legacy device grant and restores the same computer after a fresh approval", async () => {
  const { db } = await createTestPlatformDb();
  const dir = await mkdtemp(join(tmpdir(), "matrix-cli-boundary-"));
  try {
    vi.stubEnv("PLATFORM_JWT_SECRET", JWT_SECRET);
    vi.stubEnv("MATRIX_API_ORIGIN", "https://api.matrix-os.com");
    vi.stubEnv("NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", "pk_test_device_routes");
    for (const [i, slot] of ["primary", "dev"].entries()) {
      await insertUserMachine(db, {
        machineId: "machine-" + slot, clerkUserId: "user_alice", runtimeSlot: slot,
        handle: i ? "alice-dev" : "alice", status: "running", publicIPv4: "203.0.113." + (10 + i),
        provisionedAt: "2026-10-12T00:00:00.000Z",
      });
    }
    const app = createApp({
      db, orchestrator: stubOrchestrator(),
      clerkAuth: createClerkAuth({
        verifyToken: async token => {
          if (token !== "clerk-test") throw new Error("Not a test session");
          return { sub: "user_alice" };
        },
      }),
    });
    vi.useFakeTimers({ toFake: ["Date"] });
    const requests: Array<[string, number]> = [];
    // Transport stays in-process. Keep both producers and the CLI's on-disk consumer real.
    vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
      const url = new URL(input);
      const headers = new Headers(init?.headers);
      headers.set("host", url.host);
      const res = await app.request(url.pathname + url.search, { ...init, headers });
      requests.push([url.pathname, res.status]);
      return res;
    });
    const auth = await approveLogin(app, dir);
    const claims = await verifySyncJwt(auth.accessToken, { secret: JWT_SECRET });
    expect(claims.exp - claims.iat).toBe(86400);
    const connect = () => createMcpProfileContext({ configDir: dir, profileName: "cloud" }).resolveRuntime("dev");
    const rt = await connect();
    expect(rt.computer.handle).toBe("alice-dev");
    const selected = await verifySyncJwt(rt.token, { secret: JWT_SECRET });
    expect(selected.exp).toBeLessThanOrEqual(claims.exp);
    expect(selected.verified_human_browser).toBeUndefined();

    vi.setSystemTime(auth.expiresAt - 61_000);
    expect((await connect()).computer.handle).toBe("alice-dev");
    vi.setSystemTime(auth.expiresAt - 60_000);
    await expect(connect()).rejects.toMatchObject({ code: "auth_required" });
    expect(requests.slice(-2)).toEqual([["/api/auth/computers", 200], ["/api/auth/runtime-selection", 401]]);

    vi.setSystemTime(auth.expiresAt);
    const count = requests.length;
    await expect(connect()).rejects.toMatchObject({ code: "auth_required" });
    expect(requests).toHaveLength(count);
    await approveLogin(app, dir);
    expect((await connect()).computer.handle).toBe("alice-dev");
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    await cleanupProxyRoutingTest(db);
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true, force: true });
  }
}, 30_000);
