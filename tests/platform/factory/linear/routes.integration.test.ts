import { randomBytes } from "node:crypto";
import type { Context } from "hono";
import { Kysely, sql } from "kysely";
import { KyselyPGlite } from "kysely-pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  LINEAR_COPY, registerPlatformFactoryLinear, type FactoryLinearDatabase, type LinearAgentApi, type LinearEventMessage, type PlatformFactoryLinear,
} from "../../../../packages/platform/src/factory/linear/index.js";
import { LinearApiError } from "../../../../packages/platform/src/factory/linear/api.js";
import { hashAccountDeletionOwner } from "../../../../packages/platform/src/account-deletion/repository.js";
import { eraseFactoryLinearOwnerData } from "../../../../packages/platform/src/factory/linear/database.js";
import type { LinearForwarder } from "../../../../packages/platform/src/factory/linear/forwarder.js";
import { FactoryLinearRepository, LINEAR_OAUTH_STATES_PER_OWNER } from "../../../../packages/platform/src/factory/linear/repository.js";
import { createFactoryLinearRoutes } from "../../../../packages/platform/src/factory/linear/routes.js";
import { createLinearTokenSource } from "../../../../packages/platform/src/factory/linear/tokens.js";
import { APP_USER, ISSUE, ORG, WEBHOOK_SECRET, commentCreated, sessionCreated, sessionPrompted, sign } from "./fixtures.js";

const ORIGIN = "https://app.matrix-os.com";
const KEY = randomBytes(32).toString("base64");

const OWNER_LINEAR = "d1e2f3a4-5555-4b6c-8d7e-9f0a1b2c3d4e";
const STRANGER = { id: "e1f2a3b4-6666-4c7d-8e9f-0a1b2c3d4e5f", name: "Eve", displayName: "eve" };
const LINEAR_EMAILS: Record<string, string> = { [OWNER_LINEAR]: "hamed@example.com", [STRANGER.id]: "eve@elsewhere.com" };

interface Call { op: string; [key: string]: unknown }

function fakeApi(calls: Call[], options: { failActivity?: boolean; sessionGate?: Promise<void>; failExternalUrl?: boolean; holdExternalUrl?: Promise<void> } = {}): LinearAgentApi {
  let sessions = 0;
  return {
    async exchangeCode({ code }) { calls.push({ op: "exchange", code }); return { accessToken: `tok-${code}`, refreshToken: "refresh-1", expiresAt: null }; },
    async refresh() { calls.push({ op: "refresh" }); return { accessToken: "tok-refreshed", refreshToken: null, expiresAt: null }; },
    async identity({ accessToken }) { calls.push({ op: "identity", accessToken }); return { appUserId: APP_USER, organizationId: ORG, organizationName: "Finna" }; },
    async createSessionOnIssue({ issueId }) {
      sessions += 1;
      const sessionId = `sess-new-${sessions}`;
      calls.push({ op: "session", issueId });
      await options.sessionGate;
      return { sessionId };
    },
    async createActivity(input) {
      calls.push({ op: "activity", ...input });
      if (options.failActivity) throw new LinearApiError("unavailable");
      return { activityId: `act-${input.activityId.slice(0, 8)}` };
    },
    async userEmail({ userId }) { calls.push({ op: "userEmail", userId }); return LINEAR_EMAILS[userId] ?? null; },
    async userIdForEmail({ email }) { calls.push({ op: "userIdForEmail", email }); return email === "hamed@example.com" ? OWNER_LINEAR : null; },
    async userForEmail({ email }) {
      calls.push({ op: "userForEmail", email });
      if (email === "boom@example.com") throw new LinearApiError("unavailable");
      return email === "hamed@example.com" ? { id: OWNER_LINEAR, name: "Hamed" } : email === "nima.l@example.com" ? { id: "lin-nima", name: "Nima N" } : null;
    },
    async setSessionExternalUrl({ sessionId, url }) {
      calls.push({ op: "externalUrl", sessionId, url });
      await options.holdExternalUrl;
      if (options.failExternalUrl) throw new LinearApiError("unavailable");
    },
  };
}

