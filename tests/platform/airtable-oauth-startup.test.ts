import { expect, it, vi } from "vitest";
import { AIRTABLE_CALLBACK_PATH } from "@matrix-os/contracts";
import type { PlatformDB } from "../../packages/platform/src/db.js";
import {
  createPlatformGoogleWorkspace, loadAirtableConfig, type GatewayGoogleWorkspaceModule,
} from "../../packages/platform/src/google-workspace-startup.js";

const origin = "https://matrix.example.test";
const env = {
  MATRIX_APP_ORIGIN: origin,
  AIRTABLE_OAUTH_CLIENT_ID: "fixture-airtable-app",
  AIRTABLE_OAUTH_CLIENT_SECRET: "airtable-fixture-secret",
  AIRTABLE_OAUTH_CALLBACK_URL: origin + AIRTABLE_CALLBACK_PATH,
  AIRTABLE_CREDENTIAL_ENCRYPTION_KEY: Buffer.alloc(32, 24).toString("base64url"),
};

it("accepts only a complete Airtable client with a dedicated key and the Matrix application callback", () => {
  expect(loadAirtableConfig({})).toBeUndefined();
  expect(loadAirtableConfig(env)).toEqual({ clientId: env.AIRTABLE_OAUTH_CLIENT_ID,
    clientSecret: env.AIRTABLE_OAUTH_CLIENT_SECRET, redirectUri: env.AIRTABLE_OAUTH_CALLBACK_URL,
    encryptionKey: env.AIRTABLE_CREDENTIAL_ENCRYPTION_KEY });
  for (const overrides of [
    { AIRTABLE_OAUTH_CLIENT_SECRET: undefined },
    { AIRTABLE_OAUTH_CALLBACK_URL: "https://other.example.test" + AIRTABLE_CALLBACK_PATH },
    { AIRTABLE_OAUTH_CALLBACK_URL: env.AIRTABLE_OAUTH_CALLBACK_URL + "?next=other" },
    { NOTION_CREDENTIAL_ENCRYPTION_KEY: env.AIRTABLE_CREDENTIAL_ENCRYPTION_KEY },
  ]) expect(() => loadAirtableConfig({ ...env, ...overrides })).toThrow("Integration configuration unavailable");
});

it("uses separate consent and retirement flags that fail closed for unconfigured Airtable and unknown owners", async () => {
  const createConfiguredGoogleWorkspace = vi.fn<GatewayGoogleWorkspaceModule["createConfiguredGoogleWorkspace"]>()
    .mockResolvedValue({ runtime: { execute: vi.fn(), revoke: vi.fn(), legacyRetired: vi.fn() }, close: vi.fn() });
  const evaluate = vi.fn().mockResolvedValueOnce(undefined).mockResolvedValue(true);
  const dependency = { env, db: {} as PlatformDB, maintenance: false,
    module: { createConfiguredGoogleWorkspace }, users: { getUserById: async (id: string) => id === "selected" ? { clerk_id: "user_airtable" } : null },
    flags: { configured: true, evaluate, onFlagChange: vi.fn(), shutdown: vi.fn() } };
  await createPlatformGoogleWorkspace({ ...dependency, config: {} });
  const missing = createConfiguredGoogleWorkspace.mock.calls[0]![0];
  expect(await missing.isEnabled("selected", "airtable")).toBe(false);
  expect(await missing.isLegacyRetired("selected", "airtable")).toBe(false);
  await createPlatformGoogleWorkspace({ ...dependency, config: { airtable: loadAirtableConfig(env) } });
  const { isEnabled, isLegacyRetired } = createConfiguredGoogleWorkspace.mock.calls[1]![0];
  expect(await isEnabled("another", "airtable")).toBe(false);
  expect(await isEnabled("selected", "airtable")).toBe(false);
  expect(await isEnabled("selected", "airtable")).toBe(true);
  expect(await isLegacyRetired("selected", "airtable")).toBe(true);
  expect(evaluate.mock.calls).toEqual([
    ["airtable-matrix-oauth", { distinctId: "user_airtable" }],
    ["airtable-matrix-oauth", { distinctId: "user_airtable" }],
    ["airtable-pipedream-retired", { distinctId: "user_airtable" }],
  ]);
});
