#!/usr/bin/env node
// Provisions the Studio v2 launch funnel (spec 2793 R-FUN-2, J15) and the
// "WS-16 growth" SLO dashboard in PostHog. Idempotent: dashboards and insights
// are looked up by exact name first, so a second run creates nothing. Every
// insight excludes people with matrix_internal = true. Hamed runs it; agents do
// not hold the PostHog personal key.
//
// Usage:
//   POSTHOG_PERSONAL_API_KEY=phx_... POSTHOG_PROJECT_ID=12345 \
//     [POSTHOG_API_HOST=https://eu.posthog.com] \
//     bun run observability:posthog-funnel

import path from "node:path";
import { fileURLToPath } from "node:url";

const FETCH_TIMEOUT_MS = 10_000;
const DEFAULT_API_HOST = "https://eu.posthog.com";

export const FUNNEL_DASHBOARD = "Matrix launch funnel";
export const SLO_DASHBOARD = "WS-16 growth";

/** The seven J15 steps; sign-up, computer ready and paid are WS-15's events (R-FUN-4). */
export const FUNNEL_STEPS = [
  "matrix_marketing_landing_viewed",
  "lifecycle_signup_attributed",
  "free_runtime_ready",
  "matrix_agent_started",
  "matrix_agent_task_completed",
  "matrix_week2_return",
  "matrix_billing_checkout_completed",
];

const NOT_INTERNAL = { key: "matrix_internal", value: ["true"], operator: "is_not", type: "person" };

function funnel(name, breakdown) {
  return {
    dashboard: FUNNEL_DASHBOARD,
    name,
    query: {
      kind: "InsightVizNode",
      source: {
        kind: "FunnelsQuery",
        series: FUNNEL_STEPS.map((event) => ({ kind: "EventsNode", event })),
        funnelsFilter: { funnelWindowInterval: 30, funnelWindowIntervalUnit: "day" },
        properties: [NOT_INTERNAL],
        dateRange: { date_from: "-30d" },
        ...(breakdown ? { breakdownFilter: { breakdown, breakdown_type: "person" } } : {}),
      },
    },
  };
}

function trend(dashboard, name, series, extra = {}) {
  return {
    dashboard,
    name,
    query: {
      kind: "InsightVizNode",
      source: {
        kind: "TrendsQuery", interval: "day", series, properties: [NOT_INTERNAL], dateRange: { date_from: "-30d" }, ...extra,
      },
    },
  };
}

export const INSIGHTS = [
  funnel("Launch funnel by source", "$initial_utm_source"),
  funnel("Launch funnel by plan", "plan"),
  {
    dashboard: FUNNEL_DASHBOARD,
    name: "Activation rate (sign-up → first task)",
    query: {
      kind: "InsightVizNode",
      source: {
        kind: "FunnelsQuery",
        series: [{ kind: "EventsNode", event: "lifecycle_signup_attributed" }, { kind: "EventsNode", event: "matrix_activated" }],
        funnelsFilter: { funnelWindowInterval: 14, funnelWindowIntervalUnit: "day" },
        properties: [NOT_INTERNAL], dateRange: { date_from: "-30d" },
      },
    },
  },
  trend(FUNNEL_DASHBOARD, "Time to first task (p50, p90 seconds)", [
    { kind: "EventsNode", event: "matrix_activated", math: "median", math_property: "duration_seconds" },
    { kind: "EventsNode", event: "matrix_activated", math: "p90", math_property: "duration_seconds" },
  ]),
  trend(FUNNEL_DASHBOARD, "Week-2 return", [{ kind: "EventsNode", event: "matrix_week2_return", math: "dau" }]),
  trend(SLO_DASHBOARD, "Milestones reported by kind", [
    { kind: "EventsNode", event: "matrix_agent_started", math: "total" },
    { kind: "EventsNode", event: "matrix_agent_task_completed", math: "total" },
    { kind: "EventsNode", event: "matrix_activated", math: "total" },
  ]),
  trend(SLO_DASHBOARD, "Waitlist joins, invites, claims and expiries", [
    { kind: "EventsNode", event: "matrix_waitlist_joined", math: "total" },
    { kind: "EventsNode", event: "matrix_waitlist_invited", math: "total" },
    { kind: "EventsNode", event: "matrix_waitlist_claimed", math: "total" },
    { kind: "EventsNode", event: "matrix_waitlist_hold_expired", math: "total" },
  ]),
  trend(SLO_DASHBOARD, "Run shares published and viewed", [
    { kind: "EventsNode", event: "matrix_run_share_published", math: "total" },
    { kind: "EventsNode", event: "matrix_run_share_viewed", math: "total" },
  ]),
  trend(SLO_DASHBOARD, "Daily limit reached and actions", [
    { kind: "EventsNode", event: "matrix_daily_limit_reached", math: "total" },
    { kind: "EventsNode", event: "matrix_daily_limit_action", math: "total" },
  ], { breakdownFilter: { breakdown: "action", breakdown_type: "event" } }),
  trend(SLO_DASHBOARD, "Growth errors", [
    { kind: "EventsNode", event: "$exception", math: "total", properties: [{ key: "source", value: ["growth"], operator: "exact", type: "event" }] },
  ]),
];