let db: Kysely<FactoryLinearDatabase>;
let clock: number;
let calls: Call[];
let relayed: LinearEventMessage[];
let relayStatus: () => Promise<number>;
let linear: PlatformFactoryLinear;
let mainOwner: string | null;
let sessionOwner: string | null;

async function setup(api?: LinearAgentApi, env: NodeJS.ProcessEnv = {}) {
  linear = await registerPlatformFactoryLinear({
    db,
    config: { clientId: "client12345", clientSecret: "s".repeat(32), webhookSecret: WEBHOOK_SECRET, tokenEncryptionKey: KEY, publicBaseUrl: `${ORIGIN}/` },
    api: api ?? fakeApi(calls),
    now: () => new Date(clock),
    // Fake time: every wait moves the clock, so the 60 s unreachable rule runs instantly.
    sleep: async (ms) => { clock += ms; },
    startCleanup: false,
    env,
    resolveOwner: async () => sessionOwner,
    ownerAllowed: (owner) => owner !== "user_blocked",
    authenticateMainComputer: async (c: Context) => (c.req.header("authorization") === "Bearer main" && mainOwner ? { ownerId: mainOwner } : null),
    relayToMain: async ({ message }) => { relayed.push(message); return { status: await relayStatus() }; },
    directory: {
      ownerEmail: async (ownerId) => (ownerId === "user_owner" ? "hamed@example.com" : null),
      memberForEmail: async ({ ownerId, email }) => (ownerId === "user_owner" && email === "nima@example.com" ? "user_nima" : null),
    },
  });
}

async function install(owner = "user_owner", code = "code-1"): Promise<Response> {
  sessionOwner = owner;
  const start = await linear.routes.request("/api/auth/factory/linear/install", { method: "POST", headers: { origin: ORIGIN } });
  const state = new URL(((await start.json()) as { url: string }).url).searchParams.get("state")!;
  return linear.routes.request(`/api/auth/factory/linear/callback?code=${code}&state=${state}`, { headers: { accept: "application/json" } });
}

function webhook(payload: unknown, signature?: string): Promise<Response> {
  const body = JSON.stringify(payload);
  return Promise.resolve(linear.routes.request("/webhooks/factory/linear", {
    method: "POST", headers: { "content-type": "application/json", "linear-signature": signature ?? sign(body) }, body,
  }));
}

function activity(body: Record<string, unknown>, auth = "Bearer main"): Promise<Response> {
  return Promise.resolve(linear.routes.request("/internal/factory/linear/activity", {
    method: "POST", headers: { authorization: auth, "content-type": "application/json" }, body: JSON.stringify(body),
  }));
}

beforeEach(async () => {
  const instance = await KyselyPGlite.create();
  db = new Kysely({ dialect: instance.dialect });
  clock = Date.parse("2026-11-29T10:00:00Z");
  calls = []; relayed = []; relayStatus = async () => 202; mainOwner = "user_owner"; sessionOwner = "user_owner";
  await setup();
});
afterEach(async () => { await linear.close(); await db.destroy(); });

