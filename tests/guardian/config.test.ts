import { describe, expect, it } from "vitest";
import { GuardianConfigError, loadGuardianConfig } from "../../packages/guardian/src/config.js";

const SECRET_TOKEN = "t".repeat(40);
const validEnv = {
  PLATFORM_INTERNAL_URL: "https://platform.internal.example",
  GUARDIAN_SERVICE_TOKEN: SECRET_TOKEN,
  GUARDIAN_DATABASE_URL: "postgres://guardian:pw-secret@db.example:5432/guardian",
  ANTHROPIC_API_KEY: "sk-ant-secret-value",
  SLACK_BOT_TOKEN: "xoxb-secret-value",
  SLACK_CHANNEL_ID: "C0123456789",
  POSTHOG_WEBHOOK_SECRET: "posthog-secret-value",
  PUBSUB_AUDIENCE: "https://guardian.example/pubsub",
  PUBSUB_SERVICE_ACCOUNT_EMAIL: "sink@p.iam.gserviceaccount.com",
};

function configErrorOf(env: Record<string, string | undefined>): GuardianConfigError {
  try {
    loadGuardianConfig(env);
  } catch (error) {
    if (error instanceof GuardianConfigError) return error;
    throw error;
  }
  throw new Error("expected loadGuardianConfig to throw");
}

