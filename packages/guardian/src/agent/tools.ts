import { createSdkMcpServer, tool, type McpSdkServerConfigWithInstance } from "@anthropic-ai/claude-agent-sdk";
import { GuardianHandleSchema, GuardianOwnerIdSchema, type GuardianUserSummarySchema } from "@matrix-os/contracts/onboarding-guardian";
import { z } from "zod/v4";
import { capText, TOOL_RESULT_MAX_LINES, wrapUntrusted } from "./prompt.js";

// Read-only tools for one diagnosis run. Every tool is bound at construction
// to one validated clerkUserId/handle; no tool takes a user argument, so the
// model cannot point a query at another user. Outputs carry selected
// identifier-shaped fields only: never raw payloads or log message text, which
// can hold user content or secrets the model could echo into Slack.

export type GuardianToolUser = z.infer<typeof GuardianUserSummarySchema>;

export interface GuardianToolSources {
  posthog?: { host: string; apiKey: string; projectId: string };
  cloudLogging?: { projectId: string; getAccessToken: () => Promise<string> };
  loki?: { url: string; user?: string; password?: string };
  fetchImpl?: typeof fetch;
  now?: () => Date;
}

export interface GuardianToolHandlers {
  journeySnapshot(): Promise<string>;
  posthogEvents(limit: number): Promise<string>;
  cloudLogs(minutes: number): Promise<string>;
  lokiLogs(minutes: number): Promise<string>;
}

export const UNAVAILABLE = "unavailable";
const FETCH_TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const POSTHOG_MAX_LIMIT = 50;
const CLOUD_LOGS_MAX_MINUTES = 120;
const LOKI_MAX_MINUTES = 60;
// Same pattern as the contracts package's SAFE_SLUG.
const SAFE_SLUG = /^[a-z0-9][a-z0-9_-]{0,79}$/;
const POSTHOG_PROJECT_ID = /^\d{1,20}$/;
const GCP_PROJECT_ID = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;

function clampInt(value: number, min: number, max: number): number {
  return Number.isFinite(value) ? Math.min(max, Math.max(min, Math.trunc(value))) : min;
}

function str(value: unknown, max: number): string | undefined {
  return typeof value === "string" || typeof value === "number" ? capText(String(value), max) || undefined : undefined;
}

// Event names, error names and codes, severities and phases: short tokens with
// no spaces, so free text (emails, paths, sentences) is dropped, not truncated.
const IDENTIFIER = /^[A-Za-z0-9$][A-Za-z0-9_.:$-]*$/;