describe("Linear install", () => {
  it("installs for an allowlisted owner with a sealed token and app-actor scopes", async () => {
    const start = await linear.routes.request("/api/auth/factory/linear/install", { method: "POST", headers: { origin: ORIGIN } });
    const url = new URL(((await start.json()) as { url: string }).url);
    expect(url.origin + url.pathname).toBe("https://linear.app/oauth/authorize");
    expect(url.searchParams.get("actor")).toBe("app");
    expect(url.searchParams.get("scope")).toContain("app:assignable");
    expect(url.searchParams.get("redirect_uri")).toBe(`${ORIGIN}/api/auth/factory/linear/callback`);
    const state = url.searchParams.get("state")!;
    const done = await linear.routes.request(`/api/auth/factory/linear/callback?code=c1&state=${state}`);
    expect(done.status).toBe(200);
    const row = await db.selectFrom("factory_linear_installations").selectAll().executeTakeFirstOrThrow();
    expect(row).toMatchObject({ organization_id: ORG, owner_id: "user_owner", app_user_id: APP_USER, owner_linear_user_id: OWNER_LINEAR, state: "active" });
    expect(row.encrypted_access_token).not.toContain("tok-c1");
    // A state is single use.
    expect((await linear.routes.request(`/api/auth/factory/linear/callback?code=c1&state=${state}`)).status).toBe(400);
  });

  it("refuses cross-site installs, owners outside the allowlist, and another owner's state", async () => {
    expect((await linear.routes.request("/api/auth/factory/linear/install", { method: "POST", headers: { origin: "https://evil.example" } })).status).toBe(403);
    sessionOwner = "user_blocked";
    expect((await linear.routes.request("/api/auth/factory/linear/install", { method: "POST", headers: { origin: ORIGIN } })).status).toBe(403);
    sessionOwner = null;
    expect((await linear.routes.request("/api/auth/factory/linear/install", { method: "POST", headers: { origin: ORIGIN } })).status).toBe(403);
    sessionOwner = "user_owner";
    const start = await linear.routes.request("/api/auth/factory/linear/install", { method: "POST", headers: { origin: ORIGIN } });
    const state = new URL(((await start.json()) as { url: string }).url).searchParams.get("state")!;
    sessionOwner = "user_other";
    expect((await linear.routes.request(`/api/auth/factory/linear/callback?code=c1&state=${state}`)).status).toBe(400);
    expect(calls.filter((call) => call.op === "exchange")).toEqual([]);
  });

  it("caps outstanding install attempts per owner", async () => {
    const repository = new FactoryLinearRepository(db, { now: () => new Date(clock) });
    for (let index = 0; index < LINEAR_OAUTH_STATES_PER_OWNER; index++) await repository.createOAuthState(`state-${index}`.padEnd(64, "0"), "user_racer");
    await expect(repository.createOAuthState("overflow".padEnd(64, "0"), "user_racer")).rejects.toMatchObject({ code: "capacity" });
    // A failed attempt leaves nothing behind, and another owner has its own budget.
    expect(await db.selectFrom("factory_linear_oauth_states").select("hash").where("owner_id", "=", "user_racer").execute()).toHaveLength(LINEAR_OAUTH_STATES_PER_OWNER);
    await repository.createOAuthState("other".padEnd(64, "0"), "user_other");
  });

  it("sweeps expired rows in one transaction, so a failed sweep leaves nothing half removed", async () => {
    const repository = new FactoryLinearRepository(db, { now: () => new Date(clock) });
    await repository.markEventSeen(ORG, "old-event");
    clock += 25 * 60 * 60 * 1000;
    // Make the last delete of the sweep fail.
    await sql`ALTER TABLE factory_linear_oauth_states RENAME TO factory_linear_oauth_states_moved`.execute(db);
    await expect(repository.cleanup()).rejects.toThrow();
    expect(await db.selectFrom("factory_linear_event_receipts").select("event_id").execute()).toHaveLength(1);
    await sql`ALTER TABLE factory_linear_oauth_states_moved RENAME TO factory_linear_oauth_states`.execute(db);
    await repository.cleanup();
    expect(await db.selectFrom("factory_linear_event_receipts").select("event_id").execute()).toEqual([]);
  });

  it("keeps one Matrix owner per Linear workspace", async () => {
    expect((await install("user_owner")).status).toBe(200);
    const second = await install("user_other", "code-2");
    expect(second.status).toBe(409);
    expect(await second.json()).toEqual({ error: { code: "forbidden" } });
    const row = await db.selectFrom("factory_linear_installations").selectAll().executeTakeFirstOrThrow();
    expect(row.owner_id).toBe("user_owner");
    expect((await install("user_owner", "code-3")).status).toBe(200);
  });
});

