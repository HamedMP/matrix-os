import { OAuth2Client } from "google-auth-library";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod/v4";
import { GuardianOwnerIdSchema } from "@matrix-os/contracts/onboarding-guardian";
import {
  errorClassOf,
  safeHandle,
  safePhase,
  safeTimestamp,
  type GuardianSignal,
  type SignalSeverity,
  type SignalSink,
} from "../signals.js";

// Cloud Logging sink -> Pub/Sub push -> here. Pub/Sub signs each push with a
// Google OIDC token whose audience is pinned to this endpoint. Only entries
// that carry `jsonPayload.clerkUserId` become signals; everything else is
// acknowledged and dropped so Pub/Sub does not redeliver it forever.
// The sink also carries `journey.*` INFO entries (e.g. every `journey.phase`
// transition): those become `info` signals, which are context for a case and
// never open one. The exception is a `journey.phase` transition to
// `provisioning_failed`: several provisioning failure paths log no
// owner-attributed WARNING/ERROR, so that transition is the only signal and
// becomes a `warning`. The Guardian's own failure logs are dropped here so they
// cannot feed back in as new cases.

/**
 * 256 KiB. Pub/Sub carries the log entry base64-encoded (4/3 larger) inside a
 * JSON envelope, so a lower cap would 413 the WARNING/ERROR entries with stack
 * traces, which then retry 5 times and land in the dead-letter topic.
 * Keep in step with logs-edge `max_size` for this route.
 */
export const PUBSUB_BODY_LIMIT = 256 * 1024;
const OIDC_TIMEOUT_MS = 10_000;

export interface OidcClaims {
  email?: string;
  email_verified?: boolean;
}

/** Verifies a Google-signed ID token for `audience`; throws when it is not valid. */
export type OidcVerifier = (idToken: string, audience: string) => Promise<OidcClaims>;

export function createGoogleOidcVerifier(): OidcVerifier {
  // Google's signing certificates are fetched (and cached) through this transporter.
  const client = new OAuth2Client({ transporterOptions: { timeout: OIDC_TIMEOUT_MS } });
  return async (idToken, audience) => {
    const ticket = await client.verifyIdToken({ idToken, audience });
    const payload = ticket.getPayload();
    return { email: payload?.email, email_verified: payload?.email_verified };
  };
}

export interface PubsubRouteOptions {
  audience: string;
  /** The token's verified email must equal this push service account. */
  serviceAccountEmail: string;
  verifyIdToken?: OidcVerifier;
  onSignal: SignalSink;
  now?: () => Date;
}

const EnvelopeSchema = z.object({
  message: z.object({
    data: z.string().min(1).max(PUBSUB_BODY_LIMIT).regex(/^[A-Za-z0-9+/_-]+={0,2}$/),
    messageId: z.string().max(256).optional(),
    publishTime: z.string().max(64).optional(),
  }),
  subscription: z.string().max(512).optional(),
});

const LogEntrySchema = z.object({
  insertId: z.unknown().optional(),
  timestamp: z.unknown().optional(),
  severity: z.unknown().optional(),
  jsonPayload: z.record(z.string(), z.unknown()).optional(),
});

const SAFE_CODE = /^[A-Za-z0-9_.-]{1,64}$/;
const SAFE_EVENT = /^[A-Za-z0-9_.:-]{1,120}$/;
const SAFE_INSERT_ID = /^[A-Za-z0-9_-]{1,128}$/;
const SAFE_REQUEST_ID = /^[A-Za-z0-9_.:-]{1,128}$/;

function str(value: unknown, pattern: RegExp): string | undefined {
  return typeof value === "string" && pattern.test(value) ? value : undefined;
}

function bearer(c: Context): string | undefined {
  const header = c.req.header("authorization");
  return header?.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() || undefined : undefined;
}

// Events the Guardian path itself logs (platform guardian routes, VPS
// delivery, the journey's Guardian card and mute calls).
const OWN_EVENT = /^(?:guardian\.|journey\.guardian_)/;

const ERROR_SEVERITIES = new Set(["ERROR", "CRITICAL", "ALERT", "EMERGENCY"]);

/** Cloud Logging severity to signal severity; anything below WARNING, missing or unknown is `info`. */
export function severityOf(value: unknown): SignalSeverity {
  if (typeof value !== "string") return "info";
  const upper = value.toUpperCase();
  if (ERROR_SEVERITIES.has(upper)) return "error";
  return upper === "WARNING" ? "warning" : "info";
}

