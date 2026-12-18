import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { buildCustomMcpProjectionUrl } from "../../packages/platform/src/custom-mcp-projection.js";

describe("Custom MCP platform startup wiring", () => {
  it("targets the owner VPS directly instead of unsupported per-handle subdomains", () => {
    expect(buildCustomMcpProjectionUrl({
      status: "running",
      publicIPv4: "8.8.8.8",
    }, "11111111-1111-4111-8111-111111111111")).toBe(
      "https://8.8.8.8:443/api/internal/mcp-projection/11111111-1111-4111-8111-111111111111",
    );
  });

  it("uses the real encryption-key parser and closes the feature-owned database on shutdown or failed startup", async () => {
    const source = await readFile("packages/platform/src/platform-startup.ts", "utf8");
    expect(source).toContain("cryptoModule.parseCustomMcpEncryptionKey(encryptionKeyRaw)");
    expect(source).not.toContain("cryptoModule.loadCustomMcpEncryptionKey");
    expect(source).toContain("await customDb.destroy()");
    expect(source).toMatch(/registerCustomMcpStartupCleanup\(closeCustomMcpDb\);\s*await customDb\.migrate\(\)/);
    expect(source).toMatch(/runPlatformStartupWithCleanup\(registerCleanup\s*=>\s*startPlatformServerWithCleanup\(opts, registerCleanup\)\)/);
  });

  it("allows dynamic OAuth client registration without a static client ID", async () => {
    const source = await readFile("packages/platform/src/platform-startup.ts", "utf8");
    expect(source).not.toContain("!oauthClientId || !oauthRedirectUri");
    expect(source).not.toContain("Custom MCP requires MCP_OAUTH_CLIENT_ID");
    expect(source).toContain("clientId: oauthClientId");
    // Preset brokers get the org-policy-governed broker (spec 2691), never the raw one.
    expect(source).toContain("createGranolaPresetBroker({ broker: governedBroker, oauth: oauthManager })");
    expect(source).toContain("createManagedOAuthPresetBroker({ broker: governedBroker, oauth: {");
    expect(source).toContain("start: (userId, serverId, options) => oauthManager.start(userId, serverId, options)");
  });

  it("registers the built approval route with the Platform-owned store and proof verifier", async () => {
    const source = await readFile("packages/platform/src/platform-startup.ts", "utf8");
    expect(source).toContain("../../gateway/dist/integrations/custom-mcp/approval-routes.js");
    expect(source).toMatch(/createCustomMcpApprovalRoutes\(createInternalCustomMcpApprovalRouteOptions\(\{[\s\S]*db: customDb,[\s\S]*broker,[\s\S]*platformSecret,[\s\S]*resolveUserId: resolveCustomMcpUserId/);
    expect(source).toContain("internalCustomMcpApprovalRoutes,");
  });

  // Fault: Matrix-owned apps are parsed but never reach the OAuth manager or one route set.
  it("hands the startup-parsed Matrix OAuth apps to the OAuth manager and both route sets", async () => {
    const source = await readFile("packages/platform/src/platform-startup.ts", "utf8");
    expect(source).toContain("../../gateway/dist/integrations/custom-mcp/catalog-presets.js");
    expect(source.match(/RegisteredMcpOAuthClients\.fromEnv\(process\.env\)/g)).toHaveLength(1);
    expect(source).toContain("registeredClients: registeredMcpOAuthClients");
    expect(source.match(/catalog: registeredMcpOAuthClients/g)).toHaveLength(2);
  });
});
