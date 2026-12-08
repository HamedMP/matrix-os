/**
 * Outcome: a messaging feature runs only when the program flag, the WS-13 flag and its own
 * kill switch are all on; anything unknown is off; an off route answers 503, never 404.
 */
import { describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { createMessagingFeatureGate, parseMessagingFlagsEnv, SLACK_ROUTES_FLAG } from "../../packages/platform/src/messaging-rabbit/feature-gate.js";
import type { ServerFeatureFlags } from "../../packages/platform/src/feature-flags/server-flags.js";

function posthog(values: Record<string, boolean | undefined>): ServerFeatureFlags {
  return { configured: true, evaluate: vi.fn(async (flag: string) => values[flag]), onFlagChange: () => () => undefined, shutdown: async () => undefined };
}

describe("messaging feature gate (WS-2 featureGate stub)", () => {
  it("parses MATRIX_FLAGS like WS-2: all, -name, unknown names ignored", () => {
    expect(parseMessagingFlagsEnv("all,-messaging_slack_routes,nonsense")).toMatchObject({ studio_v2: true, messaging_slack_routes: false });
    expect(parseMessagingFlagsEnv(undefined)).toEqual({});
  });

  it("is on only when the whole parent chain is on", async () => {
    const gate = createMessagingFeatureGate({ env: { MATRIX_FLAGS: "studio_v2_messaging,messaging_telegram_rabbit" } });
    expect(await gate.isEnabled("messaging_telegram_rabbit", "user_1")).toBe(false);
    const on = createMessagingFeatureGate({ env: { MATRIX_FLAGS: "studio_v2,studio_v2_messaging,messaging_telegram_rabbit" } });
    expect(await on.isEnabled("messaging_telegram_rabbit", "user_1")).toBe(true);
    expect(await on.isEnabled("messaging_whatsapp_rabbit", "user_1")).toBe(false);
  });

  it("gates every Slack v2 surface on the Slack routes kill switch, which is off whenever it or a parent is off (codex P1-3)", async () => {
    expect(SLACK_ROUTES_FLAG).toBe("messaging_slack_routes");
    const org = "org_company";
    const childOff = createMessagingFeatureGate({ env: {}, flags: posthog({ "studio-v2": true, "studio-v2-messaging": true, "messaging-slack-routes": false }) });
    expect(await childOff.isEnabled("studio_v2_messaging", org)).toBe(true);
    expect(await childOff.isEnabled(SLACK_ROUTES_FLAG, org)).toBe(false);
    const parentOff = createMessagingFeatureGate({ env: {}, flags: posthog({ "studio-v2": true, "studio-v2-messaging": false, "messaging-slack-routes": true }) });
    expect(await parentOff.isEnabled(SLACK_ROUTES_FLAG, org)).toBe(false);
    const on = createMessagingFeatureGate({ env: {}, flags: posthog({ "studio-v2": true, "studio-v2-messaging": true, "messaging-slack-routes": true }) });
    expect(await on.isEnabled(SLACK_ROUTES_FLAG, org)).toBe(true);
  });

  it("reads PostHog when there is no override and fails closed when a flag is unknown", async () => {
    const gate = createMessagingFeatureGate({ env: {}, flags: posthog({ "studio-v2": true, "studio-v2-messaging": true, "messaging-slack-routes": undefined }) });
    expect(await gate.isEnabled("studio_v2_messaging", "user_1")).toBe(true);
    expect(await gate.isEnabled("messaging_slack_routes", "user_1")).toBe(false);
    expect(await createMessagingFeatureGate({ env: {} }).isEnabled("studio_v2", "user_1")).toBe(false);
  });

  it("ignores MATRIX_FLAGS in production so it cannot bypass a kill switch", async () => {
    const gate = createMessagingFeatureGate({ env: { NODE_ENV: "production", MATRIX_FLAGS: "all" } });
    expect(await gate.isEnabled("studio_v2", "user_1")).toBe(false);
  });

  it("answers 503 unavailable, not 404, while off", async () => {
    const gate = createMessagingFeatureGate({ env: { MATRIX_FLAGS: "studio_v2" } });
    const app = new Hono().use("/x", gate.require("studio_v2_messaging", () => "user_1")).get("/x", (c) => c.text("ok"));
    const response = await app.request("/x");
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "unavailable" });
    const open = createMessagingFeatureGate({ env: { MATRIX_FLAGS: "all" } });
    const ok = new Hono().use("/x", open.require("studio_v2_messaging", () => "user_1")).get("/x", (c) => c.text("ok"));
    expect((await ok.request("/x")).status).toBe(200);
  });
});