describe("Linear webhook", () => {
  beforeEach(async () => { await install(); calls.length = 0; });

  it("forwards the Matrix actor behind each Linear author: owner, teammate by email, stranger as null", async () => {
    const owner = { id: OWNER_LINEAR, name: "Hamed", displayName: "hamed" };
    await webhook(sessionCreated(clock, { agentSession: { id: "sess-0001", issue: ISSUE, creator: owner, comment: { id: "cmt-1", body: "@Matrix go" } } }));
    await webhook(commentCreated(clock, { id: "cmt-2", body: "use the toggle" }));
    await webhook({ ...commentCreated(clock, { id: "cmt-3", body: "/stop", userId: STRANGER.id }), data: {
      id: "cmt-3", body: "/stop", userId: STRANGER.id, issue: ISSUE, user: STRANGER,
    } });
    await linear.idle();
    expect(relayed.map((message) => [message.eventId, message.payload.actorId])).toEqual([
      ["session:sess-0001:created", "user_owner"], ["comment:cmt-2", "user_nima"], ["comment:cmt-3", null],
    ]);
    // The owner's Linear user was learned at install, so no email lookup was needed for them.
    expect(calls.filter((call) => call.op === "userEmail")).toEqual([{ op: "userEmail", userId: STRANGER.id }]);
  });

  it("refuses a bad signature and a stale timestamp", async () => {
    expect((await webhook(sessionCreated(clock), "0".repeat(64))).status).toBe(401);
    expect((await webhook(sessionCreated(clock - 120_000))).status).toBe(401);
    await linear.idle();
    expect(relayed).toEqual([]);
  });

  it("acknowledges a delegation itself before relaying it to the main computer, once per event", async () => {
    let release!: () => void;
    const slowMain = new Promise<void>((resolve) => { release = resolve; });
    // The main computer is slow to answer: the Linear thought must already be posted.
    relayStatus = async () => { await slowMain; return 202; };
    const response = await webhook(sessionCreated(clock));
    expect(response.status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(calls.filter((call) => call.op === "activity")).toMatchObject([{ kind: "thought", body: LINEAR_COPY.received, sessionId: "sess-0001" }]);
    expect(relayed).toHaveLength(1);
    expect(relayed[0]).toMatchObject({ type: "linear.event", kind: "session.created", eventId: "session:sess-0001:created", organizationId: ORG });
    release();
    expect((await webhook(sessionCreated(clock))).status).toBe(200);
    await linear.idle();
    expect(relayed).toHaveLength(1);
    expect(calls.filter((call) => call.op === "activity")).toHaveLength(1);
  });

  it("posts an error activity when the main computer stays unreachable for 60 seconds", async () => {
    relayStatus = async () => 503;
    const started = clock;
    await webhook(sessionPrompted(clock, "any update?"));
    await linear.idle();
    const activities = calls.filter((call) => call.op === "activity");
    expect(activities).toMatchObject([{ kind: "error", body: LINEAR_COPY.unreachable, sessionId: "sess-0001" }]);
    expect(relayed.length).toBeGreaterThan(1);
    expect(clock - started).toBeLessThanOrEqual(60_000);
  });

  it("retries while the main computer wakes and posts no error once it answers", async () => {
    let attempts = 0;
    relayStatus = async () => (++attempts < 3 ? 503 : 202);
    await webhook(commentCreated(clock, { id: "cmt-9", body: "rename it" }));
    await linear.idle();
    expect(attempts).toBe(3);
    expect(relayed[0]).toMatchObject({ kind: "comment.created", payload: { commentId: "cmt-9", body: "rename it" } });
    expect(calls.filter((call) => call.op === "activity")).toEqual([]);
  });

  it("drops the factory's own comments and ignores workspaces no owner installed", async () => {
    expect((await webhook(commentCreated(clock, { id: "cmt-own", body: "Working on it", userId: APP_USER }))).status).toBe(200);
    expect((await webhook({ ...sessionCreated(clock), organizationId: "other-org" })).status).toBe(200);
    await linear.idle();
    expect(relayed).toEqual([]);
  });

  it("ignores a stale or pre-reinstall revocation, so an old signed event cannot disconnect a new install", async () => {
    expect((await webhook({ type: "OAuthApp", action: "revoked", organizationId: ORG, webhookTimestamp: clock - 120_000 })).status).toBe(401);
    const installedAt = clock;
    clock += 30_000;
    expect((await install("user_owner", "code-again")).status).toBe(200);
    // Signed within the freshness window but before the reinstall it would undo.
    expect((await webhook({ type: "OAuthApp", action: "revoked", organizationId: ORG, webhookTimestamp: installedAt })).status).toBe(200);
    const row = await db.selectFrom("factory_linear_installations").selectAll().executeTakeFirstOrThrow();
    expect(row.state).toBe("active");
  });

  it("releases the event receipt when the forwarder refuses it, so Linear's retry is forwarded", async () => {
    let acceptCalls = 0;
    const accepted: string[] = [];
    const forwarder: LinearForwarder = {
      accept: (event) => { acceptCalls += 1; if (acceptCalls === 1) return false; accepted.push(event.eventId); return true; },
      holds: () => false, hasCapacity: () => true, close: async () => {}, idle: async () => {},
    };
    const api = fakeApi(calls);
    const tokens = createLinearTokenSource({ api, repository: linear.repository, encryptionKey: KEY, now: () => new Date(clock) });
    const routes = createFactoryLinearRoutes({
      config: { clientId: "client12345", clientSecret: "s".repeat(32), webhookSecret: WEBHOOK_SECRET, tokenEncryptionKey: KEY, publicBaseUrl: `${ORIGIN}/` },
      repository: linear.repository, api, tokens, forwarder, now: () => new Date(clock),
      resolveOwner: async () => null, ownerAllowed: () => false, authenticateMainComputer: async () => null,
      withOwnerAdmission: (_ownerId, work) => work(linear.repository),
    });
    const body = JSON.stringify(sessionCreated(clock));
    const send = () => routes.request("/webhooks/factory/linear", { method: "POST", headers: { "content-type": "application/json", "linear-signature": sign(body) }, body });
    expect((await send()).status).toBe(503);
    const retry = await send();
    expect(retry.status).toBe(200);
    expect(await retry.json()).toEqual({ ok: true });
    expect(accepted).toEqual(["session:sess-0001:created"]);
  });

  it("stores no event or activity intent for an owner whose account deletion is pending", async () => {
    const secret = "d".repeat(32);
    await linear.close();
    await setup(undefined, { ACCOUNT_DELETION_SECRET: secret });
    await sql`CREATE TABLE account_deletion_jobs (owner_hash text PRIMARY KEY, status text NOT NULL, due_at text NOT NULL, created_at text NOT NULL)`.execute(db);
    await sql`INSERT INTO account_deletion_jobs VALUES (${hashAccountDeletionOwner("user_owner", secret)}, 'scheduled', '2026-12-30T00:00:00Z', '2026-11-29T00:00:00Z')`.execute(db);
    const response = await webhook(sessionCreated(clock));
    expect(response.status).toBe(200);
    await linear.idle();
    expect(relayed).toEqual([]);
    expect(await db.selectFrom("factory_linear_event_receipts").selectAll().execute()).toEqual([]);
    expect((await activity({ clientMessageId: "msg_99999999:linear", organizationId: ORG, sessionId: "sess-0001", kind: "response", body: "Done" })).status).toBe(404);
    expect(await db.selectFrom("factory_linear_activity_intents").selectAll().execute()).toEqual([]);
  });

  it("stores no event when the owner's erasure commits between the installation read and the receipt", async () => {
    const accepted: string[] = [];
    const forwarder: LinearForwarder = {
      accept: (event) => { accepted.push(event.eventId); return true; },
      holds: () => false, hasCapacity: () => true, close: async () => {}, idle: async () => {},
    };
    const api = fakeApi(calls);
    const tokens = createLinearTokenSource({ api, repository: linear.repository, encryptionKey: KEY, now: () => new Date(clock) });
    const routes = createFactoryLinearRoutes({
      config: { clientId: "client12345", clientSecret: "s".repeat(32), webhookSecret: WEBHOOK_SECRET, tokenEncryptionKey: KEY, publicBaseUrl: `${ORIGIN}/` },
      repository: linear.repository, api, tokens, forwarder, now: () => new Date(clock),
      resolveOwner: async () => null, ownerAllowed: () => false, authenticateMainComputer: async () => null,
      // Erasure wins the owner's lock first; the webhook then runs its work after it committed.
      withOwnerAdmission: async (ownerId, work) => { await eraseFactoryLinearOwnerData(db, ownerId); return work(linear.repository); },
    });
    const body = JSON.stringify(sessionCreated(clock));
    const response = await routes.request("/webhooks/factory/linear", { method: "POST", headers: { "content-type": "application/json", "linear-signature": sign(body) }, body });
    expect(response.status).toBe(200);
    expect(accepted).toEqual([]);
    expect(await db.selectFrom("factory_linear_event_receipts").selectAll().execute()).toEqual([]);
  });

  it("applies a revocation signed after the install even when a token refresh landed in between", async () => {
    clock += 10_000;
    const signedAt = clock;
    clock += 5_000;
    const before = await db.selectFrom("factory_linear_installations").selectAll().executeTakeFirstOrThrow();
    // A refresh finishing after the revocation was signed must not make the revocation look stale.
    expect(await linear.repository.replaceTokens(ORG, before.encrypted_access_token, { access: "sealed-refreshed", refresh: null, expiresAt: null })).toBe(true);
    expect((await webhook({ type: "OAuthApp", action: "revoked", organizationId: ORG, webhookTimestamp: signedAt })).status).toBe(200);
    const row = await db.selectFrom("factory_linear_installations").selectAll().executeTakeFirstOrThrow();
    expect(row.state).toBe("revoked");
  });

  it("finishes an accepted event during shutdown instead of dropping it", async () => {
    let firstAttempt!: (status: number) => void;
    let attempts = 0;
    relayStatus = () => (++attempts === 1 ? new Promise<number>((resolve) => { firstAttempt = resolve; }) : Promise.resolve(202));
    expect((await webhook(commentCreated(clock, { id: "cmt-shutdown", body: "ship it" }))).status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(attempts).toBe(1);
    const closing = linear.close();
    // Shutdown stops new events, but the accepted one keeps retrying until delivered.
    expect((await webhook(commentCreated(clock, { id: "cmt-late", body: "too late" }))).status).toBe(503);
    firstAttempt(503);
    await closing;
    expect(attempts).toBe(2);
    expect(relayed.map((message) => message.payload)).toMatchObject([{ commentId: "cmt-shutdown" }, { commentId: "cmt-shutdown" }]);
  });

  it("still posts the unreachable error for an accepted session event during shutdown", async () => {
    let firstAttempt!: (status: number) => void;
    let attempts = 0;
    relayStatus = () => (++attempts === 1 ? new Promise<number>((resolve) => { firstAttempt = resolve; }) : Promise.resolve(503));
    await webhook(sessionPrompted(clock, "status?"));
    await new Promise((resolve) => setTimeout(resolve, 20));
    const closing = linear.close();
    firstAttempt(503);
    await closing;
    expect(calls.filter((call) => call.op === "activity")).toMatchObject([{ kind: "error", body: LINEAR_COPY.unreachable }]);
  });

  it("stops serving a workspace after Linear reports the app revoked", async () => {
    await webhook({ type: "OAuthApp", action: "revoked", organizationId: ORG, webhookTimestamp: clock });
    expect((await webhook(sessionCreated(clock))).status).toBe(200);
    await linear.idle();
    expect(relayed).toEqual([]);
  });
});

describe("Linear activity proxy", () => {
  beforeEach(async () => { await install(); calls.length = 0; });

  it("accepts only the owner's main computer and only its own workspace", async () => {
    const body = { clientMessageId: "msg_aaaaaaaa:linear", organizationId: ORG, sessionId: "sess-0001", kind: "response", body: "Done" };
    expect((await activity(body, "Bearer employee")).status).toBe(403);
    mainOwner = "user_other";
    expect((await activity(body)).status).toBe(404);
    mainOwner = "user_owner";
    expect((await activity({ ...body, kind: "shout" })).status).toBe(400);
    expect(calls).toEqual([]);
  });

  it("opens a session on the issue when none exists and is idempotent per clientMessageId", async () => {
    const body = { clientMessageId: "msg_bbbbbbbb:linear", organizationId: ORG, issueIdentifier: "ENG-600", kind: "thought", body: "Starting" };
    const first = await activity(body);
    expect(first.status).toBe(200);
    const result = (await first.json()) as { sessionId: string; activityId: string };
    expect(result.sessionId).toBe("sess-new-1");
    const again = await activity(body);
    expect(await again.json()).toEqual(result);
    expect(calls.map((call) => call.op)).toEqual(["session", "activity"]);
  });

  it("lets only one of two concurrent requests with the same clientMessageId open a session", async () => {
    await linear.close();
    calls.length = 0;
    let open!: () => void;
    const gate = new Promise<void>((resolve) => { open = resolve; });
    await setup(fakeApi(calls, { sessionGate: gate }));
    const body = { clientMessageId: "msg_dddddddd:linear", organizationId: ORG, issueIdentifier: "ENG-600", kind: "thought", body: "Starting" };
    const first = activity(body);
    await new Promise((resolve) => setTimeout(resolve, 20));
    const second = await activity(body);
    // The loser is told to retry; it never opens its own session.
    expect(second.status).toBe(429);
    open();
    const result = (await (await first).json()) as { sessionId: string };
    expect(result.sessionId).toBe("sess-new-1");
    expect(calls.filter((call) => call.op === "session")).toHaveLength(1);
    // The retry returns the recorded result.
    expect(await (await activity(body)).json()).toEqual({ sessionId: "sess-new-1", activityId: expect.any(String) });
    expect(calls.filter((call) => call.op === "session")).toHaveLength(1);
  });

  it("records a supplied session, so a completed request is answered without Linear", async () => {
    const body = { clientMessageId: "msg_eeeeeeee:linear", organizationId: ORG, sessionId: "sess-0001", kind: "response", body: "Done" };
    const first = (await (await activity(body)).json()) as { sessionId: string; activityId: string };
    expect(first.sessionId).toBe("sess-0001");
    const row = await db.selectFrom("factory_linear_activity_intents").selectAll().where("client_message_id", "=", body.clientMessageId).executeTakeFirstOrThrow();
    expect(row).toMatchObject({ state: "sent", session_id: "sess-0001" });
    calls.length = 0;
    expect(await (await activity(body)).json()).toEqual(first);
    expect(calls).toEqual([]);
  });

  it("returns a generic code when Linear fails, and the retry reuses the session and activity id", async () => {
    await linear.close();
    calls.length = 0;
    await setup(fakeApi(calls, { failActivity: true }));
    const body = { clientMessageId: "msg_cccccccc:linear", organizationId: ORG, issueIdentifier: "ENG-600", kind: "response", body: "Done" };
    const failed = await activity(body);
    expect(failed.status).toBe(502);
    expect(await failed.json()).toEqual({ error: { code: "linear_unavailable" } });
    await activity(body);
    const sent = calls.filter((call) => call.op === "activity");
    expect(calls.filter((call) => call.op === "session")).toHaveLength(1);
    expect(sent[0]!.activityId).toBe(sent[1]!.activityId);
    expect(sent[1]!.sessionId).toBe("sess-new-1");
  });

  // Fault detected: the Linear session had no way back to the run, or a failing URL update failed the reply.
  it("sets the session's external URL once per session and URL, best effort", async () => {
    const url = "https://app.matrix-os.com/control-tower/runs/run_aaaaaaaa";
    const body = { clientMessageId: "msg_dddddddd:linear", organizationId: ORG, sessionId: "sess-0001", kind: "thought", body: "Working", externalUrl: url };
    expect((await activity(body)).status).toBe(200);
    await linear.idle();
    expect((await activity({ ...body, clientMessageId: "msg_eeeeeeee:linear" })).status).toBe(200);
    await linear.idle();
    expect(calls.filter((call) => call.op === "externalUrl")).toEqual([{ op: "externalUrl", sessionId: "sess-0001", url }]);
    expect((await activity({ ...body, clientMessageId: "msg_ffffffff:linear", externalUrl: "http://insecure.example.com/x" })).status).toBe(400);
    await linear.close();
    calls.length = 0;
    await setup(fakeApi(calls, { failExternalUrl: true }));
    expect((await activity({ ...body, clientMessageId: "msg_gggggggg:linear", sessionId: "sess-0002" })).status).toBe(200);
    await linear.idle();
    expect(calls.map((call) => call.op)).toEqual(["activity", "externalUrl"]);
  });

  // Fault detected: a slow optional session-link update held a delivered activity past the gateway timeout, or shutdown dropped it.
  it("confirms delivery without waiting for the session link and drains the link on close", async () => {
    await linear.close();
    calls.length = 0;
    let release!: () => void;
    const hold = new Promise<void>((resolve) => { release = resolve; });
    await setup(fakeApi(calls, { holdExternalUrl: hold }));
    const url = "https://app.matrix-os.com/control-tower/runs/run_bbbbbbbb";
    const body = { clientMessageId: "msg_hhhhhhhh:linear", organizationId: ORG, sessionId: "sess-0003", kind: "thought", body: "Working", externalUrl: url };
    const response = await activity(body);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ sessionId: "sess-0003" });
    expect(calls.map((call) => call.op)).toEqual(["activity", "externalUrl"]);
    // A second activity while the first link is still running does not start a duplicate update.
    expect((await activity({ ...body, clientMessageId: "msg_iiiiiiii:linear" })).status).toBe(200);
    let closed = false;
    const closing = linear.close().then(() => { closed = true; });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(closed).toBe(false);
    release();
    await closing;
    expect(calls.filter((call) => call.op === "externalUrl")).toHaveLength(1);
    await setup();
  });
});