export function readConfig(env) {
  const apiKey = env.POSTHOG_PERSONAL_API_KEY;
  const projectId = env.POSTHOG_PROJECT_ID;
  if (!apiKey || !projectId || !/^[0-9]{1,12}$/.test(projectId)) return null;
  return { apiKey, projectId, apiHost: (env.POSTHOG_API_HOST || DEFAULT_API_HOST).replace(/\/+$/, "") };
}

async function apiRequest(config, requestPath, { method = "GET", body, fetch: fetchImpl } = {}) {
  const doFetch = fetchImpl ?? globalThis.fetch;
  const response = await doFetch(`${config.apiHost}${requestPath}`, {
    method,
    headers: { Authorization: `Bearer ${config.apiKey}`, "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  // Status only: never echo response bodies or the key.
  if (!response.ok) throw new Error(`PostHog API ${method} ${requestPath} failed with status ${response.status}`);
  return response.json();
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

async function findByExactName(config, listPath, name, deps) {
  let requestPath = `${listPath}?search=${encodeURIComponent(name)}&limit=300`;
  while (requestPath) {
    const page = await apiRequest(config, requestPath, deps);
    const match = (Array.isArray(page?.results) ? page.results : []).find((item) => item?.name === name);
    if (match) return match;
    requestPath = toApiPath(page?.next);
  }
  return null;
}

async function ensureDashboard(config, name, description, deps) {
  const listPath = `/api/projects/${config.projectId}/dashboards/`;
  const existing = await findByExactName(config, listPath, name, deps);
  if (existing) return { id: existing.id, created: false };
  const created = await apiRequest(config, listPath, { method: "POST", body: { name, description, pinned: true }, ...deps });
  return { id: created.id, created: true };
}

export async function runSetup(config, deps = {}) {
  const log = deps.log ?? console.log;
  const dashboards = {
    [FUNNEL_DASHBOARD]: await ensureDashboard(config, FUNNEL_DASHBOARD,
      "J15 launch funnel: visitor → sign-up → computer ready → agent started → task completed → week-2 return → paid. Internal people excluded. Provisioned by scripts/observability/setup-posthog-funnel.mjs.", deps),
    [SLO_DASHBOARD]: await ensureDashboard(config, SLO_DASHBOARD,
      "Studio v2 WS-16 growth SLOs (spec 2793 §16). Provisioned by scripts/observability/setup-posthog-funnel.mjs.", deps),
  };
  let created = Object.values(dashboards).filter((dashboard) => dashboard.created).length;
  const listPath = `/api/projects/${config.projectId}/insights/`;
  for (const insight of INSIGHTS) {
    const existing = await findByExactName(config, listPath, insight.name, deps);
    if (existing) {
      log(`Insight "${insight.name}" already exists`);
      continue;
    }
    await apiRequest(config, listPath, {
      method: "POST",
      body: { name: insight.name, saved: true, dashboards: [dashboards[insight.dashboard].id], query: insight.query },
      ...deps,
    });
    created += 1;
    log(`Created insight "${insight.name}"`);
  }
  log(`Done: ${created} created.`);
  return { created };
}

const isCli = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isCli) {
  const config = readConfig(process.env);
  if (!config) {
    console.error("Missing or invalid POSTHOG_PERSONAL_API_KEY or POSTHOG_PROJECT_ID.");
    process.exit(1);
  }
  runSetup(config).catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
