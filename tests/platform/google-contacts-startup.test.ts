import { describe, expect, it, vi } from "vitest";
import type { PlatformDB } from "../../packages/platform/src/db.js";
import { createPlatformGoogleWorkspace, loadGoogleWorkspaceConfig,
  type GatewayGoogleWorkspaceModule } from "../../packages/platform/src/google-workspace-startup.js";

const clientId = "407-contacts.apps.googleusercontent.com";
const env = {
  MATRIX_APP_ORIGIN: "https://matrix.example.test",
  GOOGLE_CONTACTS_OAUTH_CLIENT_ID: clientId,
  GOOGLE_CONTACTS_OAUTH_CLIENT_SECRET: "contacts-fixture-secret",
  GOOGLE_WORKSPACE_OAUTH_CALLBACK_URL: "https://matrix.example.test/api/integrations/google-workspace/oauth/callback",
  GOOGLE_WORKSPACE_CREDENTIAL_ENCRYPTION_KEY: Buffer.alloc(32, 24).toString("base64url"),
};

describe("Google Contacts OAuth installation", () => {
  it("fails closed and evaluates the independent consent and retirement flags for the owner", async () => {
    const config = loadGoogleWorkspaceConfig(env);
    expect(config).toMatchObject({ contactsClientId: clientId, contactsClientSecret: "contacts-fixture-secret" });
    if (!config) throw new Error("Missing test configuration");
    const createConfiguredGoogleWorkspace = vi.fn<GatewayGoogleWorkspaceModule["createConfiguredGoogleWorkspace"]>()
      .mockResolvedValue({ runtime: { execute: vi.fn(), revoke: vi.fn(), legacyRetired: vi.fn() }, close: vi.fn() });
    const evaluate = vi.fn().mockResolvedValueOnce(undefined).mockResolvedValue(true);
    await createPlatformGoogleWorkspace({ config: { googleDrive: config }, env, db: {} as PlatformDB, maintenance: false,
      module: { createConfiguredGoogleWorkspace }, users: { getUserById: async () => ({ clerk_id: "user_contacts" }) },
      flags: { configured: true, evaluate, onFlagChange: vi.fn(), shutdown: vi.fn() } });
    const { isEnabled, isLegacyRetired } = createConfiguredGoogleWorkspace.mock.calls[0]![0];
    expect(await isEnabled("owner", "google_contacts")).toBe(false);
    expect(await isEnabled("owner", "google_contacts")).toBe(true);
    expect(await isLegacyRetired("owner", "google_contacts")).toBe(true);
    expect(await isEnabled("owner", "google_docs")).toBe(false);
    expect(evaluate.mock.calls).toEqual([
      ["google-contacts-matrix-oauth", { distinctId: "user_contacts" }],
      ["google-contacts-matrix-oauth", { distinctId: "user_contacts" }],
      ["google-contacts-pipedream-retired", { distinctId: "user_contacts" }],
    ]);
  });

  it.each([
    { GOOGLE_DRIVE_OAUTH_CLIENT_ID: "407-drive.apps.googleusercontent.com", GOOGLE_DRIVE_OAUTH_CLIENT_SECRET: "drive-fixture-secret" },
    { GOOGLE_CALENDAR_OAUTH_CLIENT_ID: "407-calendar.apps.googleusercontent.com", GOOGLE_CALENDAR_OAUTH_CLIENT_SECRET: "calendar-fixture-secret" },
    { GOOGLE_DOCS_OAUTH_CLIENT_ID: "407-docs.apps.googleusercontent.com", GOOGLE_DOCS_OAUTH_CLIENT_SECRET: "docs-fixture-secret" },
    { GOOGLE_SHEETS_OAUTH_CLIENT_ID: "407-sheets.apps.googleusercontent.com", GOOGLE_SHEETS_OAUTH_CLIENT_SECRET: "sheets-fixture-secret" },
    { GMAIL_OAUTH_CLIENT_ID: "407-gmail.apps.googleusercontent.com" },
    { GOOGLE_CONTACTS_OAUTH_CLIENT_SECRET: undefined },
    { GOOGLE_CONTACTS_OAUTH_CLIENT_SECRET: env.GOOGLE_WORKSPACE_CREDENTIAL_ENCRYPTION_KEY },
  ])("rejects Contacts credentials that are incomplete, share a project, or reuse the encryption key", overrides => {
    expect(() => loadGoogleWorkspaceConfig({ ...env, ...overrides })).toThrow("Workspace integration configuration unavailable");
  });
});
