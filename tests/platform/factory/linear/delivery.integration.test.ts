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
import { LINEAR_DELIVERY_LEASE_MS } from "../../../../packages/platform/src/factory/linear/repository.js";
import { APP_USER, ORG, sessionCreated, sessionPrompted, sign } from "./fixtures.js";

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

async function instance(options: { relayToMain?: RelayToMain; sleep?: (ms: number) => Promise<void>; env?: NodeJS.ProcessEnv } = {}) {
  const linear = await registerPlatformFactoryLinear({
    db, api, startCleanup: false, env: options.env ?? {},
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
