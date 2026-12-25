import { describe, expect, it, vi } from "vitest";
import type { PlatformDB } from "../../packages/platform/src/db.js";
import type { ServerFeatureFlags } from "../../packages/platform/src/feature-flags/server-flags.js";
import { createPlatformGoogleWorkspace, loadGoogleWorkspaceConfig,
  type GatewayGoogleWorkspaceModule } from "../../packages/platform/src/google-workspace-startup.js";

const calendarClientId = "123-calendar.apps.googleusercontent.com";
const driveClientId = "456-drive.apps.googleusercontent.com";
const env = {
  MATRIX_APP_ORIGIN: "https://matrix.example.test",
  GOOGLE_CALENDAR_OAUTH_CLIENT_ID: calendarClientId,
  GOOGLE_CALENDAR_OAUTH_CLIENT_SECRET: "calendar-fixture-secret",
  GOOGLE_WORKSPACE_OAUTH_CALLBACK_URL: "https://matrix.example.test/api/integrations/google-workspace/oauth/callback",
  GOOGLE_WORKSPACE_CREDENTIAL_ENCRYPTION_KEY: Buffer.alloc(32, 24).toString("base64url"),
};

describe("Google Calendar installation", () => {
  it("installs Calendar when Drive uses legacy consent", () => {
    expect(loadGoogleWorkspaceConfig({ ...env, GOOGLE_DRIVE_OAUTH_CLIENT_ID: "", GOOGLE_DRIVE_OAUTH_CLIENT_SECRET: "" }))
      .toMatchObject({ calendarClientId, calendarClientSecret: "calendar-fixture-secret" });
  });

  it("can install both Workspace services using different Google projects", () => {
    expect(loadGoogleWorkspaceConfig({ ...env, GOOGLE_DRIVE_OAUTH_CLIENT_ID: driveClientId,
      GOOGLE_DRIVE_OAUTH_CLIENT_SECRET: "drive-fixture-secret" })).toMatchObject({ calendarClientId, clientId: driveClientId });
  });

  it.each([
    { GOOGLE_DRIVE_OAUTH_CLIENT_ID: "123-drive.apps.googleusercontent.com", GOOGLE_DRIVE_OAUTH_CLIENT_SECRET: "drive-fixture-secret" },
    { GMAIL_OAUTH_CLIENT_ID: "123-mail.apps.googleusercontent.com" },
    { GOOGLE_CALENDAR_OAUTH_CLIENT_SECRET: undefined },
    { GOOGLE_CALENDAR_OAUTH_CLIENT_SECRET: env.GOOGLE_WORKSPACE_CREDENTIAL_ENCRYPTION_KEY },
  ])("rejects unsafe or incomplete Calendar credentials without accepting legacy fallback", (overrides) => {
    expect(() => loadGoogleWorkspaceConfig({ ...env, ...overrides })).toThrow("Workspace integration configuration unavailable");
  });

  it("uses a separate fail-closed Calendar retirement flag for the authenticated owner", async () => {
    const evaluate = vi.fn<ServerFeatureFlags["evaluate"]>().mockResolvedValueOnce(true)
      .mockResolvedValueOnce(undefined).mockResolvedValueOnce(true);
    const createConfiguredGoogleWorkspace = vi.fn<GatewayGoogleWorkspaceModule["createConfiguredGoogleWorkspace"]>()
      .mockResolvedValue({ runtime: { execute: vi.fn(), revoke: vi.fn(), legacyRetired: vi.fn() }, close: vi.fn() });
    await createPlatformGoogleWorkspace({ config: { googleDrive: loadGoogleWorkspaceConfig(env)! }, env, db: {} as PlatformDB,
      module: { createConfiguredGoogleWorkspace }, maintenance: false,
      users: { getUserById: async () => ({ clerk_id: "user_calendar" }) },
      flags: { configured: true, evaluate, onFlagChange: vi.fn(), shutdown: vi.fn() } });
    const { isEnabled, isLegacyRetired } = createConfiguredGoogleWorkspace.mock.calls[0]![0];

    expect(await isEnabled("owner", "google_calendar")).toBe(true);
    expect(await isLegacyRetired("owner", "google_calendar")).toBe(false);
    expect(await isLegacyRetired("owner", "google_calendar")).toBe(true);
    expect(await isLegacyRetired("owner", "google_drive")).toBe(false);
    expect(evaluate.mock.calls).toEqual([
      ["google-calendar-matrix-oauth", { distinctId: "user_calendar" }],
      ["google-calendar-pipedream-retired", { distinctId: "user_calendar" }],
      ["google-calendar-pipedream-retired", { distinctId: "user_calendar" }],
    ]);
  });
});
