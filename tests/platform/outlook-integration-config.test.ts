import { vi } from "vitest";
import type { ServerFeatureFlags } from "../../packages/platform/src/feature-flags/server-flags.js";
import { outlookOwnerFlags } from "../../packages/platform/src/outlook-integration.js";
import { describe, expect, it } from "vitest";
import { isOutlookOAuthCallback, outlookOAuthSignInReturn, resolveOutlookIntegrationConfig } from "../../packages/platform/src/outlook-integration.js";

const callback = "/api/integrations/outlook/oauth/callback";
const authorize = "/api/integrations/outlook/oauth/authorize";
const env = {
  MATRIX_OUTLOOK_ENABLED: "true",
  MATRIX_OUTLOOK_CLIENT_ID: "99c876a4-a5bd-4ad4-82ab-80a7d58ca7ad",
  MATRIX_OUTLOOK_CLIENT_SECRET: "entra-app-secret",
  MATRIX_OUTLOOK_CREDENTIAL_KEY: "18".repeat(32),
};

describe("platform Outlook setup", () => {
  it("admits only the exact callback method and path without session auth", () => {
    expect(isOutlookOAuthCallback("POST", callback)).toBe(true);
    expect(isOutlookOAuthCallback("GET", callback)).toBe(false);
    expect(isOutlookOAuthCallback("POST", authorize)).toBe(false);
    expect(isOutlookOAuthCallback("POST", callback + "/extra")).toBe(false);
  });

  it("returns unsigned browsers to the validated consent state after login", () => {
    const state = "x".repeat(43);
    const url = `https://app.matrix-os.com${authorize}?state=${state}&redirect=https://example.com`;
    expect(outlookOAuthSignInReturn("GET", url)).toBe(`${authorize}?state=${state}`);
    expect(outlookOAuthSignInReturn("GET", url + "&state=duplicate")).toBeNull();
    expect(outlookOAuthSignInReturn("POST", url)).toBeNull();
  });

  it("enables Outlook independently of Pipedream and rejects incomplete or reused secrets", () => {
    expect(resolveOutlookIntegrationConfig({})).toBeUndefined();
    expect(resolveOutlookIntegrationConfig(env)).toMatchObject({
      redirectUri: `https://app.matrix-os.com${callback}`, legacyRetired: false,
    });
    expect(resolveOutlookIntegrationConfig({ ...env, MATRIX_OUTLOOK_LEGACY_RETIRED: "true" })?.legacyRetired).toBe(true);
    expect(() => resolveOutlookIntegrationConfig({ MATRIX_OUTLOOK_ENABLED: "true" })).toThrow();
    expect(() => resolveOutlookIntegrationConfig({ ...env, PIPEDREAM_CLIENT_SECRET: env.MATRIX_OUTLOOK_CREDENTIAL_KEY })).toThrow();
  });

  it("resolves independent Mail and Calendar switches using only the owner identifier and defaults closed", async () => {
    const users = { getUserById: async (id: string) => id === "missing" ? null : { clerk_id: "user_" + id } };
    const evaluate = vi.fn<ServerFeatureFlags["evaluate"]>(async (key, owner) =>
      owner.distinctId === "user_pilot" && key !== "outlook-calendar-matrix-oauth" ? true : undefined);
    const flags = { configured: true, evaluate, onFlagChange: vi.fn(), shutdown: vi.fn() };
    const cold = outlookOwnerFlags({ users, flags: { ...flags, configured: false } });
    expect(await cold.isEnabled("pilot", "microsoft_outlook")).toBe(false);
    const rollout = outlookOwnerFlags({ users, flags });
    expect(await rollout.isEnabled("missing", "microsoft_outlook")).toBe(false);
    expect(evaluate).not.toHaveBeenCalled();
    expect(await rollout.isEnabled("pilot", "microsoft_outlook")).toBe(true);
    expect(await rollout.isLegacyRetired("pilot", "microsoft_outlook")).toBe(true);
    expect(await rollout.isEnabled("control", "microsoft_outlook")).toBe(false);
    expect(await rollout.isEnabled("pilot", "microsoft_outlook_calendar")).toBe(false);
    expect(await rollout.isLegacyRetired("pilot", "microsoft_outlook_calendar")).toBe(true);
    expect(evaluate.mock.calls).toEqual([
      ["outlook-mail-matrix-oauth", { distinctId: "user_pilot" }],
      ["outlook-mail-pipedream-retired", { distinctId: "user_pilot" }],
      ["outlook-mail-matrix-oauth", { distinctId: "user_control" }],
      ["outlook-calendar-matrix-oauth", { distinctId: "user_pilot" }],
      ["outlook-calendar-pipedream-retired", { distinctId: "user_pilot" }],
    ]);
  });
});
