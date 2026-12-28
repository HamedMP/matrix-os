import { generateKeyPairSync } from "node:crypto";
import { SignJWT } from "jose";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ClerkAuth } from "../../packages/platform/src/clerk-auth.js";
import { loadPlatformClerkAuth } from "../../packages/platform/src/clerk-auth-startup.js";
import { MATRIX_PAGE_ORIGIN } from "../../packages/platform/src/clerk-parties.js";
import { createApp } from "../../packages/platform/src/main.js";
import { restrictClerkAuthToPilot } from "../../packages/platform/src/pilot-cohort-access.js";
import { APP_SESSION_COOKIE } from "../../packages/platform/src/session-cookies.js";
import { issueSyncJwt } from "../../packages/platform/src/sync-jwt.js";
import { insertUserMachine, type PlatformDB } from "../../packages/platform/src/db.js";
import { cleanupProxyRoutingTest, JWT_SECRET, setupProxyRoutingTest, stubOrchestrator } from "./proxy-routing-test-utils.js";

// The real Clerk verifier with a made-up key pair: signature, times and claims are checked as in production.
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const environment = {
  CLERK_JWT_KEY: publicKey.export({ type: "spki", format: "pem" }).toString(),
  NEXT_PUBLIC_MATRIX_APP_URL: "https://app.matrix-os.com",
  MATRIX_API_ORIGIN: "https://api.matrix-os.com",
  MATRIX_APP_DOMAIN_HOSTS: "app.matrix-os.com",
  MATRIX_CODE_DOMAIN_HOSTS: "code.matrix-os.com",
};
/** A Clerk session token. `page` is what Clerk writes for the Origin of the browser that asked for it. */
const sessionToken = (page?: string) => new SignJWT({ sid: "sess_fixture", ...(page === undefined ? {} : { azp: page }) })
  .setProtectedHeader({ alg: "RS256", typ: "JWT", kid: "ins_fixture" }).setIssuer("https://clerk.matrix-os.com").setSubject("user_alice")
  .setIssuedAt().setNotBefore("0s").setExpirationTime("60s").sign(privateKey);

const app = "https://app.matrix-os.com";
type Caller = [name: string, carrier: "bearer" | "cookie", page: string | undefined];
const accepted: Caller[] = [
  ["the web app, with its cookie", "cookie", app],
  ["the web app's own requests", "bearer", app],
  ["the page that approves the desktop app, Studio and the command line", "bearer", app],
  ["a PR computer opened on app.matrix-os.com", "cookie", app],
  ["the sign-in page on the API address", "bearer", "https://api.matrix-os.com"],
  ["the sign-in page on the code address", "cookie", "https://code.matrix-os.com"],
  ["the phone app, which has no page", "bearer", undefined],
  ["the PR checks, whose sign-in Clerk's server API made", "bearer", undefined],
  ["a browser cookie Clerk made during a redirect, without a page", "cookie", undefined],
];
const unlisted: Caller[] = [
  ["another site", "bearer", "https://other.example"],
  ["another site, by cookie", "cookie", "https://other.example"],
  ["another Matrix page", "cookie", "https://make.matrix-os.com"],
  ["a look-alike host", "bearer", "https://app.matrix-os.com.other.example"],
  ["a preview platform on production", "bearer", "https://pr-7---matrix-platform-preview-abc-ey.a.run.app"],
];

describe.each(["watch", "enforce"] as const)("who may use a Clerk sign-in: %s", mode => {
  let db: PlatformDB;
  let clerkAuth: ClerkAuth;
  beforeEach(async () => {
    db = await setupProxyRoutingTest();
    vi.stubEnv("PLATFORM_JWT_SECRET", JWT_SECRET);
    vi.spyOn(process.stdout, "write").mockReturnValue(true);
    await insertUserMachine(db, { machineId: "machine-alice", clerkUserId: "user_alice", handle: "alice", runtimeSlot: "primary",
      status: "running", hetznerServerId: 100, publicIPv4: "203.0.113.10", imageVersion: "test", serverType: "cpx22",
      provisionedAt: "2026-01-01T00:00:00.000Z" });
    clerkAuth = (await loadPlatformClerkAuth({ ...environment, ...(mode === "enforce" ? { CLERK_AUTHORIZED_PARTIES_MODE: mode } : {}) }))!;
  });
  afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); await cleanupProxyRoutingTest(db); });

  async function inventoryStatus(headers: Record<string, string>): Promise<number> {
    const platform = createApp({ db, orchestrator: stubOrchestrator(), clerkAuth, platformSecret: "fictional-platform-secret" });
    return (await platform.request("/api/auth/computers", { headers: { host: "app.matrix-os.com", ...headers } })).status;
  }
  const present = async ([, carrier, page]: Caller) => {
    const token = await sessionToken(page);
    return carrier === "bearer" ? { authorization: `Bearer ${token}` } : { cookie: `__session=${token}` };
  };

  it.each(accepted)("lets in %s", async (...caller) => {
    expect(await inventoryStatus(await present(caller))).toBe(200);
  });

  it.each(unlisted)(`${mode === "watch" ? "still lets in" : "refuses"} %s`, async (...caller) => {
    expect(await inventoryStatus(await present(caller))).toBe(mode === "watch" ? 200 : 401);
    const token = await sessionToken(caller[2]);
    expect((await clerkAuth.verifyAndMatchOwner(token, "user_alice")).authenticated).toBe(mode === "watch");
  });

  // The desktop app, Studio, the command line and signed-in browsers carry the platform's own token, not Clerk's.
  it("does not touch the platform's own sign-ins", async () => {
    const { token } = await issueSyncJwt({ secret: JWT_SECRET, clerkUserId: "user_alice", handle: "alice", gatewayUrl: app, sessionProvenance: "clerk-device" });
    expect(await inventoryStatus({ authorization: `Bearer ${token}` })).toBe(200);
    expect(await inventoryStatus({ cookie: `${APP_SESSION_COOKIE}=${token}` })).toBe(200);
  });

  it("lets Matrix.page viewers in only where shared apps ask for them", async () => {
    const token = await sessionToken(MATRIX_PAGE_ORIGIN);
    const pilot = restrictClerkAuthToPilot(clerkAuth, { status: "enabled", allowedClerkIds: ["user_alice"] })!;
    for (const auth of [clerkAuth, pilot]) {
      expect((await auth.verify(token, { alsoFrom: [MATRIX_PAGE_ORIGIN] })).userId).toBe("user_alice");
      expect((await auth.verify(token)).authenticated).toBe(mode === "watch");
    }
  });

  it("gives a refused sign-in no reason that names a page", async () => {
    const result = await clerkAuth.verify(await sessionToken("https://other.example"));
    if (mode === "enforce") expect(result).toEqual({ authenticated: false, error: "Token verification failed" });
    else expect(result.userId).toBe("user_alice");
  });
});

describe("starting the platform", () => {
  beforeEach(() => { vi.spyOn(process.stdout, "write").mockReturnValue(true); });
  afterEach(() => { vi.restoreAllMocks(); });
  it("does not start enforcing with an unusable list", async () => {
    await expect(loadPlatformClerkAuth({ ...environment, CLERK_AUTHORIZED_PARTIES_MODE: "enforce", CLERK_AUTHORIZED_PARTIES: "https://*.matrix-os.com" }))
      .rejects.toThrow("CLERK_AUTHORIZED_PARTIES");
  });
  it("needs no list where Clerk is not configured", async () => {
    expect(await loadPlatformClerkAuth({ CLERK_AUTHORIZED_PARTIES_MODE: "enforce" })).toBeUndefined();
  });
});
