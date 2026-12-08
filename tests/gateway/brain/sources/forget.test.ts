import { afterEach, describe, expect, it, vi } from "vitest";
import { Hono } from "hono";
import { sql } from "kysely";
import { googleContextOriginId } from "../../../../packages/gateway/src/google-data/runtime/contexts.js";
import { startBrain } from "../../../../packages/gateway/src/startup/brain.js";
import { createBrainHarness, OWNER, type BrainHarness } from "../brain-test-support.js";
import type { BrainGoogleSourcesPort } from "../../../../packages/gateway/src/brain/sources/google.js";

describe("forget a Brain source", () => {
  let harness: BrainHarness;
  afterEach(async () => { await harness?.close(); });

  it("counts a grant with nothing learned, supports undo, and revokes after the deadline", async () => {
    const revoke = vi.fn<BrainGoogleSourcesPort["revoke"]>(async () => undefined);
    const connectionId = "44db5700-d7b0-49d5-9541-dd4bfaa96e50";
    const consentId = "17bf5ee3-21b8-4ac2-8c89-e18b770feba6";
    const google: BrainGoogleSourcesPort = {
      resolve: async () => ({
        connectionId, consentId, ownAddresses: [],
        accessGranted: true, read: async () => ({ messages: [] }),
        origin: { connectionId: googleContextOriginId(OWNER, connectionId, consentId), profileId: "test-profile", profileRevision: 1, purpose: "brain_personal_index" },
        retention: { choice: "until", deadline: new Date(Date.now() + 60_000).toISOString(), decisionId: "test-consent" },
      }),
      grant: async () => true,
      revoke,
    };
    harness = await createBrainHarness({ googleSources: google, watchVault: false });
    const connected = await (await harness.request("/sources/gmail/connect", { method: "POST" })).json();
    const update = await harness.request("/sources/gmail/consent", {
      method: "PUT", body: JSON.stringify({ baseRevision: connected.revision,
        scopes: { kind: "gmail", headers: true, receiptBodies: false, frequentContactBodies: false } }),
    });
    expect(update.status).toBe(200);
    await harness.brain.idle();
    const preview = await harness.request("/sources/gmail/forget-preview");
    expect(preview.status).toBe(200);
    const state = await preview.json();
    expect(state).toMatchObject({ counts: { items: 0, people: 0, subscriptions: 0, dates: 0, appRows: 0, reminders: 0, accessGrant: 1 }, nothingLearned: true });
    const forget = (baseRevision: number) => harness.request("/sources/gmail/forget", {
      method: "POST", body: JSON.stringify({ baseRevision }),
    });
    const pending = await (await forget(state.revision)).json();
    expect(Date.parse(pending.undoUntil) - Date.now()).toBeGreaterThan(4_000);
    const undone = await harness.request("/sources/gmail/forget/undo", {
      method: "POST", body: JSON.stringify({ baseRevision: pending.revision }),
    });
    expect(undone.status).toBe(200);
    expect(revoke).not.toHaveBeenCalled();
    const current = await (await harness.request("/sources/gmail/forget-preview")).json();
    expect((await forget(current.revision)).status).toBe(200);
    await harness.db.updateTable("brain_sources").set({ forget_after: new Date(0) }).where("scope_id", "=", OWNER).execute();
    await vi.waitFor(() => expect(revoke).toHaveBeenCalledExactlyOnceWith(
      { ownerId: OWNER, kind: "gmail", connectionId, purpose: "brain_personal_index", consentId }, expect.any(AbortSignal),
    ), { timeout: 3_000 });
    await vi.waitFor(async () => {
      expect(await (await harness.request("/sources/gmail/status")).json()).toMatchObject({ status: "not_connected" });
      const event = await harness.db.selectFrom("brain_events").select("payload").where("type", "=", "brain.source.status")
        .orderBy("seq", "desc").executeTakeFirst();
      expect(event?.payload).toMatchObject({ kind: "gmail", status: "not_connected", items: 0 });
    });
  });

  it("resumes a halfway-completed forget at boot and commits at most 1,000 items per batch", async () => {
    const revoke = vi.fn(async () => undefined);
    const google: BrainGoogleSourcesPort = {
      resolve: async () => null,
      grant: async () => false,
      revoke,
    };
    harness = await createBrainHarness({ watchVault: false });
    await harness.brain.close();
    const source = await harness.db.insertInto("brain_sources").values({
      scope_kind: "personal", scope_id: OWNER, kind: "gmail", status: "forgetting",
      connection_id: "44db5700-d7b0-49d5-9541-dd4bfaa96e50", google_consent_id: "17bf5ee3-21b8-4ac2-8c89-e18b770feba6",
      forget_after: new Date(0),
    }).returning("id").executeTakeFirstOrThrow();
    await sql`INSERT INTO brain_items (source_id, scope_id, external_id, kind, title, body, occurred_at, content_hash)
      SELECT ${source.id}, ${OWNER}, n::text, 'email', '', '', now(), '' FROM generate_series(1,1005) n`.execute(harness.db);
    await sql`CREATE TABLE forget_audit (tx bigint NOT NULL)`.execute(harness.db);
    await sql`CREATE FUNCTION audit_item_delete() RETURNS trigger AS $$
      BEGIN INSERT INTO forget_audit VALUES (txid_current()); RETURN OLD; END
      $$ LANGUAGE plpgsql`.execute(harness.db);
    await sql`CREATE TRIGGER audit_item_delete AFTER DELETE ON brain_items
      FOR EACH ROW EXECUTE FUNCTION audit_item_delete()`.execute(harness.db);
    const restarted = await startBrain({
      app: new Hono(), homePath: harness.home, db: harness.db, ownerIds: [OWNER],
      flags: harness.flags, googleSources: google, watchVault: false,
    });
    try {
      await vi.waitFor(() => expect(revoke).toHaveBeenCalledOnce(), { timeout: 5_000 });
      const batches = await sql<{ count: number }>`SELECT count(*)::int AS count FROM forget_audit GROUP BY tx ORDER BY count DESC`.execute(harness.db);
      expect(batches.rows.map(({ count }) => count)).toEqual([1000, 5]);
    } finally {
      await restarted.close();
    }
  });
});
