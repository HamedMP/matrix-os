/**
 * Linear delivery guarantees: acknowledged events survive a crash, one agent
 * session's events reach the coordinator in order, and an owner whose account
 * deletion is pending cannot (re)grant Linear credentials.
 */
import { randomBytes } from "node:crypto";
import { Kysely, sql } from "kysely";
import { KyselyPGlite } from "kysely-pglite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hashAccountDeletionOwner } from "../../../../packages/platform/src/account-deletion/repository.js";
import {
  registerPlatformFactoryLinear, type FactoryLinearDatabase, type LinearAgentApi, type LinearEventMessage, type PlatformFactoryLinear,
  type RelayToMain,
} from "../../../../packages/platform/src/factory/linear/index.js";
import type { LinearActorDirectory } from "../../../../packages/platform/src/factory/linear/actors.js";
import { recoverLinearEvents, sealLinearEvent } from "../../../../packages/platform/src/factory/linear/outbox.js";
import { LINEAR_DELIVERY_LEASE_MS } from "../../../../packages/platform/src/factory/linear/repository.js";
import { parseLinearWebhook } from "../../../../packages/platform/src/factory/linear/webhook.js";
import { APP_USER, ORG, commentCreated, sessionCreated, sessionPrompted, sign } from "./fixtures.js";

const ORIGIN = "https://app.matrix-os.com";
const KEY = randomBytes(32).toString("base64");
const DELETION_SECRET = "d".repeat(40);

let db: Kysely<FactoryLinearDatabase>;
let clock: number;
let relayed: LinearEventMessage[];
const instances: PlatformFactoryLinear[] = [];
const gates: Array<() => void> = [];

const api: LinearAgentApi = {
  async exchangeCode({ code }) { return { accessToken: `tok-${code}`, refreshToken: null, expiresAt: null }; },
  async refresh() { return { accessToken: "tok-refreshed", refreshToken: null, expiresAt: null }; },
  async identity() { return { appUserId: APP_USER, organizationId: ORG, organizationName: "Finna" }; },
  async createSessionOnIssue() { return { sessionId: "sess-new" }; },
  async createActivity(input) { return { activityId: `act-${input.activityId.slice(0, 8)}` }; },
  async userEmail() { return null; },
  async userIdForEmail() { return null; },
};

async function instance(options: {
  relayToMain?: RelayToMain; sleep?: (ms: number) => Promise<void>; env?: NodeJS.ProcessEnv; api?: LinearAgentApi; directory?: LinearActorDirectory;
} = {}) {
  const linear = await registerPlatformFactoryLinear({
    db, api: options.api ?? api, startCleanup: false, env: options.env ?? {}, directory: options.directory,
    config: { clientId: "client12345", clientSecret: "s".repeat(32), webhookSecret: "lin_wh_secret_0123456789abcdef", tokenEncryptionKey: KEY, publicBaseUrl: `${ORIGIN}/` },
    now: () => new Date(clock),
    sleep: options.sleep ?? (async (ms) => { clock += ms; }),
    resolveOwner: async () => "user_owner",
    ownerAllowed: () => true,
    authenticateMainComputer: async () => null,
    relayToMain: options.relayToMain ?? (async ({ message }) => { relayed.push(message); return { status: 202 }; }),
  });
  instances.push(linear);
  return linear;
}

async function startInstall(linear: PlatformFactoryLinear): Promise<Response> {
  return linear.routes.request("/api/auth/factory/linear/install", { method: "POST", headers: { origin: ORIGIN } });
}

async function callback(linear: PlatformFactoryLinear, start: Response, code = "code-1"): Promise<Response> {
  const state = new URL(((await start.json()) as { url: string }).url).searchParams.get("state")!;
  return linear.routes.request(`/api/auth/factory/linear/callback?code=${code}&state=${state}`, { headers: { accept: "application/json" } });
}

function webhook(linear: PlatformFactoryLinear, payload: unknown): Promise<Response> {
  const body = JSON.stringify(payload);
  return Promise.resolve(linear.routes.request("/webhooks/factory/linear", {
    method: "POST", headers: { "content-type": "application/json", "linear-signature": sign(body) }, body,
  }));
}

/** A relay that holds the first `session.created` until released. */
function holdingCreated(): { relayToMain: RelayToMain; release: () => void } {
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  gates.push(release);
  return {
    release,
    relayToMain: async ({ message }) => {
      relayed.push(message);
      if (message.kind === "session.created") await held;
      return { status: 202 };
    },
  };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 20));

beforeEach(async () => {
  const pglite = await KyselyPGlite.create();
  db = new Kysely({ dialect: pglite.dialect });
  clock = Date.parse("2026-11-29T10:00:00Z");
  relayed = [];
  const linear = await instance();
  expect((await callback(linear, await startInstall(linear))).status).toBe(200);
});

afterEach(async () => {
  for (const release of gates.splice(0)) release();
  for (const linear of instances.splice(0)) await linear.close();
  await db.destroy();
});

