import { describe, expect, it } from "vitest";
import { resolveBrowserSetupOwner } from "../../packages/gateway/src/browser-lab/setup.js";
import { createGatewayAllowedOriginController } from "../../packages/gateway/src/server/browser-setup-origin.js";
import { resolveWebSocketOriginPolicy } from "../../packages/gateway/src/server/websocket-origin-gate.js";

// Spec 2707: connecting a self-hosted computer (spec 2701) to a Matrix account
// replaces its self-host ids with the platform machine id, Clerk owner and an
// owned-* slot, and the platform forwards the browser's app origin unchanged.
const connected = {
  MATRIX_SELF_HOSTED: "1", MATRIX_SUBSTRATE: "owned", MATRIX_HANDLE: "alice", MATRIX_RUNTIME_SLOT: "owned-0a1b2c3d",
  MATRIX_MACHINE_ID: "4f7c2d1e-5a6b-4c3d-8e9f-0a1b2c3d4e5f", MATRIX_CLERK_USER_ID: "user_alice", MATRIX_USER_ID: "user_alice",
  MATRIX_ACCESS_MODE: "tailscale", MATRIX_TAILNET_URL: "https://lab.tail1234.ts.net", SHELL_ORIGIN: "https://lab.tail1234.ts.net",
  MATRIX_PUBLIC_APP_URL: "https://app.matrix-os.com",
};

describe("connected self-hosted computer", () => {
  it("keeps Browser setup for the enrolled owner", () => {
    expect(resolveBrowserSetupOwner(connected)).toBe("user_alice");
  });

  it("refuses Browser setup when the enrolled identity is incomplete or mixed with self-host ids", () => {
    for (const overrides of [
      { MATRIX_SUBSTRATE: undefined }, { MATRIX_SUBSTRATE: "vps" }, { MATRIX_RUNTIME_SLOT: "primary" },
      { MATRIX_RUNTIME_SLOT: "owned-../x" }, { MATRIX_USER_ID: "user_other" }, { MATRIX_CLERK_USER_ID: "self-host-alice" },
      { MATRIX_MACHINE_ID: "self-host-alice" }, { MATRIX_SELF_HOSTED: "true" },
    ]) {
      expect(resolveBrowserSetupOwner({ ...connected, ...overrides }), JSON.stringify(overrides)).toBeUndefined();
    }
  });

  it("trusts the platform app origin next to the tailnet origin for browser writes and sockets", () => {
    const controller = createGatewayAllowedOriginController(connected);
    expect(controller.resolve("https://app.matrix-os.com")).toBe("https://app.matrix-os.com");
    expect(controller.resolve("https://lab.tail1234.ts.net")).toBe("https://lab.tail1234.ts.net");
    expect(controller.resolve("https://evil.example.com")).toBeUndefined();
    const policy = resolveWebSocketOriginPolicy(connected, controller);
    expect(policy.enforce).toBe(true);
    expect(policy.isAllowed("https://app.matrix-os.com")).toBe(true);
    expect(policy.isAllowed("https://evil.example.com")).toBe(false);
  });

  it("does not trust the app origin on a computer that is not connected, or from an unsafe setting", () => {
    const standalone = { ...connected, MATRIX_SUBSTRATE: undefined };
    expect(createGatewayAllowedOriginController(standalone).resolve("https://app.matrix-os.com")).toBeUndefined();
    for (const url of ["http://app.matrix-os.com", "https://app.matrix-os.com/path", "https://user@app.matrix-os.com", "not a url"]) {
      expect(createGatewayAllowedOriginController({ ...connected, MATRIX_PUBLIC_APP_URL: url }).resolve("https://app.matrix-os.com"), url)
        .toBeUndefined();
    }
  });
});

// Live preview test (2026-12-05): an owned computer retried collaboration registration
// every ~40 s and the platform answered 401 each time. Spec 2707 keeps owned computers
// out of collaboration homes for v1, so their gateway never registers.
describe("collaboration on a connected computer", () => {
  const platform = { PLATFORM_INTERNAL_URL: "https://app.matrix-os.com", UPGRADE_TOKEN: "u".repeat(64), DATABASE_URL: "postgres://matrix@127.0.0.1/matrix" };

  it("stays off without registering, and says why", async () => {
    const { loadGatewayCollaborationConfig, describeGatewayCollaborationConfiguration } = await import("../../packages/gateway/src/collaboration/config.js");
    const env = { ...connected, ...platform };
    expect(loadGatewayCollaborationConfig(env)).toBeNull();
    expect(describeGatewayCollaborationConfiguration(env)).toEqual({ configured: false, reason: "disabled_for_machine" });
    expect(loadGatewayCollaborationConfig({ ...env, MATRIX_SUBSTRATE: "vps" })).not.toBeNull();
  });
});

// A public install that connected is recorded as `tunnel` (installer, spec 2707 D15).
describe("tunnel access on a connected computer", () => {
  it("reports tunnel access, not public, and sets up no private-network pairing", async () => {
    const { readPrivateNetworkConfig } = await import("../../packages/gateway/src/private-network/config.js");
    const { createPrivateNetworkRuntime } = await import("../../packages/gateway/src/server/private-network-runtime.js");
    const env = { ...connected, MATRIX_ACCESS_MODE: "tunnel" };
    expect(readPrivateNetworkConfig(env).accessMode).toBe("tunnel");
    // Any use of the owner database would mean pairing tables were being created.
    const touched: string[] = [];
    const db = new Proxy({}, { get: (_target, key) => { touched.push(String(key)); throw new Error("database touched"); } });
    const runtime = await createPrivateNetworkRuntime({ env, homePath: "/nonexistent", db: db as never });
    runtime.close();
    expect(touched).toEqual([]);
  });
});