function ident(value: unknown, max: number): string | undefined {
  const text = str(value, max);
  return text !== undefined && IDENTIFIER.test(text) ? text : undefined;
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

class UpstreamError extends Error {
  constructor(readonly status: number) {
    super(`upstream status ${status}`);
    this.name = "UpstreamError";
  }
}

export function createGuardianToolHandlers(user: GuardianToolUser, sources: GuardianToolSources): GuardianToolHandlers {
  const clerkUserId = GuardianOwnerIdSchema.parse(user.clerkUserId);
  const handle = user.handle !== null && GuardianHandleSchema.safeParse(user.handle).success && SAFE_SLUG.test(user.handle)
    ? user.handle
    : null;
  const fetchImpl = sources.fetchImpl ?? fetch;
  const now = sources.now ?? (() => new Date());
  const snapshot = {
    clerkUserId,
    handle,
    phase: capText(user.journey.phase, 64),
    phaseEnteredAt: user.phaseEnteredAt,
    stalledSince: user.stalledSince,
    firstChatOkAt: user.firstChatOkAt ?? null,
    windowEndsAt: user.windowEndsAt ?? null,
    muted: user.muted,
    messagesToday: user.messagesToday,
  };

  async function fetchJson(url: string, init: RequestInit): Promise<unknown> {
    const response = await fetchImpl(url, { ...init, redirect: "error", signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!response.ok) {
      await response.body?.cancel();
      throw new UpstreamError(response.status);
    }
    const text = await response.text();
    if (text.length > MAX_RESPONSE_BYTES) throw new UpstreamError(response.status);
    return JSON.parse(text);
  }

  async function guarded(name: string, run: () => Promise<string>): Promise<string> {
    try {
      return await run();
    } catch (err: unknown) {
      console.error(`[guardian] agent tool ${name} failed:`, err instanceof Error ? err.name : "unknown");
      return UNAVAILABLE;
    }
  }

  return {
    async journeySnapshot() {
      return wrapUntrusted("journey_snapshot", [snapshot]);
    },

    async posthogEvents(limit) {
      const config = sources.posthog;
      if (!config || !POSTHOG_PROJECT_ID.test(config.projectId)) return UNAVAILABLE;
      return guarded("posthog_events", async () => {
        const body = {
          query: {
            kind: "HogQLQuery",
            // The user id stays a bound placeholder; the limit is a clamped
            // integer 1..50, inlined because LIMIT placeholders are not documented.
            query: `SELECT timestamp, event, properties.$exception_type, properties.errorCode, properties.phase FROM events WHERE distinct_id = {distinctId} AND timestamp > now() - INTERVAL 7 DAY ORDER BY timestamp DESC LIMIT ${clampInt(limit, 1, POSTHOG_MAX_LIMIT)}`,
            values: { distinctId: clerkUserId },
          },
        };
        const json = record(await fetchJson(`https://${config.host}/api/projects/${config.projectId}/query/`, {
          method: "POST",
          headers: { authorization: `Bearer ${config.apiKey}`, "content-type": "application/json" },
          body: JSON.stringify(body),
        }));
        const results = Array.isArray(json.results) ? json.results : [];
        const rows = results.slice(0, TOOL_RESULT_MAX_LINES).map(row => {
          const cells = Array.isArray(row) ? row : [];
          return {
            timestamp: ident(cells[0], 64),
            event: ident(cells[1], 120),
            errorName: ident(cells[2], 120),
            errorCode: ident(cells[3], 120),
            phase: ident(cells[4], 64),
          };
        });
        return wrapUntrusted("posthog_events", rows);
      });
    },

    async cloudLogs(minutes) {
      const config = sources.cloudLogging;
      if (!config || !GCP_PROJECT_ID.test(config.projectId)) return UNAVAILABLE;
      return guarded("cloud_logs", async () => {
        const since = new Date(now().getTime() - clampInt(minutes, 1, CLOUD_LOGS_MAX_MINUTES) * 60_000).toISOString();
        const token = await config.getAccessToken();
        const json = record(await fetchJson("https://logging.googleapis.com/v2/entries:list", {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify({
            resourceNames: [`projects/${config.projectId}`],
            filter: `jsonPayload.clerkUserId="${clerkUserId}" AND timestamp>="${since}"`,
            orderBy: "timestamp desc",
            pageSize: TOOL_RESULT_MAX_LINES,
          }),
        }));
        const entries = Array.isArray(json.entries) ? json.entries : [];
        const rows = entries.slice(0, TOOL_RESULT_MAX_LINES).map(raw => {
          const entry = record(raw);
          const payload = record(entry.jsonPayload);
          return {
            timestamp: ident(entry.timestamp, 64),
            severity: ident(entry.severity, 16),
            event: ident(payload.event, 120),
            errorName: ident(payload.errorName, 120),
            errorCode: ident(payload.errorCode, 120),
          };
        });
        return wrapUntrusted("cloud_logs", rows);
      });
    },

    async lokiLogs(minutes) {
      const config = sources.loki;
      if (!config || handle === null) return UNAVAILABLE;
      return guarded("loki_logs", async () => {
        const endMs = now().getTime();
        const startMs = endMs - clampInt(minutes, 1, LOKI_MAX_MINUTES) * 60_000;
        const url = new URL(`${config.url.replace(/\/+$/, "")}/loki/api/v1/query_range`);
        // The selector is built only from the validated slug.
        url.searchParams.set("query", `{handle="${handle}"}`);
        url.searchParams.set("start", String(BigInt(startMs) * 1_000_000n));
        url.searchParams.set("end", String(BigInt(endMs) * 1_000_000n));
        url.searchParams.set("limit", String(TOOL_RESULT_MAX_LINES));
        url.searchParams.set("direction", "backward");
        const headers: Record<string, string> = { accept: "application/json" };
        if (config.user && config.password) {
          headers.authorization = `Basic ${Buffer.from(`${config.user}:${config.password}`).toString("base64")}`;
        }
        const json = record(await fetchJson(url.toString(), { method: "GET", headers }));
        const streams = Array.isArray(record(json.data).result) ? record(json.data).result as unknown[] : [];
        const rows: Record<string, unknown>[] = [];
        for (const stream of streams) {
          const values = record(stream).values;
          for (const value of Array.isArray(values) ? values : []) {
            if (rows.length >= TOOL_RESULT_MAX_LINES) break;
            if (Array.isArray(value)) rows.push(lokiRow(value[0], value[1]));
          }
        }
        return wrapUntrusted("loki_logs", rows);
      });
    },
  };
}

function lokiRow(ns: unknown, line: unknown): Record<string, unknown> {
  const timestamp = typeof ns === "string" && /^\d{1,20}$/.test(ns)
    ? new Date(Number(BigInt(ns) / 1_000_000n)).toISOString()
    : undefined;
  const text = typeof line === "string" ? line : "";
  let parsed: Record<string, unknown> | null = null;
  if (text.startsWith("{")) {
    try {
      parsed = record(JSON.parse(text));
    } catch (err: unknown) {
      if (!(err instanceof SyntaxError)) throw err;
    }
  }
  // A plain-text line is only a timestamp: its text is never passed on.
  if (!parsed) return { timestamp };
  return {
    timestamp,
    severity: ident(parsed.level ?? parsed.severity, 16),
    event: ident(parsed.event, 120),
    errorName: ident(parsed.errorName, 120),
    errorCode: ident(parsed.errorCode, 120),
  };
}

export const GUARDIAN_MCP_SERVER_NAME = "guardian";

/** The handlers as an in-process MCP server; argument bounds are enforced in the schemas and again in the handlers. */
export function createGuardianMcpServer(handlers: GuardianToolHandlers): McpSdkServerConfigWithInstance {
  const text = (value: string) => ({ content: [{ type: "text" as const, text: value }] });
  const readOnly = { annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false } };
  return createSdkMcpServer({
    name: GUARDIAN_MCP_SERVER_NAME,
    version: "1.0.0",
    tools: [
      tool("journey_snapshot", "This user's onboarding journey state.", {}, async () => text(await handlers.journeySnapshot()), readOnly),
      tool("posthog_events", "This user's recent product events (last 7 days).", {
        limit: z.number().int().min(1).max(POSTHOG_MAX_LIMIT).default(20),
      }, async args => text(await handlers.posthogEvents(args.limit)), readOnly),
      tool("cloud_logs", "This user's recent platform log entries.", {
        minutes: z.number().int().min(1).max(CLOUD_LOGS_MAX_MINUTES).default(60),
      }, async args => text(await handlers.cloudLogs(args.minutes)), readOnly),
      tool("loki_logs", "Recent logs from this user's Matrix computer, when it ships logs.", {
        minutes: z.number().int().min(1).max(LOKI_MAX_MINUTES).default(30),
      }, async args => text(await handlers.lokiLogs(args.minutes)), readOnly),
    ],
  });
}
