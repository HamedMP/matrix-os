import { z } from "zod/v4";

// Central Guardian configuration from the environment. Fails closed: a
// missing or invalid variable stops startup. Errors name the offending
// variables only, never their values.

export interface GuardianConfig {
  platformInternalUrl: string;
  serviceToken: string;
  databaseUrl: string;
  anthropicApiKey: string;
  slackBotToken: string;
  slackChannelId: string;
  posthogWebhookSecret: string;
  pubsubAudience: string;
  /** Pub/Sub push tokens must be issued to this service account (required: any Google-signed token matches the audience). */
  pubsubServiceAccountEmail: string;
  /** Host PostHog person and replay links must use. */
  posthogAppHost: string;
  dailyBudgetUsd: number;
  /** Per-run Agent SDK spend cap for opus diagnoses; haiku runs use at most $0.10. */
  maxRunUsd: number;
  autosendPreVps: boolean;
  autosendVps: boolean;
  port: number;
  /** Diagnosis data sources; each agent tool reports "unavailable" when its source is unset. */
  posthogPersonalApiKey?: string;
  posthogProjectId?: string;
  gcpProjectId?: string;
  loki?: { url: string; user?: string; password?: string };
}

export class GuardianConfigError extends Error {
  constructor(readonly keys: string[]) {
    super(`invalid guardian configuration: ${keys.join(", ")}`);
    this.name = "GuardianConfigError";
  }
}

const secret = z.string().min(1).max(4096);
const httpUrl = z.url({ protocol: /^https?$/ }).max(2048);
const flag = z.enum(["0", "1"]).default("0").transform(value => value === "1");

const Env = z.object({
  PLATFORM_INTERNAL_URL: httpUrl,
  GUARDIAN_SERVICE_TOKEN: z.string().min(32).max(512),
  GUARDIAN_DATABASE_URL: z.string().regex(/^postgres(ql)?:\/\//).max(4096),
  ANTHROPIC_API_KEY: secret,
  SLACK_BOT_TOKEN: secret,
  SLACK_CHANNEL_ID: z.string().regex(/^[A-Z0-9]{1,64}$/),
  POSTHOG_WEBHOOK_SECRET: secret,
  PUBSUB_AUDIENCE: z.string().min(1).max(2048),
  PUBSUB_SERVICE_ACCOUNT_EMAIL: z.email().max(320),
  POSTHOG_APP_HOST: z.string().regex(/^[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?)+$/).max(253).default("eu.posthog.com"),
  // An empty string must fail rather than coerce to a zero budget.
  GUARDIAN_DAILY_BUDGET_USD: z.string().regex(/^\d+(\.\d+)?$/).default("20").transform(Number).pipe(z.number().min(0).max(10_000)),
  GUARDIAN_MAX_RUN_USD: z.string().regex(/^\d+(\.\d+)?$/).default("0.50").transform(Number).pipe(z.number().gt(0).max(10)),
  GUARDIAN_AUTOSEND_PRE_VPS: flag,
  GUARDIAN_AUTOSEND_VPS: flag,
  PORT: z.coerce.number().int().min(1).max(65_535).default(8790),
  POSTHOG_PERSONAL_API_KEY: secret.optional(),
  POSTHOG_PROJECT_ID: z.string().regex(/^\d{1,20}$/).optional(),
  GCP_PROJECT_ID: z.string().regex(/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/).optional(),
  LOKI_URL: httpUrl.optional(),
  LOKI_USER: z.string().min(1).max(256).optional(),
  LOKI_PASSWORD: secret.optional(),
}).superRefine((value, ctx) => {
  // Basic auth needs both halves; a lone user would silently send no credentials.
  if (value.LOKI_USER !== undefined && value.LOKI_PASSWORD === undefined) {
    ctx.addIssue({ code: "custom", path: ["LOKI_PASSWORD"], message: "required with LOKI_USER" });
  }
  if (value.LOKI_PASSWORD !== undefined && value.LOKI_USER === undefined) {
    ctx.addIssue({ code: "custom", path: ["LOKI_USER"], message: "required with LOKI_PASSWORD" });
  }
});

export function loadGuardianConfig(env: Record<string, string | undefined>): GuardianConfig {
  const parsed = Env.safeParse(env);
  if (!parsed.success) {
    const keys = [...new Set(parsed.error.issues.map(issue => String(issue.path[0] ?? "environment")))];
    throw new GuardianConfigError(keys);
  }
  const value = parsed.data;
  return {
    platformInternalUrl: value.PLATFORM_INTERNAL_URL,
    serviceToken: value.GUARDIAN_SERVICE_TOKEN,
    databaseUrl: value.GUARDIAN_DATABASE_URL,
    anthropicApiKey: value.ANTHROPIC_API_KEY,
    slackBotToken: value.SLACK_BOT_TOKEN,
    slackChannelId: value.SLACK_CHANNEL_ID,
    posthogWebhookSecret: value.POSTHOG_WEBHOOK_SECRET,
    pubsubAudience: value.PUBSUB_AUDIENCE,
    pubsubServiceAccountEmail: value.PUBSUB_SERVICE_ACCOUNT_EMAIL,
    posthogAppHost: value.POSTHOG_APP_HOST,
    dailyBudgetUsd: value.GUARDIAN_DAILY_BUDGET_USD,
    maxRunUsd: value.GUARDIAN_MAX_RUN_USD,
    autosendPreVps: value.GUARDIAN_AUTOSEND_PRE_VPS,
    autosendVps: value.GUARDIAN_AUTOSEND_VPS,
    port: value.PORT,
    posthogPersonalApiKey: value.POSTHOG_PERSONAL_API_KEY,
    posthogProjectId: value.POSTHOG_PROJECT_ID,
    gcpProjectId: value.GCP_PROJECT_ID,
    loki: value.LOKI_URL === undefined
      ? undefined
      : { url: value.LOKI_URL, user: value.LOKI_USER, password: value.LOKI_PASSWORD },
  };
}