describe("Linear delivery outbox", () => {
  it("keeps an acknowledged event through a crash and delivers it from another instance", async () => {
    // Instance A acknowledges the event to Linear, then stops before the relay finishes.
    const crashed = await instance({ relayToMain: () => new Promise(() => {}) });
    expect((await webhook(crashed, sessionPrompted(clock, "use the blue palette"))).status).toBe(200);
    instances.splice(instances.indexOf(crashed), 1); // never drained: it crashed
    await flush();
    // Linear's retry of the same delivery is still a duplicate, so the event must come from the outbox.
    const survivor = await instance();
    expect(await (await webhook(survivor, sessionPrompted(clock, "use the blue palette"))).json()).toEqual({ ok: true, duplicate: true });
    expect(await survivor.recoverPending()).toBe(0); // A's lease is still running
    clock += LINEAR_DELIVERY_LEASE_MS + 1;
    expect(await survivor.recoverPending()).toBe(1);
    await survivor.idle();
    expect(relayed.map((message) => [message.kind, message.payload.body])).toEqual([["session.prompted", "use the blue palette"]]);
    // Delivered: the event text is gone, the dedupe receipt stays.
    const row = await db.selectFrom("factory_linear_event_receipts").selectAll().executeTakeFirstOrThrow();
    expect(row.encrypted_event).toBeNull();
    clock += LINEAR_DELIVERY_LEASE_MS + 1;
    expect(await survivor.recoverPending()).toBe(0);
  });

  it("stores the pending event sealed, never as plain text", async () => {
    const { relayToMain } = holdingCreated();
    const linear = await instance({ relayToMain });
    await webhook(linear, sessionCreated(clock));
    const row = await db.selectFrom("factory_linear_event_receipts").selectAll().executeTakeFirstOrThrow();
    expect(row.encrypted_event).toMatch(/^v1\./);
    expect(row.encrypted_event).not.toContain("please take this");
    expect(row.session_id).toBe("sess-0001");
  });
});

describe("Linear delivery recovery guards", () => {
  it("keeps the event pending when the unreachable notice itself fails, so recovery retries", async () => {
    const failingError: LinearAgentApi = { ...api, async createActivity(input) {
      if (input.kind === "error") throw new Error("linear down");
      return { activityId: "act-ok" };
    } };
    const linear = await instance({ api: failingError, relayToMain: async () => ({ status: 503 }) });
    expect((await webhook(linear, sessionCreated(clock))).status).toBe(200);
    // An issue comment has no session to answer in, so it also stays pending for recovery.
    expect((await webhook(linear, commentCreated(clock, { id: "cmt-offline", body: "use the blue palette" }))).status).toBe(200);
    await linear.idle();
    const rows = await db.selectFrom("factory_linear_event_receipts").select("encrypted_event").execute();
    expect(rows).toEqual([{ encrypted_event: expect.any(String) }, { encrypted_event: expect.any(String) }]);
  });

  it("keeps the event pending when the author lookup fails, instead of forwarding a member as a non-member", async () => {
    const directory: LinearActorDirectory = {
      ownerEmail: async () => "hamed@example.com",
      memberForEmail: async ({ email }) => (email === "nima@example.com" ? "user_nima" : null),
    };
    const author = { id: "c1d2e3f4-4444-4a5b-8c9d-0e1f2a3b4c5d", name: "Nima", displayName: "nima", email: null };
    const payload = sessionCreated(clock);
    payload.agentSession = { ...payload.agentSession, creator: author };
    const lookupDown: LinearAgentApi = { ...api, async userEmail() { throw new Error("linear down"); } };
    const failing = await instance({ api: lookupDown, directory });
    expect((await webhook(failing, payload)).status).toBe(200);
    await failing.idle();
    expect(relayed).toEqual([]);
    const pending = await db.selectFrom("factory_linear_event_receipts").select("encrypted_event").executeTakeFirstOrThrow();
    expect(pending.encrypted_event).toEqual(expect.any(String));
    // Once Linear answers again, recovery forwards the event with the member it names.
    const healthy = await instance({ api: { ...api, async userEmail() { return "nima@example.com"; } }, directory });
    clock += LINEAR_DELIVERY_LEASE_MS + 1;
    expect(await healthy.recoverPending()).toBe(1);
    await healthy.idle();
    expect(relayed.map((message) => [message.kind, message.payload.actorId])).toEqual([["session.created", "user_nima"]]);
  });

  it("never recovers an event to a different owner who installed the workspace since", async () => {
    const owners: string[] = [];
    const crashed = await instance({ relayToMain: () => new Promise(() => {}) });
    expect((await webhook(crashed, sessionPrompted(clock, "secret plan"))).status).toBe(200);
    instances.splice(instances.indexOf(crashed), 1);
    await flush();
    // Revoked, then installed by another Matrix owner before recovery ran.
    await db.updateTable("factory_linear_installations").set({ owner_id: "user_other" }).execute();
    const survivor = await instance({ relayToMain: async ({ ownerId }) => { owners.push(ownerId); return { status: 202 }; } });
    clock += LINEAR_DELIVERY_LEASE_MS + 1;
    expect(await survivor.recoverPending()).toBe(0);
    await survivor.idle();
    expect(owners).toEqual([]);
    const row = await db.selectFrom("factory_linear_event_receipts").selectAll().executeTakeFirstOrThrow();
    expect(row.encrypted_event).toBeNull();
  });

  it("does not count an attempt against events a full forwarder could not start", async () => {
    const linear = await instance();
    for (const body of ["a", "bb", "ccc"]) {
      const parsed = parseLinearWebhook(sessionPrompted(clock, body), { now: new Date(clock), appUserId: APP_USER });
      if (!parsed.ok) throw new Error("fixture");
      await linear.repository.markEventSeen(ORG, parsed.event.eventId, { sealedEvent: sealLinearEvent(parsed.event, KEY), sessionId: null, ownerId: "user_owner" });
      clock += 1;
    }
    clock += LINEAR_DELIVERY_LEASE_MS + 1;
    let slots = 1;
    const forwarder = { hasCapacity: () => true, holds: () => false, accept: () => slots-- > 0, close: async () => {}, idle: async () => {} };
    expect(await recoverLinearEvents({ repository: linear.repository, forwarder, encryptionKey: KEY })).toBe(1);
    const rows = await db.selectFrom("factory_linear_event_receipts").select(["delivery_attempts", "delivery_claimed_until"]).orderBy("received_at").execute();
    expect(rows.map((row) => row.delivery_attempts)).toEqual([1, 0, 0]);
    expect(rows.slice(1).every((row) => row.delivery_claimed_until === null)).toBe(true);
  });
});

