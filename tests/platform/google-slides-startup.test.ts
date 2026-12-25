import { describe, expect, it, vi } from "vitest";
import type { PlatformDB } from "../../packages/platform/src/db.js";
import { createPlatformGoogleWorkspace, loadGoogleWorkspaceConfig,
  type GatewayGoogleWorkspaceModule } from "../../packages/platform/src/google-workspace-startup.js";

const clientId = "789-slides.apps.googleusercontent.com";
const env = {
  MATRIX_APP_ORIGIN: "https://matrix.example.test",
  GOOGLE_SLIDES_OAUTH_CLIENT_ID: clientId,
  GOOGLE_SLIDES_OAUTH_CLIENT_SECRET: "slides-fixture-secret",
  GOOGLE_WORKSPACE_OAUTH_CALLBACK_URL: "https://matrix.example.test/api/integrations/google-workspace/oauth/callback",
  GOOGLE_WORKSPACE_CREDENTIAL_ENCRYPTION_KEY: Buffer.alloc(32, 24).toString("base64url"),
};

describe("Google Slides OAuth installation", () => {
  it("uses independent Slides rollout flags for the authenticated owner and fails closed on unknown evaluations", async () => {
    const config = loadGoogleWorkspaceConfig(env);
    expect(config).toMatchObject({ slidesClientId: clientId, slidesClientSecret: "slides-fixture-secret" });
    if (!config) throw new Error("Missing test configuration");

    const evaluate = vi.fn().mockResolvedValueOnce(undefined).mockResolvedValueOnce(true).mockResolvedValueOnce(true);
    const createConfiguredGoogleWorkspace = vi.fn<GatewayGoogleWorkspaceModule["createConfiguredGoogleWorkspace"]>()
      .mockResolvedValue({ runtime: { execute: vi.fn(), revoke: vi.fn(), legacyRetired: vi.fn() }, close: vi.fn() });
    await createPlatformGoogleWorkspace({ config: { googleDrive: config }, env, db: {} as PlatformDB, maintenance: false,
      module: { createConfiguredGoogleWorkspace }, users: { getUserById: async () => ({ clerk_id: "user_slides" }) },
      flags: { configured: true, evaluate, onFlagChange: vi.fn(), shutdown: vi.fn() } });
    const { isEnabled, isLegacyRetired } = createConfiguredGoogleWorkspace.mock.calls[0]![0];
    expect(await isEnabled("owner", "google_slides")).toBe(false);
    expect(await isEnabled("owner", "google_slides")).toBe(true);
    expect(await isLegacyRetired("owner", "google_slides")).toBe(true);
    expect(await isEnabled("owner", "google_drive")).toBe(false);
    expect(evaluate.mock.calls).toEqual([
      ["google-slides-matrix-oauth", { distinctId: "user_slides" }],
      ["google-slides-matrix-oauth", { distinctId: "user_slides" }],
      ["google-slides-pipedream-retired", { distinctId: "user_slides" }],
    ]);
  });

  it.each([
    { GOOGLE_DRIVE_OAUTH_CLIENT_ID: "789-drive.apps.googleusercontent.com", GOOGLE_DRIVE_OAUTH_CLIENT_SECRET: "drive-fixture-secret" },
    { GOOGLE_CALENDAR_OAUTH_CLIENT_ID: "789-calendar.apps.googleusercontent.com", GOOGLE_CALENDAR_OAUTH_CLIENT_SECRET: "calendar-fixture-secret" },
    { GOOGLE_DOCS_OAUTH_CLIENT_ID: "789-docs.apps.googleusercontent.com", GOOGLE_DOCS_OAUTH_CLIENT_SECRET: "docs-fixture-secret" },
    { GMAIL_OAUTH_CLIENT_ID: "789-mail.apps.googleusercontent.com" },
    { GOOGLE_SLIDES_OAUTH_CLIENT_SECRET: undefined },
    { GOOGLE_SLIDES_OAUTH_CLIENT_SECRET: env.GOOGLE_WORKSPACE_CREDENTIAL_ENCRYPTION_KEY },
  ])("rejects incomplete or shared Google project credentials", overrides => {
    expect(() => loadGoogleWorkspaceConfig({ ...env, ...overrides })).toThrow("Workspace integration configuration unavailable");
  });
});
