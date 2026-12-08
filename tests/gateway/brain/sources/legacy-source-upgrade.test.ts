import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { sql } from "kysely";
import { expect, it, vi } from "vitest";
import { BRAIN_MIGRATIONS } from "../../../../packages/gateway/src/brain/migrations.js";
import { completeGooglePurgeWithBrain } from "../../../../packages/gateway/src/brain/sources/provenance.js";
import { createGoogleProvenanceStore } from "../../../../packages/gateway/src/google-data/provenance/index.js";
import { googleContextOriginId } from "../../../../packages/gateway/src/google-data/runtime/contexts.js";
import { startBrain, type BrainHandle } from "../../../../packages/gateway/src/startup/brain.js";
import { createBrainDb, flagsOn, OWNER } from "../brain-test-support.js";

it.each(["complete", "queued"])("keeps %s pre-registry mail separate when its owner grants fresh consent", async (status) => {
  const { db, destroy } = await createBrainDb();
  const home = await mkdtemp(join(tmpdir(), "brain-source-upgrade-"));
  const account = "44db5700-d7b0-49d5-9541-dd4bfaa96e50";
  const consent = "17bf5ee3-21b8-4ac2-8c89-e18b770feba6";
  const originId = googleContextOriginId(OWNER, account, consent);
  const scopes = { kind: "gmail", headers: true, receiptBodies: false, frequentContactBodies: false } as const;
  const command = { commandId: "a597aba8-7f6a-4a05-87f2-4621dfbc725f", revision: 1, ownerId: OWNER,
    googleAccountId: account, consentId: consent, originId };
  let brain: BrainHandle | undefined;
  try {
    await db.transaction().execute(async (trx) => {
      await sql`CREATE TABLE brain_schema_migrations (id text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`.execute(trx);
      for (const migration of BRAIN_MIGRATIONS.filter((step) => step.id < "0013")) {
        await migration.up(trx);
        await trx.insertInto("brain_schema_migrations").values({ id: migration.id }).execute();
      }
    });
    const old = await db.insertInto("brain_sources").values({
      scope_kind: "personal", scope_id: OWNER, kind: "gmail", connection_id: account,
      consent: JSON.stringify(scopes), status, item_count: 1,
    }).returning("id").executeTakeFirstOrThrow();
    await db.insertInto("brain_items").values({
      source_id: old.id, scope_id: OWNER, external_id: "old", kind: "email", title: "before upgrade",
      body: "old mail", content_hash: "old", google_origin: true, occurred_at: new Date(),
    }).execute();
    if (status === "queued") {
      await sql`INSERT INTO brain_source_jobs(source_id, started_at, progressed_at) VALUES(${old.id}, now(), now())`.execute(db);
    }
    // The existing Google worker can be running while Brain is still on the old schema.
    await createGoogleProvenanceStore(db).migrate();
    const sharedReceipt = async () => ({ coverage: "registered-copies-only" as const, complete: true, pending: 0, unresolved: 0, requestIds: [] });
    await expect(completeGooglePurgeWithBrain(db, command, sharedReceipt, undefined, AbortSignal.timeout(10_000)))
      .rejects.toMatchObject({ code: "unavailable" });
    const read = vi.fn(async () => ({ messages: [] }));
    brain = await startBrain({ app: new Hono(), homePath: home, db, ownerIds: [OWNER], flags: flagsOn(), watchVault: false,
      googleSources: {
        resolve: async () => ({ connectionId: account, consentId: consent, accessGranted: true, ownAddresses: [],
          origin: { connectionId: originId, purpose: "brain_personal_index", profileId: "test-profile", profileRevision: 1 },
          retention: { choice: "until", deadline: new Date(Date.now() + 60_000).toISOString(), decisionId: "current-decision" },
          read,
        }),
        grant: async () => true, revoke: async () => undefined,
      },
    });
    const sources = brain.runtime!.sources!;
    const signal = AbortSignal.timeout(10_000);
    await brain.idle();
    expect(read).not.toHaveBeenCalled();
    const connected = await sources.connect(OWNER, "gmail", signal);
    const granted = await sources.updateConsent(OWNER, "gmail", connected.revision!, scopes, signal);
    await brain.idle();
    expect(granted.id).not.toBe(old.id);
    await expect(completeGooglePurgeWithBrain(db, command, sharedReceipt,
      (pending, lifetime) => sources.purgeDelivery(pending, lifetime), signal)).rejects.toMatchObject({ code: "unavailable" });
    expect(await db.selectFrom("brain_items").select(["source_id", "title"]).execute()).toEqual([{ source_id: old.id, title: "before upgrade" }]);
    expect(await sources.status(OWNER, "gmail")).toMatchObject({ id: null, status: "not_connected" });
  } finally {
    await brain?.close();
    await destroy();
    await rm(home, { recursive: true, force: true });
  }
});
