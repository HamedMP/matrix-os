/**
 * Linear agent routes on the platform (spec 2730 "Platform pieces" 4, "Auth matrix"):
 * - `POST /api/auth/factory/linear/install` and `GET …/callback`: Clerk session, allowlisted owner,
 *   and no account deletion pending: the state and the credential write run under the owner's
 *   account-deletion lock, so a grant can never land during or after the owner's erasure.
 * - `POST /webhooks/factory/linear`: Linear signature and timestamp, 1 MiB body; the event
 *   receipt is written under the owner's account-deletion lock and refused while deletion is pending.
 * - `POST /internal/factory/linear/activity`: runtime token of the owner's main computer only; the
 *   intent is written under the owner's account-deletion lock.
 * Clients get stable codes only; provider details stay in server logs.
 */
import { createHash, randomBytes } from "node:crypto";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod/v4";
import {
  FactoryLinearActivityRequestSchema, PLATFORM_FACTORY_PATHS, factoryErrorBody, type FactoryErrorCode,
} from "@matrix-os/contracts/factory";
import type { LinearActorResolver } from "./actors.js";
import { LINEAR_AGENT_SCOPES, LinearApiError, type LinearAgentApi } from "./api.js";
import { assertPublicOrigin, type FactoryLinearConfig } from "./config.js";
import { stableLinearUuid, type LinearForwarder } from "./forwarder.js";
import { sealLinearEvent } from "./outbox.js";
import { FactoryLinearRepositoryError, type FactoryLinearRepository } from "./repository.js";
import { sealSecret } from "./secret-box.js";
import { linearTokenContext, type LinearTokenSource } from "./tokens.js";
import { linearTimestampFresh, parseLinearWebhook, verifyLinearSignature } from "./webhook.js";

export const LINEAR_CONNECTED_PATH = "/?factory-linear=connected";
const SMALL_BODY = 16 * 1024;
const WEBHOOK_BODY = 1024 * 1024;
const CallbackQuerySchema = z.strictObject({ code: z.string().min(1).max(1024), state: z.string().regex(/^[A-Za-z0-9_-]{43}$/) });
const OrganizationOnly = z.object({ organizationId: z.string().min(1).max(128) }).passthrough();
const OAuthAppEvent = z.object({
  type: z.literal("OAuthApp"), action: z.string().max(40), organizationId: z.string().min(1).max(128), webhookTimestamp: z.number(),
}).passthrough();
const ACTIVITY_RETRY_AFTER_SECONDS = "5";

export interface FactoryLinearRouteDeps {
  config: FactoryLinearConfig;
  repository: FactoryLinearRepository;
  api: LinearAgentApi;
  tokens: LinearTokenSource;
  forwarder: LinearForwarder;
  /** Learns the owner's own Linear user at install (best effort). */
  actors?: LinearActorResolver;
  /** The signed-in Matrix owner from the Clerk session; never a runtime token. */
  resolveOwner(c: Context): Promise<string | null>;
  /** The `software-factory` flag for this owner (factory/access.ts). */
  ownerAllowed(ownerId: string): boolean | Promise<boolean>;
  /**
   * Runs `work` in one transaction holding the owner's account-deletion lock, with a
   * repository on that transaction; throws `FactoryLinearOwnerBlockedError` while the
   * owner's account deletion is pending or done.
   */
  withOwnerAdmission<T>(ownerId: string, work: (repository: FactoryLinearRepository) => Promise<T>): Promise<T>;
  /** The owner of the calling computer when it is that owner's primary (main) computer; else null. */
  authenticateMainComputer(c: Context): Promise<{ ownerId: string } | null>;
  /** Best-effort work that runs after the response; the owner drains it on shutdown. */
  background: LinearBackgroundTasks;
  now?: () => Date;
}

/** The owner's account deletion is pending (or done): no new Linear grants. */
export class FactoryLinearOwnerBlockedError extends Error {
  constructor() {
    super("Account deletion is pending");
    this.name = "FactoryLinearOwnerBlockedError";
  }
}

/** At most this many session-link updates run after their responses at once; more are skipped and logged. */
export const LINEAR_BACKGROUND_TASKS_MAX = 64;

export interface LinearBackgroundTasks {
  /** Starts `task` unless one with the same key is running, the set is full, or it is closed. */
  run(key: string, task: () => Promise<void>): void;
  /** Settles when every running task has finished. */
  idle(): Promise<void>;
  /** Refuses new tasks, then waits for the running ones. */
  close(): Promise<void>;
}

