#!/usr/bin/env node
// Provisions the PostHog error observability foundation for Matrix OS:
// a "Matrix OS Errors" dashboard plus trends insights for $exception volume
// and the signup/billing/onboarding failure events.
//
// Idempotent: every object is looked up by exact name first (list-then-create)
// so re-running the script never duplicates dashboards or insights.
//
// Note: PostHog error-tracking issue/spike alerts have no stable public API
// and are configured in the PostHog UI. This script covers the dashboard and
// insight foundation those alerts attach to.
//
// --with-guardian-webhook also provisions the "Matrix OS Onboarding Guardian"
// webhook destination (a PostHog CDP hog function) that POSTs signed events
// to the Guardian's /ingest/posthog. UNVERIFIED against a live PostHog: the
// hog_functions payload shape and the Hog `sha256HmacChainHex` signing call
// are written from PostHog's documented CDP model, not exercised here. It is
// therefore opt-in; check the destination in the PostHog UI (and that a test
// event reaches the Guardian with a valid signature) before relying on it.
// See docs/dev/onboarding-guardian.md.
//
// --dry-run prints the plan (secrets redacted) and calls no API.
//
// Usage:
//   POSTHOG_PERSONAL_API_KEY=phx_... POSTHOG_PROJECT_ID=12345 \
//     [POSTHOG_API_HOST=https://eu.posthog.com] \
//     [GUARDIAN_POSTHOG_WEBHOOK_URL=https://<ops-host>/ingest/posthog POSTHOG_WEBHOOK_SECRET=...] \
//     node scripts/observability/setup-posthog-alerts.mjs [--with-guardian-webhook] [--dry-run]

import path from "node:path";
import { fileURLToPath } from "node:url";

const FETCH_TIMEOUT_MS = 10_000;
const DEFAULT_API_HOST = "https://eu.posthog.com";

export const DASHBOARD_NAME = "Matrix OS Errors";

export const INSIGHT_DEFINITIONS = [
  {
    name: "$exception count by service",
    event: "$exception",
    breakdownProperty: "service",
  },
  {
    name: "$exception count by source",
    event: "$exception",
    breakdownProperty: "source",
  },
  {
    name: "VPS provision failures",
    event: "matrix_vps_provision_failed",
    breakdownProperty: "failure_code",
  },
  {
    name: "Billing webhook failures",
    event: "matrix_billing_webhook_failed",
    breakdownProperty: "reason",
  },
  {
    // The gateway reports onboarding failures as the "gateway_product"
    // envelope event with properties.event = "onboarding_failed".
    name: "Onboarding failures",
    event: "gateway_product",
    breakdownProperty: "stage",
    propertyFilters: [
      { key: "event", value: "onboarding_failed", operator: "exact", type: "event" },
    ],
  },
];

export function usage() {
  return [
    "Usage: POSTHOG_PERSONAL_API_KEY=phx_... POSTHOG_PROJECT_ID=12345 \\",
    "  [POSTHOG_API_HOST=https://eu.posthog.com] \\",
    "  node scripts/observability/setup-posthog-alerts.mjs [--with-guardian-webhook] [--dry-run]",
    "",
    "Required environment variables:",
    "  POSTHOG_PERSONAL_API_KEY  personal API key with dashboard:write and insight:write scopes",
    "  POSTHOG_PROJECT_ID        numeric PostHog project id",
    "Optional:",
    `  POSTHOG_API_HOST          API host (default ${DEFAULT_API_HOST})`,
    "With --with-guardian-webhook (also needs hog_function:write):",
    "  GUARDIAN_POSTHOG_WEBHOOK_URL  https://<ops-host>/ingest/posthog",
    "  POSTHOG_WEBHOOK_SECRET        HMAC secret shared with the Guardian (>= 32 chars)",
    "Flags:",
    "  --dry-run                 print the plan, call no API",
  ].join("\n");
}