const FAILED_PHASE = "provisioning_failed";

/** A `journey.phase` transition into `provisioning_failed`, whatever severity it was logged at. */
function isProvisioningFailedPhase(payload: Record<string, unknown>): boolean {
  return payload.event === "journey.phase" && (payload.to === FAILED_PHASE || payload.phase === FAILED_PHASE);
}

/** Maps one Cloud Logging entry (platform structured log) to a signal, or null to drop it. */
export function logEntryToSignal(entry: z.infer<typeof LogEntrySchema>, now: Date): GuardianSignal | null {
  const payload = entry.jsonPayload;
  if (!payload) return null;
  const owner = GuardianOwnerIdSchema.safeParse(payload.clerkUserId);
  if (!owner.success) return null;
  if (typeof payload.event === "string" && OWN_EVENT.test(payload.event)) return null;
  const event = typeof payload.event === "string" ? payload.event.slice(0, 120) : str(entry.severity, SAFE_CODE) ?? "log";
  const failedPhase = isProvisioningFailedPhase(payload);
  const evidence: GuardianSignal["evidence"] = [];
  const insertId = str(entry.insertId, SAFE_INSERT_ID);
  if (insertId) evidence.push({ kind: "cloudrun_log", ref: insertId });
  const requestId = str(payload.requestId, SAFE_REQUEST_ID);
  if (requestId) evidence.push({ kind: "request", ref: requestId });
  const signal: GuardianSignal = {
    source: "cloudrun",
    trust: "server",
    clerkUserId: owner.data,
    errorClass: failedPhase ? errorClassOf("journey", FAILED_PHASE) : errorClassOf(event, str(payload.errorCode, SAFE_CODE)),
    // The entry's own severity, as Cloud Logging indexed it, is the one the sink filtered on,
    // raised to at least `warning` for a provisioning failure reported only by its phase.
    severity: failedPhase && severityOf(entry.severity) === "info" ? "warning" : severityOf(entry.severity),
    at: safeTimestamp(entry.timestamp, now),
    evidence,
  };
  const handle = safeHandle(payload.handle);
  if (handle) signal.handle = handle;
  const phase = safePhase(payload.phase);
  if (phase) signal.phase = phase;
  return signal;
}

function decodeEntry(data: string): unknown {
  const decoded = Buffer.from(data, "base64").toString("utf8");
  try {
    return JSON.parse(decoded) as unknown;
  } catch (err: unknown) {
    if (err instanceof SyntaxError) return undefined;
    throw err;
  }
}

export function createPubsubRoutes(options: PubsubRouteOptions): Hono {
  const app = new Hono();
  // Fail closed: without a pinned account, any Google-signed token for the audience would pass.
  if (!options.serviceAccountEmail) throw new Error("pubsub service account email is required");
  const verify = options.verifyIdToken ?? createGoogleOidcVerifier();
  const now = options.now ?? (() => new Date());

  async function authorized(c: Context): Promise<boolean> {
    const token = bearer(c);
    if (!token || token.length > 8192) return false;
    let claims: OidcClaims;
    try {
      claims = await verify(token, options.audience);
    } catch (err: unknown) {
      console.warn("[guardian] pubsub token rejected:", err instanceof Error ? err.name : "unknown");
      return false;
    }
    if (claims.email_verified !== true) return false;
    return claims.email === options.serviceAccountEmail;
  }

  app.post("/ingest/pubsub", bodyLimit({ maxSize: PUBSUB_BODY_LIMIT }), async (c) => {
    if (!await authorized(c)) return c.json({ error: "Unauthorized" }, 401);
    let raw: unknown;
    try {
      raw = JSON.parse(await c.req.text());
    } catch (err: unknown) {
      if (err instanceof SyntaxError) return c.json({ error: "Invalid request" }, 400);
      throw err;
    }
    const envelope = EnvelopeSchema.safeParse(raw);
    if (!envelope.success) return c.json({ error: "Invalid request" }, 400);
    const entry = LogEntrySchema.safeParse(decodeEntry(envelope.data.message.data));
    if (!entry.success) return c.json({ error: "Invalid request" }, 400);
    const signal = logEntryToSignal(entry.data, now());
    if (signal) options.onSignal(signal);
    return c.json({ ok: true });
  });

  return app;
}