export function createLinearBackgroundTasks(max = LINEAR_BACKGROUND_TASKS_MAX): LinearBackgroundTasks {
  const running = new Map<string, Promise<void>>();
  let closed = false;
  const idle = async () => {
    while (running.size) await Promise.allSettled([...running.values()]);
  };
  return {
    run(key, task) {
      if (closed || running.has(key)) return;
      if (running.size >= max) {
        console.warn("[factory-linear] background task skipped: too many in flight");
        return;
      }
      const promise = task()
        .catch((error: unknown) => console.warn("[factory-linear] background task failed", error instanceof Error ? error.name : "UnknownError"))
        .finally(() => { running.delete(key); });
      running.set(key, promise);
    },
    idle,
    async close() {
      closed = true;
      await idle();
    },
  };
}

const digest = (text: string) => createHash("sha256").update(text).digest("hex");
/** Sessions whose external URL was set by this instance (bounded; a restart only repeats one idempotent update). */
export const LINEAR_SESSION_URL_CACHE_MAX = 1024;
export const LINEAR_SESSION_URL_LABEL = "Run in Control Tower";

function fail(c: Context, code: FactoryErrorCode, status: 400 | 401 | 403 | 404 | 409 | 413 | 429 | 502 | 503) {
  c.header("Cache-Control", "no-store");
  return c.json(factoryErrorBody(code), status);
}