export function readConfig(env) {
  const apiKey = env.POSTHOG_PERSONAL_API_KEY;
  const projectId = env.POSTHOG_PROJECT_ID;
  if (!apiKey || !projectId) return null;
  const apiHost = (env.POSTHOG_API_HOST || DEFAULT_API_HOST).replace(/\/+$/, "");
  return { apiKey, projectId, apiHost };
}

export function buildTrendsInsightPayload(definition, dashboardId) {
  const series = {
    kind: "EventsNode",
    event: definition.event,
    math: "total",
  };
  if (definition.propertyFilters?.length) {
    series.properties = definition.propertyFilters;
  }
  const source = {
    kind: "TrendsQuery",
    interval: "day",
    series: [series],
  };
  if (definition.breakdownProperty) {
    source.breakdownFilter = {
      breakdown: definition.breakdownProperty,
      breakdown_type: "event",
    };
  }
  return {
    name: definition.name,
    saved: true,
    dashboards: [dashboardId],
    query: { kind: "InsightVizNode", source },
  };
}

async function apiRequest(config, requestPath, { method = "GET", body, fetch: fetchImpl } = {}) {
  const doFetch = fetchImpl ?? globalThis.fetch;
  const response = await doFetch(`${config.apiHost}${requestPath}`, {
    method,
    headers: {
      Authorization: `Bearer ${config.apiKey}`,
      "Content-Type": "application/json",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!response.ok) {
    // Status only: never echo response bodies (or the key) into thrown errors.
    throw new Error(`PostHog API ${method} ${requestPath} failed with status ${response.status}`);
  }
  return response.json();
}

async function findByExactName(config, listPath, name, deps) {
  const search = encodeURIComponent(name);
  // Follow pagination: a truncated first page in a large org would miss the
  // match and create a duplicate instead of reusing the existing object.
  let requestPath = `${listPath}?search=${search}&limit=300`;
  while (requestPath) {
    const page = await apiRequest(config, requestPath, deps);
    const results = Array.isArray(page?.results) ? page.results : [];
    const match = results.find((item) => item?.name === name);
    if (match) return match;
    requestPath = toApiPath(page?.next);
  }
  return null;
}

function toApiPath(next) {
  if (typeof next !== "string" || next.length === 0) return null;
  if (next.startsWith("/")) return next;
  try {
    const url = new URL(next);
    return `${url.pathname}${url.search}`;
  } catch (err) {
    if (err instanceof TypeError) return null;
    throw err;
  }
}

export async function ensureDashboard(config, deps = {}) {
  const listPath = `/api/projects/${config.projectId}/dashboards/`;
  const existing = await findByExactName(config, listPath, DASHBOARD_NAME, deps);
  if (existing) {
    return { id: existing.id, created: false };
  }
  const created = await apiRequest(config, listPath, {
    method: "POST",
    body: {
      name: DASHBOARD_NAME,
      description:
        "Matrix OS error observability: exception volume and signup/billing/onboarding failures. Provisioned by scripts/observability/setup-posthog-alerts.mjs.",
      pinned: true,
    },
    ...deps,
  });
  return { id: created.id, created: true };
}

export async function ensureInsight(config, definition, dashboardId, deps = {}) {
  const listPath = `/api/projects/${config.projectId}/insights/`;
  const existing = await findByExactName(config, listPath, definition.name, deps);
  if (existing) {
    return { name: definition.name, created: false };
  }
  await apiRequest(config, listPath, {
    method: "POST",
    body: buildTrendsInsightPayload(definition, dashboardId),
    ...deps,
  });
  return { name: definition.name, created: true };
}

// --- Onboarding Guardian webhook destination (opt-in, see header) ---

export const GUARDIAN_DESTINATION_NAME = "Matrix OS Onboarding Guardian";

// $exception, VPS provision failures, onboarding failures (direct, or the
// gateway_product envelope with properties.event = onboarding_failed) and
// journey.* events. Must stay in step with isWatchedPosthogEvent().
const GUARDIAN_EVENT_FILTER = [
  "event in ('$exception', 'matrix_vps_provision_failed', 'onboarding_failed')",
  "(event = 'gateway_product' and properties.event = 'onboarding_failed')",
  "event like 'journey.%'",
].join(" or ");

// Only the properties the Guardian reads are forwarded: no stack traces or
// free text leave PostHog. The signature is the hex HMAC-SHA256 of the exact
// body string sent, keyed by the secret input.
//
// distinct_id: a `clerkUserId` property wins when present. The VPS gateway
// captures gateway_product with distinct_id = MATRIX_USER_ID (the Clerk user
// id, from MATRIX_CLERK_USER_ID) but falls back to the handle, or
// "matrix-gateway", when that is unset and sends no clerkUserId property; the
// Guardian drops events whose id is not a Clerk user id.
//
// errorCode: VPS provision failures send failure_code and gateway onboarding
// failures send reason_kind; the first non-empty of errorCode, failure_code,
// reason_kind is forwarded as errorCode (the Guardian sanitizes it to a slug).
const GUARDIAN_HOG = `let name := event.event
if (name = 'gateway_product' and event.properties.event = 'onboarding_failed') {
  name := 'onboarding_failed'
}
let owner := event.distinct_id
if (notEmpty(event.properties.clerkUserId)) {
  owner := event.properties.clerkUserId
}
let errorCode := event.properties.errorCode
if (not notEmpty(errorCode)) {
  errorCode := event.properties.failure_code
}
if (not notEmpty(errorCode)) {
  errorCode := event.properties.reason_kind
}
let props := {
  'clerkUserId': event.properties.clerkUserId,
  'errorCode': errorCode,
  'handle': event.properties.handle,
  'phase': event.properties.phase,
  '$exception_type': event.properties.$exception_type,
  '$exception_types': event.properties.$exception_types
}
let replay := null
if (notEmpty(event.properties.$session_id)) {
  replay := f'{project.url}/replay/{event.properties.$session_id}'
}
let body := jsonStringify({
  'event': {
    'event': name,
    'distinct_id': owner,
    'timestamp': event.timestamp,
    'properties': props
  },
  'person': {'url': person.url},
  'replayUrl': replay
})
let res := fetch(inputs.url, {
  'method': 'POST',
  'headers': {
    'Content-Type': 'application/json',
    'x-posthog-signature': sha256HmacChainHex([inputs.secret, body])
  },
  'body': body
})
if (res.status >= 400) {
  throw Error(f'Guardian webhook returned {res.status}')
}`;

export function parseArgs(argv) {
  const args = { dryRun: false, withGuardianWebhook: false };
  for (const arg of argv) {
    if (arg === "--dry-run") args.dryRun = true;
    else if (arg === "--with-guardian-webhook") args.withGuardianWebhook = true;
    else throw new Error("unknown argument (see --help usage)");
  }
  return args;
}

export function readGuardianWebhookConfig(env) {
  const raw = env.GUARDIAN_POSTHOG_WEBHOOK_URL ?? "";
  let url;
  try {
    url = new URL(raw);
  } catch (err) {
    if (!(err instanceof TypeError)) throw err;
  }
  const urlOk = url && url.protocol === "https:" && !url.username && !url.password && !url.port
    && !url.search && !url.hash && !raw.includes("?") && !raw.includes("#")
    && url.pathname === "/ingest/posthog" && raw.length <= 2048;
  if (!urlOk) throw new Error("invalid GUARDIAN_POSTHOG_WEBHOOK_URL: expected https://<host>/ingest/posthog");
  const secret = env.POSTHOG_WEBHOOK_SECRET ?? "";
  if (secret.length < 32 || secret.length > 4096) {
    throw new Error("invalid POSTHOG_WEBHOOK_SECRET: must be 32-4096 characters");
  }
  return { url: url.toString(), secret };
}

export function buildGuardianDestinationPayload(webhook) {
  return {
    type: "destination",
    name: GUARDIAN_DESTINATION_NAME,
    description:
      "Signed failure and journey events for the Onboarding Guardian. Provisioned by scripts/observability/setup-posthog-alerts.mjs.",
    enabled: true,
    hog: GUARDIAN_HOG,
    inputs_schema: [
      { key: "url", type: "string", label: "Guardian ingest URL", required: true },
      { key: "secret", type: "string", label: "HMAC secret", required: true, secret: true },
    ],
    inputs: { url: { value: webhook.url }, secret: { value: webhook.secret } },
    filters: {
      events: [{ id: null, name: "All events", type: "events", order: 0 }],
      properties: [{ type: "hogql", key: GUARDIAN_EVENT_FILTER, value: null }],
    },
  };
}

export async function ensureGuardianDestination(config, webhook, deps = {}) {
  const listPath = `/api/projects/${config.projectId}/hog_functions/`;
  const body = buildGuardianDestinationPayload(webhook);
  const existing = await findByExactName(config, listPath, GUARDIAN_DESTINATION_NAME, deps);
  if (existing) {
    // Converge: the template, filter and secret may all have changed.
    await apiRequest(config, `${listPath}${encodeURIComponent(existing.id)}/`, { method: "PATCH", body, ...deps });
    return { id: existing.id, created: false };
  }
  const created = await apiRequest(config, listPath, { method: "POST", body, ...deps });
  return { id: created.id, created: true };
}

export function planDryRun({ guardianWebhook, log = console.log } = {}) {
  log("Dry run: no PostHog API calls.");
  log(`Would ensure dashboard "${DASHBOARD_NAME}"`);
  for (const definition of INSIGHT_DEFINITIONS) log(`Would ensure insight "${definition.name}"`);
  if (guardianWebhook) {
    const payload = buildGuardianDestinationPayload(guardianWebhook);
    payload.inputs.secret.value = "<redacted>";
    log(`Would ensure destination "${GUARDIAN_DESTINATION_NAME}" (hog_functions, POST or PATCH):`);
    log(JSON.stringify(payload, null, 2));
  }
}

export async function runSetup(config, deps = {}) {
  const log = deps.log ?? console.log;
  const dashboard = await ensureDashboard(config, deps);
  log(
    dashboard.created
      ? `Created dashboard "${DASHBOARD_NAME}" (id ${dashboard.id})`
      : `Dashboard "${DASHBOARD_NAME}" already exists (id ${dashboard.id})`,
  );

  const insights = [];
  for (const definition of INSIGHT_DEFINITIONS) {
    const insight = await ensureInsight(config, definition, dashboard.id, deps);
    insights.push(insight);
    log(
      insight.created
        ? `Created insight "${insight.name}"`
        : `Insight "${insight.name}" already exists`,
    );
  }

  let guardian;
  if (deps.guardianWebhook) {
    guardian = await ensureGuardianDestination(config, deps.guardianWebhook, deps);
    log(
      guardian.created
        ? `Created destination "${GUARDIAN_DESTINATION_NAME}" (id ${guardian.id})`
        : `Updated destination "${GUARDIAN_DESTINATION_NAME}" (id ${guardian.id})`,
    );
  }

  const createdCount = insights.filter((insight) => insight.created).length + (dashboard.created ? 1 : 0);
  const existingCount = insights.length + 1 - createdCount;
  log(`Done: ${createdCount} created, ${existingCount} already existing.`);
  return { dashboard, insights, guardian };
}

const isCli =
  process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);

if (isCli) {
  let args;
  let guardianWebhook;
  try {
    if (process.argv.includes("--help") || process.argv.includes("-h")) {
      console.log(usage());
      process.exit(0);
    }
    args = parseArgs(process.argv.slice(2));
    if (args.withGuardianWebhook) guardianWebhook = readGuardianWebhookConfig(process.env);
  } catch (err) {
    console.error(`${err instanceof Error ? err.message : String(err)}\n`);
    console.error(usage());
    process.exit(1);
  }
  if (args.dryRun) {
    planDryRun({ guardianWebhook });
    process.exit(0);
  }
  const config = readConfig(process.env);
  if (!config) {
    console.error("Missing POSTHOG_PERSONAL_API_KEY or POSTHOG_PROJECT_ID.\n");
    console.error(usage());
    process.exit(1);
  }
  runSetup(config, { guardianWebhook }).catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