describe("Linear session order", () => {
  it("holds a follow-up prompt until the session's created event reached the coordinator", async () => {
    const { relayToMain, release } = holdingCreated();
    const linear = await instance({ relayToMain });
    expect((await webhook(linear, sessionCreated(clock))).status).toBe(200);
    expect((await webhook(linear, sessionPrompted(clock, "and add tests"))).status).toBe(200);
    await flush();
    expect(relayed.map((message) => message.kind)).toEqual(["session.created"]);
    release();
    await linear.idle();
    expect(relayed.map((message) => message.kind)).toEqual(["session.created", "session.prompted"]);
  });

  it("keeps the order when another instance received the created event", async () => {
    const first = holdingCreated();
    const a = await instance({ relayToMain: first.relayToMain });
    expect((await webhook(a, sessionCreated(clock))).status).toBe(200);
    clock += 1;
    let waited = 0;
    // B's ordering wait is where A finishes delivering the created event.
    const b = await instance({ sleep: async (ms) => { clock += ms; waited += 1; first.release(); await a.idle(); } });
    expect((await webhook(b, sessionPrompted(clock, "and add tests"))).status).toBe(200);
    await b.idle();
    expect(waited).toBeGreaterThan(0);
    expect(relayed.map((message) => message.kind)).toEqual(["session.created", "session.prompted"]);
  });
});

describe("Linear install during account deletion", () => {
  async function scheduleDeletion(owner: string) {
    await sql`CREATE TABLE IF NOT EXISTS account_deletion_jobs (owner_hash TEXT PRIMARY KEY, status TEXT NOT NULL, due_at TEXT NOT NULL, created_at TEXT NOT NULL)`.execute(db);
    await sql`INSERT INTO account_deletion_jobs (owner_hash, status, due_at, created_at)
      VALUES (${hashAccountDeletionOwner(owner, DELETION_SECRET)}, 'scheduled', ${new Date(clock + 86_400_000).toISOString()}, ${new Date(clock).toISOString()})`.execute(db);
  }

  it("refuses to start an install while the owner's deletion is pending", async () => {
    await scheduleDeletion("user_owner");
    const linear = await instance({ env: { ACCOUNT_DELETION_SECRET: DELETION_SECRET } });
    expect((await startInstall(linear)).status).toBe(409);
  });

  it("does not save credentials from a callback that finishes after deletion was scheduled", async () => {
    await sql`DELETE FROM factory_linear_installations`.execute(db);
    await sql`CREATE TABLE IF NOT EXISTS account_deletion_jobs (owner_hash TEXT PRIMARY KEY, status TEXT NOT NULL, due_at TEXT NOT NULL, created_at TEXT NOT NULL)`.execute(db);
    const linear = await instance({ env: { ACCOUNT_DELETION_SECRET: DELETION_SECRET } });
    const start = await startInstall(linear);
    expect(start.status).toBe(200);
    await scheduleDeletion("user_owner");
    expect((await callback(linear, start, "code-late")).status).toBe(409);
    expect(await db.selectFrom("factory_linear_installations").selectAll().execute()).toEqual([]);
  });
});