describe("loadGuardianConfig", () => {
  it("parses a complete environment with defaults", () => {
    const config = loadGuardianConfig(validEnv);
    expect(config).toMatchObject({
      platformInternalUrl: validEnv.PLATFORM_INTERNAL_URL,
      serviceToken: SECRET_TOKEN,
      databaseUrl: validEnv.GUARDIAN_DATABASE_URL,
      slackChannelId: "C0123456789",
      dailyBudgetUsd: 20,
      autosendPreVps: false,
      autosendVps: false,
      port: 8790,
    });
  });

  it("requires the Pub/Sub push service account, so any other Google-signed token is refused", () => {
    expect(configErrorOf({ ...validEnv, PUBSUB_SERVICE_ACCOUNT_EMAIL: undefined }).keys).toEqual(["PUBSUB_SERVICE_ACCOUNT_EMAIL"]);
    expect(configErrorOf({ ...validEnv, PUBSUB_SERVICE_ACCOUNT_EMAIL: "" }).keys).toEqual(["PUBSUB_SERVICE_ACCOUNT_EMAIL"]);
  });

  it("defaults the PostHog host and pins the Pub/Sub service account", () => {
    const config = loadGuardianConfig(validEnv);
    expect(config.posthogAppHost).toBe("eu.posthog.com");
    expect(config.pubsubServiceAccountEmail).toBe("sink@p.iam.gserviceaccount.com");
    const pinned = loadGuardianConfig({ ...validEnv, POSTHOG_APP_HOST: "us.posthog.com" });
    expect(pinned).toMatchObject({ posthogAppHost: "us.posthog.com", pubsubServiceAccountEmail: "sink@p.iam.gserviceaccount.com" });
    expect(configErrorOf({ ...validEnv, POSTHOG_APP_HOST: "https://evil.example/x" }).keys).toEqual(["POSTHOG_APP_HOST"]);
    expect(configErrorOf({ ...validEnv, PUBSUB_SERVICE_ACCOUNT_EMAIL: "not-an-email" }).keys).toEqual(["PUBSUB_SERVICE_ACCOUNT_EMAIL"]);
  });

  it("refuses to start without the service token and names only the variable", () => {
    const { GUARDIAN_SERVICE_TOKEN: _omitted, ...env } = validEnv;
    const error = configErrorOf(env);
    expect(error.keys).toEqual(["GUARDIAN_SERVICE_TOKEN"]);
    expect(error.message).toContain("GUARDIAN_SERVICE_TOKEN");
  });

  it("rejects a short service token without echoing any value", () => {
    const error = configErrorOf({ ...validEnv, GUARDIAN_SERVICE_TOKEN: "short-token-value" });
    expect(error.keys).toEqual(["GUARDIAN_SERVICE_TOKEN"]);
    expect(error.message).not.toContain("short-token-value");
    for (const value of Object.values(validEnv)) expect(error.message).not.toContain(value);
  });

  it("names every missing variable at once", () => {
    const error = configErrorOf({ GUARDIAN_SERVICE_TOKEN: SECRET_TOKEN });
    expect(error.keys.sort()).toEqual([
      "ANTHROPIC_API_KEY", "GUARDIAN_DATABASE_URL", "PLATFORM_INTERNAL_URL", "POSTHOG_WEBHOOK_SECRET",
      "PUBSUB_AUDIENCE", "PUBSUB_SERVICE_ACCOUNT_EMAIL", "SLACK_BOT_TOKEN", "SLACK_CHANNEL_ID",
    ]);
  });

  it("parses 0|1 autosend flags and the budget, and rejects other flag values", () => {
    const config = loadGuardianConfig({ ...validEnv, GUARDIAN_AUTOSEND_PRE_VPS: "1", GUARDIAN_AUTOSEND_VPS: "0", GUARDIAN_DAILY_BUDGET_USD: "7.5", PORT: "9000" });
    expect(config.autosendPreVps).toBe(true);
    expect(config.autosendVps).toBe(false);
    expect(config.dailyBudgetUsd).toBe(7.5);
    expect(config.port).toBe(9000);
    expect(configErrorOf({ ...validEnv, GUARDIAN_AUTOSEND_VPS: "true" }).keys).toEqual(["GUARDIAN_AUTOSEND_VPS"]);
    expect(configErrorOf({ ...validEnv, GUARDIAN_DAILY_BUDGET_USD: "-1" }).keys).toEqual(["GUARDIAN_DAILY_BUDGET_USD"]);
    expect(configErrorOf({ ...validEnv, GUARDIAN_DAILY_BUDGET_USD: "" }).keys).toEqual(["GUARDIAN_DAILY_BUDGET_USD"]);
    expect(configErrorOf({ ...validEnv, GUARDIAN_DAILY_BUDGET_USD: " " }).keys).toEqual(["GUARDIAN_DAILY_BUDGET_USD"]);
  });

  it("leaves the diagnosis data sources optional and validates them when set", () => {
    const config = loadGuardianConfig(validEnv);
    expect(config.posthogPersonalApiKey).toBeUndefined();
    expect(config.posthogProjectId).toBeUndefined();
    expect(config.gcpProjectId).toBeUndefined();
    expect(config.loki).toBeUndefined();
    const full = loadGuardianConfig({
      ...validEnv, POSTHOG_PERSONAL_API_KEY: "phx_secret", POSTHOG_PROJECT_ID: "12345", GCP_PROJECT_ID: "matrix-prod",
      LOKI_URL: "https://loki.example", LOKI_USER: "guardian", LOKI_PASSWORD: "loki-secret",
    });
    expect(full).toMatchObject({
      posthogPersonalApiKey: "phx_secret", posthogProjectId: "12345", gcpProjectId: "matrix-prod",
      loki: { url: "https://loki.example", user: "guardian", password: "loki-secret" },
    });
    expect(configErrorOf({ ...validEnv, POSTHOG_PROJECT_ID: "12a" }).keys).toEqual(["POSTHOG_PROJECT_ID"]);
    expect(configErrorOf({ ...validEnv, GCP_PROJECT_ID: "Bad_Project" }).keys).toEqual(["GCP_PROJECT_ID"]);
    expect(configErrorOf({ ...validEnv, LOKI_URL: "file:///etc/passwd" }).keys).toEqual(["LOKI_URL"]);
    expect(configErrorOf({ ...validEnv, LOKI_URL: "https://loki.example", LOKI_USER: "only-user" }).keys).toEqual(["LOKI_PASSWORD"]);
  });

  it("defaults the per-run diagnosis cap to $0.50 and validates it", () => {
    expect(loadGuardianConfig(validEnv).maxRunUsd).toBe(0.5);
    expect(loadGuardianConfig({ ...validEnv, GUARDIAN_MAX_RUN_USD: "0.25" }).maxRunUsd).toBe(0.25);
    expect(configErrorOf({ ...validEnv, GUARDIAN_MAX_RUN_USD: "0" }).keys).toEqual(["GUARDIAN_MAX_RUN_USD"]);
    expect(configErrorOf({ ...validEnv, GUARDIAN_MAX_RUN_USD: "" }).keys).toEqual(["GUARDIAN_MAX_RUN_USD"]);
    expect(configErrorOf({ ...validEnv, GUARDIAN_MAX_RUN_USD: "50" }).keys).toEqual(["GUARDIAN_MAX_RUN_USD"]);
  });

  it("rejects a non-URL platform address", () => {
    expect(configErrorOf({ ...validEnv, PLATFORM_INTERNAL_URL: "not a url" }).keys).toEqual(["PLATFORM_INTERNAL_URL"]);
  });
});
