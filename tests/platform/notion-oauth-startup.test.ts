import { expect, it, vi } from "vitest";
import { NOTION_AUTHORIZE_PATH, NOTION_CALLBACK_PATH } from "@matrix-os/contracts";
import type { PlatformDB } from "../../packages/platform/src/db.js";
import {
  createPlatformGoogleWorkspace, loadNotionConfig, type GatewayGoogleWorkspaceModule,
} from "../../packages/platform/src/google-workspace-startup.js";
import { isMatrixOAuthCallback, matrixOAuthSignInReturn } from "../../packages/platform/src/integration-public-path.js";

const origin = "https://matrix.example.test";
const env = {
  MATRIX_APP_ORIGIN: origin,
  NOTION_OAUTH_CLIENT_ID: "61e70286-3ebd-4093-8db1-44bfe8796af3",
  NOTION_OAUTH_CLIENT_SECRET: "notion-test",
  NOTION_OAUTH_CALLBACK_URL: origin + NOTION_CALLBACK_PATH,
  NOTION_CREDENTIAL_ENCRYPTION_KEY: Buffer.alloc(32, 25).toString("base64url"),
};

it("accepts only the Matrix app callback and dedicated credentials for Notion", () => {
  expect(loadNotionConfig({})).toBeUndefined();
  expect(loadNotionConfig(env)).toMatchObject({ clientId: env.NOTION_OAUTH_CLIENT_ID, redirectUri: origin + NOTION_CALLBACK_PATH });
  for (const overrides of [
    { NOTION_OAUTH_CLIENT_SECRET: undefined },
    { NOTION_OAUTH_CALLBACK_URL: "https://other.example.test" + NOTION_CALLBACK_PATH },
    { NOTION_OAUTH_CALLBACK_URL: env.NOTION_OAUTH_CALLBACK_URL + "?next=evil" },
    { MCP_CREDENTIAL_ENCRYPTION_KEY: env.NOTION_CREDENTIAL_ENCRYPTION_KEY },
  ]) expect(() => loadNotionConfig({ ...env, ...overrides })).toThrow("Integration configuration unavailable");

  expect(isMatrixOAuthCallback("GET", NOTION_CALLBACK_PATH)).toBe(true);
  expect(isMatrixOAuthCallback("POST", NOTION_CALLBACK_PATH)).toBe(false);
  expect(isMatrixOAuthCallback("GET", NOTION_CALLBACK_PATH + "/")).toBe(false);
  const target = NOTION_AUTHORIZE_PATH + "?state=" + "a".repeat(43);
  expect(matrixOAuthSignInReturn("GET", origin + target)).toBe(target);
  expect(matrixOAuthSignInReturn("GET", origin + target + "&next=evil")).toBeNull();
});

it("resolves Notion consent and retirement only for the selected owner", async () => {
  const createConfiguredGoogleWorkspace = vi.fn<GatewayGoogleWorkspaceModule["createConfiguredGoogleWorkspace"]>()
    .mockResolvedValue({ runtime: { execute: vi.fn(), revoke: vi.fn(), legacyRetired: vi.fn() }, close: vi.fn() });
  const evaluate = vi.fn().mockResolvedValueOnce(undefined).mockResolvedValue(true);
  await createPlatformGoogleWorkspace({ config: { notion: loadNotionConfig(env) }, env, db: {} as PlatformDB, maintenance: false,
    module: { createConfiguredGoogleWorkspace }, users: { getUserById: async id => id === "selected" ? { clerk_id: "user_notion" } : null },
    flags: { configured: true, evaluate, onFlagChange: vi.fn(), shutdown: vi.fn() } });
  const { isEnabled, isLegacyRetired } = createConfiguredGoogleWorkspace.mock.calls[0]![0];
  expect(await isEnabled("another", "notion")).toBe(false);
  expect(await isEnabled("selected", "notion")).toBe(false);
  expect(await isEnabled("selected", "notion")).toBe(true);
  expect(await isLegacyRetired("selected", "notion")).toBe(true);
  expect(evaluate.mock.calls).toEqual([
    ["notion-matrix-oauth", { distinctId: "user_notion" }],
    ["notion-matrix-oauth", { distinctId: "user_notion" }],
    ["notion-pipedream-retired", { distinctId: "user_notion" }],
  ]);
});