export function createFactoryLinearRoutes(deps: FactoryLinearRouteDeps): Hono {
  const app = new Hono();
  const now = deps.now ?? (() => new Date());
  const origin = assertPublicOrigin(deps.config.publicBaseUrl);
  const redirectUri = new URL(PLATFORM_FACTORY_PATHS.linearCallback, origin).toString();
  const small = bodyLimit({ maxSize: SMALL_BODY, onError: (c) => fail(c, "payload_too_large", 413) });
  const webhookLimit = bodyLimit({ maxSize: WEBHOOK_BODY, onError: (c) => fail(c, "payload_too_large", 413) });
  const sessionUrls = new Set<string>();

  /** Best effort: point the session at the run; a failure is logged and never fails the activity. */
  async function linkSession(accessToken: string, sessionId: string, url: string): Promise<void> {
    const key = `${sessionId}\n${url}`;
    if (!deps.api.setSessionExternalUrl || sessionUrls.has(key)) return;
    try {
      await deps.api.setSessionExternalUrl({ accessToken, sessionId, url, label: LINEAR_SESSION_URL_LABEL });
      sessionUrls.add(key);
      while (sessionUrls.size > LINEAR_SESSION_URL_CACHE_MAX) sessionUrls.delete(sessionUrls.values().next().value!);
    } catch (error) {
      console.warn("[factory-linear] session external URL not set", error instanceof LinearApiError ? error.code : error instanceof Error ? error.name : "UnknownError");
    }
  }

  app.onError((error, c) => {
    console.warn("[factory-linear] request failed", error.name);
    return fail(c, "internal_error", 503);
  });

  /** `work` under the owner's account-deletion lock; null while that deletion is pending or done. */
  async function admitted<T>(ownerId: string, work: (repository: FactoryLinearRepository) => Promise<T | null>): Promise<T | null> {
    try {
      return await deps.withOwnerAdmission(ownerId, work);
    } catch (error) {
      if (error instanceof FactoryLinearOwnerBlockedError) return null;
      throw error;
    }
  }

  async function allowedOwner(c: Context): Promise<string | null> {
    const ownerId = await deps.resolveOwner(c);
    if (!ownerId || !(await deps.ownerAllowed(ownerId))) return null;
    return ownerId;
  }

  app.post(PLATFORM_FACTORY_PATHS.linearInstall, small, async (c) => {
    if (c.req.header("origin") !== origin.origin) return fail(c, "forbidden", 403);
    const ownerId = await allowedOwner(c);
    if (!ownerId) return fail(c, "forbidden", 403);
    const state = randomBytes(32).toString("base64url");
    try {
      await deps.withOwnerAdmission(ownerId, (repository) => repository.createOAuthState(digest(state), ownerId));
    } catch (error) {
      if (error instanceof FactoryLinearRepositoryError && error.code === "capacity") return fail(c, "rate_limited", 429);
      if (error instanceof FactoryLinearOwnerBlockedError) return fail(c, "forbidden", 409);
      throw error;
    }
    const url = new URL("https://linear.app/oauth/authorize");
    url.search = new URLSearchParams({
      client_id: deps.config.clientId, redirect_uri: redirectUri, response_type: "code",
      scope: LINEAR_AGENT_SCOPES.join(","), actor: "app", state,
    }).toString();
    c.header("Cache-Control", "no-store");
    return c.json({ url: url.toString() });
  });

  app.get(PLATFORM_FACTORY_PATHS.linearCallback, async (c) => {
    c.header("Cache-Control", "no-store");
    c.header("Referrer-Policy", "no-referrer");
    const ownerId = await allowedOwner(c);
    if (!ownerId) return fail(c, "forbidden", 403);
    const query = CallbackQuerySchema.safeParse(c.req.query());
    if (!query.success) return fail(c, "invalid_request", 400);
    // The state names its owner; a different signed-in owner (or a replay) cannot use it.
    if (!(await deps.repository.consumeOAuthState(digest(query.data.state), ownerId))) return fail(c, "invalid_request", 400);
    try {
      const tokens = await deps.api.exchangeCode({ code: query.data.code, redirectUri });
      const identity = await deps.api.identity({ accessToken: tokens.accessToken });
      const org = identity.organizationId;
      // `viewer` is the app user under actor=app, so the owner's own Linear user is found by their email.
      const ownerLinearUserId = deps.actors ? await deps.actors.ownerLinearUser({ ownerId, accessToken: tokens.accessToken }) : null;
      // Linear calls stay outside the lock; only the credential write holds it.
      await deps.withOwnerAdmission(ownerId, (repository) => repository.saveInstallation({
        organizationId: org, organizationName: identity.organizationName, ownerId, installedBy: ownerId, appUserId: identity.appUserId,
        ownerLinearUserId,
        encryptedAccessToken: sealSecret(tokens.accessToken, deps.config.tokenEncryptionKey, linearTokenContext(org, "access")),
        encryptedRefreshToken: tokens.refreshToken ? sealSecret(tokens.refreshToken, deps.config.tokenEncryptionKey, linearTokenContext(org, "refresh")) : null,
        accessExpiresAt: tokens.expiresAt,
      }));
    } catch (error) {
      if (error instanceof FactoryLinearRepositoryError && error.code === "workspace_taken") return fail(c, "forbidden", 409);
      if (error instanceof FactoryLinearOwnerBlockedError) return fail(c, "forbidden", 409);
      if (error instanceof LinearApiError) {
        console.warn("[factory-linear] install failed", error.code);
        return fail(c, "linear_unavailable", 502);
      }
      throw error;
    }
    if (c.req.header("accept")?.includes("text/html")) return c.redirect(new URL(LINEAR_CONNECTED_PATH, origin).toString(), 303);
    return c.json({ connected: true });
  });

  app.post(PLATFORM_FACTORY_PATHS.linearWebhook, webhookLimit, async (c) => {
    const raw = await c.req.text();
    if (!verifyLinearSignature({ secret: deps.config.webhookSecret, signature: c.req.header("linear-signature"), body: raw })) {
      return fail(c, "forbidden", 401);
    }
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch (error) {
      if (error instanceof SyntaxError) return fail(c, "invalid_request", 400);
      throw error;
    }
    const org = OrganizationOnly.safeParse(body);
    if (!org.success) return fail(c, "invalid_request", 400);
    const installation = await deps.repository.getInstallation(org.data.organizationId);
    // Not (or no longer) installed by a Matrix owner: acknowledge so Linear stops retrying.
    if (!installation) return c.json({ ok: true });
    const revoked = OAuthAppEvent.safeParse(body);
    if (revoked.success) {
      if (!linearTimestampFresh(revoked.data.webhookTimestamp, now())) return fail(c, "forbidden", 401);
      if (revoked.data.action === "revoked") await deps.repository.revokeInstallation(installation.organization_id, new Date(revoked.data.webhookTimestamp));
      return c.json({ ok: true });
    }
    const parsed = parseLinearWebhook(body, { now: now(), appUserId: installation.app_user_id });
    if (!parsed.ok) {
      if (parsed.reason === "stale") return fail(c, "forbidden", 401);
      if (parsed.reason === "invalid") return fail(c, "invalid_request", 400);
      return c.json({ ok: true });
    }
    if (!deps.forwarder.hasCapacity()) return fail(c, "rate_limited", 503);
    // The receipt and the sealed event are one row, written before Linear hears success: a crash
    // after this answer leaves the event for recovery instead of losing it behind its receipt.
    // It is written under the owner's account-deletion lock after a fresh installation read, so
    // an erasure that committed after the read above cannot be followed by owner-linked data.
    const pending = { sealedEvent: sealLinearEvent(parsed.event, deps.config.tokenEncryptionKey), sessionId: parsed.event.payload.sessionId, ownerId: installation.owner_id };
    const receipt = await admitted(installation.owner_id, async (repository) => {
      const current = await repository.getInstallation(installation.organization_id);
      if (!current || current.owner_id !== installation.owner_id) return null;
      return { seen: await repository.markEventSeen(current.organization_id, parsed.event.eventId, pending), current };
    });
    // Erased, deleting, or no longer this owner's workspace: acknowledge so Linear stops retrying.
    if (!receipt) return c.json({ ok: true });
    if (!receipt.seen) return c.json({ ok: true, duplicate: true });
    if (!deps.forwarder.accept(parsed.event, receipt.current)) {
      // Not forwarded: drop the receipt so Linear's retry is not mistaken for a duplicate.
      await deps.repository.forgetEvent(installation.organization_id, parsed.event.eventId);
      return fail(c, "rate_limited", 503);
    }
    return c.json({ ok: true });
  });

  app.post(PLATFORM_FACTORY_PATHS.linearActivity, small, async (c) => {
    const caller = await deps.authenticateMainComputer(c);
    if (!caller) return fail(c, "forbidden", 403);
    let json: unknown;
    try {
      json = await c.req.json();
    } catch (error) {
      if (error instanceof SyntaxError) return fail(c, "invalid_request", 400);
      throw error;
    }
    const request = FactoryLinearActivityRequestSchema.safeParse(json);
    if (!request.success) return fail(c, "invalid_request", 400);
    const input = request.data;
    const installation = await deps.repository.getInstallation(input.organizationId);
    if (!installation || installation.owner_id !== caller.ownerId) return fail(c, "not_found", 404);
    // The intent is written under the owner's deletion lock after a fresh read, so erasure is never followed by one.
    const reserved = await admitted(caller.ownerId, async (repository) => {
      const current = await repository.getInstallation(input.organizationId);
      return current?.owner_id === caller.ownerId ? repository.reserveActivity(input.organizationId, input.clientMessageId, caller.ownerId) : null;
    });
    if (!reserved || reserved.row.owner_id !== caller.ownerId) return fail(c, "not_found", 404);
    const { row } = reserved;
    const sent = (intent: typeof row) => c.json({ sessionId: intent.session_id ?? input.sessionId, activityId: intent.activity_id });
    if (row.state === "sent") return sent(row);
    // One request at a time owns a prepared intent, so concurrent retries never open two sessions.
    const claimed = await deps.repository.claimActivity(input.organizationId, input.clientMessageId, caller.ownerId);
    if (!claimed) {
      const current = await deps.repository.getActivity(input.organizationId, input.clientMessageId);
      if (current?.state === "sent") return sent(current);
      c.header("Retry-After", ACTIVITY_RETRY_AFTER_SECONDS);
      return fail(c, "rate_limited", 429);
    }
    try {
      const accessToken = await deps.tokens.accessToken(installation);
      let sessionId = claimed.session_id ?? input.sessionId;
      if (!sessionId) ({ sessionId } = await deps.api.createSessionOnIssue({ accessToken, issueId: input.issueIdentifier! }));
      if (sessionId !== claimed.session_id) await deps.repository.recordActivitySession(input.organizationId, input.clientMessageId, sessionId);
      const { activityId } = await deps.api.createActivity({
        accessToken, sessionId, kind: input.kind, body: input.body,
        activityId: stableLinearUuid(input.organizationId, "activity", input.clientMessageId),
      });
      await deps.repository.completeActivity(input.organizationId, input.clientMessageId, activityId);
      // Optional: never holds the delivery confirmation (the gateway's request has a 10 s budget).
      const externalUrl = input.externalUrl;
      if (externalUrl && deps.api.setSessionExternalUrl && !sessionUrls.has(`${sessionId}\n${externalUrl}`)) {
        deps.background.run(`${sessionId}\n${externalUrl}`, () => linkSession(accessToken, sessionId, externalUrl));
      }
      return c.json({ sessionId, activityId });
    } catch (error) {
      await deps.repository.releaseActivity(input.organizationId, input.clientMessageId);
      if (error instanceof LinearApiError) {
        console.warn("[factory-linear] activity proxy failed", error.code);
        return fail(c, "linear_unavailable", 502);
      }
      throw error;
    }
  });

  return app;
}
