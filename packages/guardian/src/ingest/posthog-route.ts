import { createHmac, timingSafeEqual } from "node:crypto";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod/v4";
import { GuardianOwnerIdSchema } from "@matrix-os/contracts/onboarding-guardian";
import {
  errorClassOf,
  safeHandle,
  safePhase,
  safeTimestamp,
  type GuardianSignal,
  type SignalSink,
} from "../signals.js";

// PostHog webhook destination -> here. The destination's body template must be
//   { "event": {event}, "person": {person}, "replayUrl": "<replay link>" }
// and the request must carry `x-posthog-signature`: hex HMAC-SHA256 of the raw
// body with POSTHOG_WEBHOOK_SECRET. Only failure and journey events become signals.

export interface PosthogRouteOptions {
  secret: string;
  /** Host that person and replay links must use, e.g. `eu.posthog.com`. */
  appHost: string;
  onSignal: SignalSink;
  now?: () => Date;
}

const WebhookSchema = z.object({
  event: z.object({
    event: z.string().min(1).max(200),
    distinct_id: z.string().max(200).nullish(),
    timestamp: z.string().max(64).nullish(),
    properties: z.record(z.string(), z.unknown()).nullish(),
  }),
  person: z.object({ url: z.string().max(2048).nullish() }).nullish(),
  replayUrl: z.string().max(2048).nullish(),
});
type Webhook = z.infer<typeof WebhookSchema>;

/** 64 KiB: the webhook forwards a handful of short properties, never stack traces. */
export const POSTHOG_BODY_LIMIT = 64 * 1024;
const FAILURE_EVENTS = new Set(["$exception", "onboarding_failed", "matrix_vps_provision_failed"]);
const SAFE_CODE = /^[A-Za-z0-9_.-]{1,64}$/;
const SIGNATURE = /^[a-f0-9]{64}$/i;
const LINK_MAX = 256;
/** PostHog person and replay pages; nothing else, so no free text reaches a prompt. */
const LINK_PATH = /^\/project\/\d{1,12}\/(person|replay)\/[A-Za-z0-9_-]{1,128}$/;

export function isWatchedPosthogEvent(event: string): boolean {
  return FAILURE_EVENTS.has(event) || /^journey\.[a-z0-9_.-]{1,100}$/.test(event);
}

function code(value: unknown): string | undefined {
  return typeof value === "string" && SAFE_CODE.test(value) ? value : undefined;
}

function exceptionType(properties: Record<string, unknown>): string | undefined {
  const types = properties.$exception_types;
  const list = properties.$exception_list;
  return code(properties.$exception_type)
    ?? (Array.isArray(types) ? code(types[0]) : undefined)
    ?? (Array.isArray(list) && typeof list[0] === "object" && list[0] !== null ? code((list[0] as { type?: unknown }).type) : undefined);
}

/**
 * A link of at most 256 characters: https on the configured PostHog host, with
 * path `/project/<id>/(person|replay)/<id>` and no query or fragment. Otherwise undefined.
 */
export function posthogLink(value: string | null | undefined, appHost: string): string | undefined {
  if (!value || value.length > LINK_MAX) return undefined;
  let url: URL;
  try {
    url = new URL(value);
  } catch (err: unknown) {
    if (err instanceof TypeError) return undefined;
    throw err;
  }
  const ok = url.protocol === "https:" && url.hostname === appHost.toLowerCase() && !url.port
    && !url.username && !url.password && !url.search && !url.hash && !value.includes("?") && !value.includes("#")
    && LINK_PATH.test(url.pathname);
  return ok && url.toString().length <= LINK_MAX ? url.toString() : undefined;
}

export function posthogEventToSignal(body: Webhook, appHost: string, now: Date): GuardianSignal | null {
  const { event } = body;
  if (!isWatchedPosthogEvent(event.event)) return null;
  const properties = event.properties ?? {};
  const owner = GuardianOwnerIdSchema.safeParse(event.distinct_id ?? properties.clerkUserId);
  if (!owner.success) return null;
  const detail = event.event === "$exception" ? exceptionType(properties) : code(properties.errorCode);
  const evidence: GuardianSignal["evidence"] = [];
  const person = posthogLink(body.person?.url, appHost);
  if (person) evidence.push({ kind: "posthog_person", ref: person });
  const replay = posthogLink(body.replayUrl, appHost);
  if (replay) evidence.push({ kind: "posthog_replay", ref: replay });
  const signal: GuardianSignal = {
    source: "posthog",
    trust: "client",
    clerkUserId: owner.data,
    errorClass: errorClassOf(event.event, detail),
    // Journey events report progress; failures and exceptions report errors. Client trust either way.
    severity: event.event.startsWith("journey.") ? "info" : "error",
    at: safeTimestamp(event.timestamp, now),
    evidence,
  };
  const handle = safeHandle(properties.handle);
  if (handle) signal.handle = handle;
  const phase = safePhase(properties.phase);
  if (phase) signal.phase = phase;
  return signal;
}

function signatureValid(raw: string, header: string | undefined, secret: string): boolean {
  const provided = header?.trim().replace(/^sha256=/i, "");
  if (!provided || !SIGNATURE.test(provided)) return false;
  const expected = createHmac("sha256", secret).update(raw, "utf8").digest();
  const actual = Buffer.from(provided, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function createPosthogRoutes(options: PosthogRouteOptions): Hono {
  const app = new Hono();
  const now = options.now ?? (() => new Date());

  app.post("/ingest/posthog", bodyLimit({ maxSize: POSTHOG_BODY_LIMIT }), async (c) => {
    const header = c.req.header("x-posthog-signature");
    if (!header) return c.json({ error: "Unauthorized" }, 401);
    const raw = await c.req.text();
    if (!signatureValid(raw, header, options.secret)) return c.json({ error: "Unauthorized" }, 401);
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch (err: unknown) {
      if (err instanceof SyntaxError) return c.json({ error: "Invalid request" }, 400);
      throw err;
    }
    const body = WebhookSchema.safeParse(json);
    if (!body.success) return c.json({ error: "Invalid request" }, 400);
    const signal = posthogEventToSignal(body.data, options.appHost, now());
    if (signal) options.onSignal(signal);
    return c.json({ ok: true });
  });

  return app;
}