describe("Linear people (linked accounts)", () => {
  beforeEach(async () => { await install(); calls.length = 0; });

  // Fault detected: Control Tower could not tell who matches a Linear user, or a page load fanned out without bound.
  it("matches people by email in the owner's workspace and caches lookups", async () => {
    const people = [
      { actorId: "user_owner", email: "hamed@example.com" }, { actorId: "user_nima", email: "nima.l@example.com" },
      { actorId: "user_eve", email: "eve@example.com" }, { actorId: "user_none", email: null }, { actorId: "user_boom", email: "boom@example.com" },
    ];
    const status = await linear.people.statusFor("user_owner", people);
    expect(Object.fromEntries(status)).toEqual({
      user_owner: { status: "matched", displayName: "Hamed" }, user_nima: { status: "matched", displayName: "Nima N" },
      user_eve: { status: "not_matched", displayName: null }, user_none: { status: "not_matched", displayName: null },
      user_boom: { status: "unknown", displayName: null },
    });
    const lookups = calls.filter((call) => call.op === "userForEmail").length;
    await linear.people.statusFor("user_owner", people);
    // Failures are not cached; matches and misses are.
    expect(calls.filter((call) => call.op === "userForEmail").length).toBe(lookups + 1);
    const other = await linear.people.statusFor("user_other", people.slice(0, 1));
    expect(other.get("user_owner")).toEqual({ status: "not_connected", displayName: null });
  });

  it("looks up one Linear user for a manual link", async () => {
    expect(await linear.people.lookup("user_owner", "Nima.L@example.com")).toEqual({ kind: "found", organizationId: ORG, linearUserId: "lin-nima", displayName: "Nima N" });
    expect(await linear.people.lookup("user_owner", "nobody@example.com")).toEqual({ kind: "not_found" });
    expect(await linear.people.lookup("user_owner", "boom@example.com")).toEqual({ kind: "unavailable" });
    expect(await linear.people.lookup("user_other", "nima.l@example.com")).toEqual({ kind: "not_connected" });
  });
});

describe("Linear owner erasure", () => {
  it("removes the owner's installation, sealed tokens, states, receipts and intents, and leaves other owners alone", async () => {
    await install();
    await webhook(sessionCreated(clock));
    await linear.idle();
    await activity({ clientMessageId: "msg_ffffffff:linear", organizationId: ORG, sessionId: "sess-0001", kind: "response", body: "Done" });
    await db.insertInto("factory_linear_oauth_states").values({ hash: "b".repeat(64), owner_id: "user_other", expires_at: new Date(clock + 60_000), consumed_at: null }).execute();
    await eraseFactoryLinearOwnerData(db, "user_owner");
    expect(await db.selectFrom("factory_linear_installations").selectAll().execute()).toEqual([]);
    expect(await db.selectFrom("factory_linear_event_receipts").selectAll().execute()).toEqual([]);
    expect(await db.selectFrom("factory_linear_activity_intents").selectAll().execute()).toEqual([]);
    expect((await db.selectFrom("factory_linear_oauth_states").select("owner_id").execute()).map((row) => row.owner_id)).toEqual(["user_other"]);
  });
});
