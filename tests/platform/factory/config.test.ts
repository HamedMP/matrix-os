/** Platform factory config (spec 2730 D6): complete secrets enable a group; non-secret settings have code defaults; anything missing answers 503 factory_unavailable. */
import { generateKeyPairSync } from "node:crypto";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import {
  createFactoryUnavailableResponder,
  parsePlatformFactoryConfig,
} from "../../../packages/platform/src/factory/config.js";

const key = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const full = (overrides: Record<string, string | undefined> = {}): NodeJS.ProcessEnv => ({
  PLATFORM_SECRET: "p".repeat(40),
  MATRIX_FACTORY_GITHUB_APP_ID: "777",
  MATRIX_FACTORY_GITHUB_APP_PRIVATE_KEY: key,
  MATRIX_FACTORY_GITHUB_WEBHOOK_SECRET: "w".repeat(32),
  MATRIX_FACTORY_GITHUB_SOURCES: JSON.stringify({ user_owner1: [{ repo: "HamedMP/matrix-os", installationId: 42 }] }),
  MATRIX_FACTORY_INTERNAL_OWNERS: "user_owner1, user_owner2",
  ...overrides,
});
const secretsOnly = (): NodeJS.ProcessEnv => full({ MATRIX_FACTORY_GITHUB_SOURCES: undefined, MATRIX_FACTORY_INTERNAL_OWNERS: undefined });

describe("parsePlatformFactoryConfig", () => {
  // Fault: the factory needs non-secret env vars on the deploy, or the complete secret set is not picked up.
  it("enables every group from the secrets alone and applies code defaults", () => {
    const config = parsePlatformFactoryConfig(secretsOnly());
    expect(config.invalid).toEqual([]);
    expect(config.relay?.platformSecret).toBe("p".repeat(40));
    expect(config.github).toMatchObject({ appId: "777", botLoginOverride: null, seedSources: [] });
    expect([...config.github!.allowedAccounts]).toEqual(["hamedmp", "finnaai"]);
    expect(config.provisioning).toEqual({ computerLimit: 3, serverType: "cpx42" });
    expect(config.fallbackOwners.size).toBe(0);
  });

  // Fault: the optional overrides and the dev fallback are ignored, or the seed loses an owner's repo.
  it("reads optional overrides, the fallback owner list and the repo seed", () => {
    const config = parsePlatformFactoryConfig(full({
      MATRIX_FACTORY_GITHUB_BOT_LOGIN: "my-factory[bot]", MATRIX_FACTORY_GITHUB_ALLOWED_ACCOUNTS: "Acme, other-org",
      MATRIX_FACTORY_INTERNAL_COMPUTER_LIMIT: "5", MATRIX_FACTORY_SERVER_TYPE: "CPX52",
    }));
    expect(config.invalid).toEqual([]);
    expect(config.github?.botLoginOverride).toBe("my-factory[bot]");
    expect([...config.github!.allowedAccounts]).toEqual(["acme", "other-org"]);
    expect(config.github?.seedSources).toEqual([{ ownerClerkUserId: "user_owner1", repo: "HamedMP/matrix-os", installationId: 42 }]);
    expect([...config.fallbackOwners]).toEqual(["user_owner1", "user_owner2"]);
    expect(config.provisioning).toEqual({ computerLimit: 5, serverType: "cpx52" });
  });

  // Fault: an absent feature counts as broken config, a half-configured secret set turns GitHub on, or a bad optional value turns it off.
  it("leaves absent groups off silently and reports invalid values by name only", () => {
    const none = parsePlatformFactoryConfig({ PLATFORM_SECRET: "p".repeat(40) });
    expect(none).toMatchObject({ github: null, invalid: [] });
    for (const [name, value] of [
      ["MATRIX_FACTORY_GITHUB_APP_PRIVATE_KEY", "not a key"],
      ["MATRIX_FACTORY_GITHUB_WEBHOOK_SECRET", "short"],
      ["MATRIX_FACTORY_GITHUB_APP_ID", undefined],
      ["MATRIX_FACTORY_GITHUB_BOT_LOGIN", "not-a-bot"],
    ] as const) {
      const config = parsePlatformFactoryConfig(full({ [name]: value }));
      expect(config.github, name).toBeNull();
      expect(config.invalid).toContain(name);
      for (const reported of config.invalid) expect(reported).toMatch(/^MATRIX_FACTORY_[A-Z_]+$/);
    }
    for (const [name, value] of [
      ["MATRIX_FACTORY_GITHUB_SOURCES", "{"],
      ["MATRIX_FACTORY_GITHUB_SOURCES", JSON.stringify({ user_owner1: [{ repo: "../etc", installationId: 1 }] })],
      ["MATRIX_FACTORY_GITHUB_SOURCES", JSON.stringify({ a_1: [{ repo: "x/y", installationId: 1 }], b_2: [{ repo: "X/Y", installationId: 2 }] })],
      ["MATRIX_FACTORY_GITHUB_ALLOWED_ACCOUNTS", "bad login!"],
    ] as const) {
      const config = parsePlatformFactoryConfig(full({ [name]: value }));
      expect(config.github, name).not.toBeNull();
      expect(config.invalid).toEqual([name]);
    }
    expect(parsePlatformFactoryConfig(full({ MATRIX_FACTORY_INTERNAL_COMPUTER_LIMIT: "0" })).provisioning).toBeNull();
    expect(parsePlatformFactoryConfig(full({ MATRIX_FACTORY_SERVER_TYPE: "cpx22" })).provisioning).toBeNull();
    const badOwners = parsePlatformFactoryConfig(full({ MATRIX_FACTORY_INTERNAL_OWNERS: "bad owner" }));
    expect(badOwners.fallbackOwners.size).toBe(0);
    expect(badOwners.invalid).toEqual(["MATRIX_FACTORY_INTERNAL_OWNERS"]);
  });

  // Fault: without the platform secret, GitHub or provisioning hand out material they cannot scope.
  it("disables every group without the platform secret", () => {
    expect(parsePlatformFactoryConfig(full({ PLATFORM_SECRET: undefined }))).toMatchObject({ relay: null, github: null, provisioning: null });
  });
});

describe("createFactoryUnavailableResponder", () => {
  // Fault: missing config answers 404 (looks like missing data) or logs on every request.
  it("answers 503 factory_unavailable and logs once per group", async () => {
    const log = vi.fn();
    const app = new Hono();
    const mount = createFactoryUnavailableResponder(log);
    mount(app, "github", ["/internal/factory/github-token", "/webhooks/factory/github"]);
    for (let i = 0; i < 3; i += 1) {
      const response = await app.request("/internal/factory/github-token", { method: "POST" });
      expect(response.status).toBe(503);
      expect(await response.json()).toEqual({ error: { code: "factory_unavailable" } });
    }
    expect((await app.request("/webhooks/factory/github", { method: "POST" })).status).toBe(503);
    expect(log).toHaveBeenCalledTimes(1);
  });
});
