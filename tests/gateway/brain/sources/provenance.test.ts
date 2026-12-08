import { afterEach, describe, expect, it, vi } from "vitest";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileDelete, trashRestore } from "../../../../packages/gateway/src/trash.js";
import { sql, type Kysely } from "kysely";
import { bootstrapChatDatabase, type ChatDatabase } from "../../../../packages/gateway/src/chat/database.js";
import { createExecutionAdmissionFence } from "../../../../packages/gateway/src/execution-admission-fence.js";
import { createGooglePilotCopyLifecycle } from "../../../../packages/gateway/src/startup/google-pilot-copy-lifecycle.js";
import { createGooglePilotStorage } from "../../../../packages/gateway/src/startup/google-pilot-storage.js";
import { createGoogleProvenanceStore } from "../../../../packages/gateway/src/google-data/provenance/index.js";
import { createGoogleContextStore, googleContextOriginId } from "../../../../packages/gateway/src/google-data/runtime/contexts.js";
import { completeGooglePurgeWithBrain } from "../../../../packages/gateway/src/brain/sources/provenance.js";
import { createBrainHarness, OWNER, type BrainHarness } from "../brain-test-support.js";
import type { BrainGoogleSourcesPort } from "../../../../packages/gateway/src/brain/sources/google.js";

const connectionId = "44db5700-d7b0-49d5-9541-dd4bfaa96e50";
const consentId = "17bf5ee3-21b8-4ac2-8c89-e18b770feba6";
const origin = { connectionId: googleContextOriginId(OWNER, connectionId, consentId), profileId: "brain-local", profileRevision: 1, purpose: "brain_personal_index" };
const purgeCommand = (id: string) => ({
  commandId: "b6041f17-4661-42b8-880d-be82a29a4f6c", revision: 1, ownerId: OWNER,
  googleAccountId: connectionId, consentId: id, originId: googleContextOriginId(OWNER, connectionId, id),
});

describe("Google provenance for Brain copies", () => {
  let harness: BrainHarness;
  afterEach(async () => { await harness?.close(); });

  it.each(["original", "moved", "trash", "trashed folder", "edited", "retry", "expired"] as const)("registers copies and handles the %s note", async (location) => {
    let sourceClock: number | undefined;
    const revoke = vi.fn(async () => undefined);
    const google: BrainGoogleSourcesPort = {
      resolve: async () => ({
        connectionId, consentId, ownAddresses: ["me@example.org"], accessGranted: true, origin,
        retention: { choice: "until", deadline: new Date(Date.now() + 60_000).toISOString(), decisionId: "consent-1" },
        read: async (request) => request.method === "users.messages.list" ? { messages: ["m1", "m2", "m3"].map((id) => ({ id })) } : {
          id: request.method === "users.messages.get" ? request.params.id : "unexpected", labelIds: ["SENT"], internalDate: String(Date.now()), payload: { headers: [
            { name: "To", value: "Mia Park <mia@example.org>" },
            { name: "From", value: "me@example.org" },
            { name: "Subject", value: "Dinner with Mia" },
          ] },
        },
      }),
      grant: async () => true,
      revoke,
    };
    const complete = async () => { throw new Error("Unapproved Google snippets reached a model"); };
    harness = await createBrainHarness({ googleSources: google, watchVault: false, sourceNow: () => new Date(sourceClock ?? Date.now()), answer: {
      describe: async () => ({ available: true, label: "Unapproved test route", allowsGoogleData: true }), complete,
    } });
    await sql`CREATE SCHEMA "brain-people"`.execute(harness.db);
    await sql`CREATE TABLE "brain-people".people (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL)`.execute(harness.db);
    const source = await (await harness.request("/sources/gmail/connect", { method: "POST" })).json();
    expect((await harness.request("/sources/gmail/consent", { method: "PUT", body: JSON.stringify({
      baseRevision: source.revision, scopes: { kind: "gmail", headers: true, receiptBodies: false, frequentContactBodies: false },
    }) })).status).toBe(200);
    await harness.brain.idle();

    const [item] = await harness.db.selectFrom("brain_items").selectAll().execute();
    const store = createGoogleProvenanceStore(harness.db);
    expect(item?.google_origin).toBe(true);
    expect(await store.inspect(OWNER, "derived", `brain-item-${item!.id}`)).toMatchObject({ origins: [origin] });

    const ask = await harness.request("/ask", { method: "POST", body: JSON.stringify({ question: "Dinner with Mia" }) });
    expect(await ask.json()).toMatchObject({ status: "no_sources", scope: { droppedGoogle: 3 } });

    const entities = harness.brain.runtime!.entities!;
    const [person] = await entities.list(OWNER, { kind: "person" });
    if (location === "retry") {
      const request = async (path: string, body?: unknown) => (await harness.request(path, {
        method: "POST", ...(body ? { body: JSON.stringify(body) } : {}),
      })).json();
      const { session: initial } = await request("/onboarding/start");
      const { session: answered } = await request("/onboarding/answers", {
        sessionId: initial.id, baseRevision: initial.revision, text: "I live in Porto.",
      });
      const { session: learned } = await request("/onboarding/stage", {
        sessionId: initial.id, baseRevision: answered.revision, stage: "learned",
      });
      vi.spyOn(harness.brain.runtime!.vault, "write").mockRejectedValueOnce(new Error("Disk unavailable"));
      expect(await request("/onboarding/learned/confirm", {
        sessionId: initial.id, baseRevision: learned.revision, reviewed: [{ id: person!.id, revision: person!.revision }],
      })).toMatchObject({ notesFailed: 1, notesPending: true });
      expect(await request("/onboarding/learned/notes")).toMatchObject({ people: 1, notesFailed: 0, notesPending: false });
      const recovered = await harness.brain.runtime!.vault.read("People/Mia Park.md");
      expect(recovered.content).toContain(`<!-- matrix:derived source=${source.id} -->`);
      return;
    }
    await entities.decide(OWNER, person!.id, "confirm", person!.revision);
    expect(await store.inspect(OWNER, "derived", `brain-entity-${person!.id}`)).toMatchObject({ origins: [origin] });
    const path = "People/Mia Park.md";
    const note = await harness.brain.runtime!.vault.read(path);
    expect(note.content).toContain(`<!-- matrix:derived source=${source.id} -->`);
    await harness.brain.runtime!.vault.write({ path, baseEtag: note.etag, content: note.content + "\nI wrote this line.\n" });
    expect((await sql`SELECT name FROM "brain-people".people`.execute(harness.db)).rows).toHaveLength(1);
    expect((await sql`SELECT entity_ref FROM google_copy_registry WHERE entity_ref LIKE 'brain-%'`.execute(harness.db)).rows).toHaveLength(7);

    const preview = await (await harness.request(`/sources/${source.id}/forget-preview`)).json();
    expect(preview.counts).toEqual({ items: 4, people: 1, subscriptions: 0, dates: 0, appRows: 1, reminders: 0, accessGrant: 1 });
    const vault = harness.brain.runtime!.vault;
    if (location === "expired") {
      const database = harness.db as unknown as Kysely<ChatDatabase>;
      await bootstrapChatDatabase(database);
      await createGoogleContextStore(database).migrate();
      const storage = createGooglePilotStorage(database, { enabled: true, ownerId: OWNER })!;
      await storage.migrate();
      const cleanupDeleted = vi.spyOn(storage.provenance, "cleanupDeleted");
      const sharedSweep = await createGooglePilotCopyLifecycle({
        database, ownerId: OWNER, storage, fence: createExecutionAdmissionFence(),
        repository: { publishCommittedExternalOutbox: vi.fn() },
        registry: { lookupRun: () => null },
        pendingCount: () => 0, intervalMs: 1_000,
      });
      try {
        // The missing Chat message gives the real shared sweep a harmless receipt to settle.
        const chatRef = "cm_msg_already_removed";
        await store.record({
          ownerId: OWNER, kind: "derived", entityRef: chatRef, contentHash: "a".repeat(64),
          origins: [{ ...origin, purpose: "assistant", connectionId: "other-chat-origin" }],
          retention: { choice: "until", deadline: new Date(Date.now() + 60_000).toISOString(), decisionId: "chat-consent" },
        });
        const itemRef = `brain-item-${item!.id}`;
        const registered = await store.inspect(OWNER, "derived", itemRef);
        expect(registered).not.toBeNull();
        await store.queueCopies(OWNER, [registered!.id]);
        sourceClock = Date.now() - 2 * 60_000;
        await sql`UPDATE google_copy_registry SET retention_deadline = now() - interval '1 minute' WHERE owner_id = ${OWNER}`.execute(harness.db);

        sharedSweep.start();
        await vi.waitFor(async () => {
          expect(cleanupDeleted).toHaveBeenCalled();
          expect(await store.inspect(OWNER, "derived", chatRef)).toMatchObject({ state: "deleted" });
        }, { timeout: 5_000 });
        expect(await store.inspect(OWNER, "derived", `brain-entity-${person!.id}`)).toMatchObject({ state: "active" });
        expect((await sql`SELECT state FROM google_copy_purge_jobs WHERE copy_id = ${registered!.id}`.execute(harness.db)).rows)
          .toEqual([{ state: "pending" }]);
        expect((await vault.read(path)).content).toContain("matrix:derived");

        sourceClock = undefined;
        await vi.waitFor(async () => {
          expect(await entities.list(OWNER, { kind: "person" })).toEqual([]);
          const remaining = await vault.read(path);
          expect(remaining.content).not.toContain("matrix:derived");
          expect(remaining.content).toContain("I wrote this line.");
          expect(await store.inspect(OWNER, "derived", itemRef)).toMatchObject({ state: "deleted" });
        }, { timeout: 5_000 });
        expect(revoke).not.toHaveBeenCalled();
      } finally {
        await sharedSweep.close();
      }
      return;
    }
    if (location === "edited") {
      const current = await vault.read(path);
      await vault.write({ path, baseEtag: current.etag, content: current.content.replace(/^<!-- matrix:derived[^\n]*\n/m, "") });
      const edited = await harness.db.selectFrom("brain_items").select("google_origin").where("path", "=", path)
        .where("deleted_at", "is", null).executeTakeFirstOrThrow();
      expect(edited.google_origin).toBe(true);
      await expect(harness.brain.runtime!.sources!.purgeDelivery(purgeCommand(consentId), AbortSignal.timeout(10_000)))
        .rejects.toMatchObject({ code: "conflict" });
      expect((await vault.read(path)).content).toContain("Mia Park");
      return;
    }
    if (location === "original") {
      const otherConsent = "543499ee-1da4-4c7b-8bad-edc17dd1eac9";
      const existing = vi.fn(async () => ({ coverage: "registered-copies-only" as const, complete: true, pending: 0, unresolved: 0, requestIds: [] }));
      const unavailable = vi.fn(async () => { throw new Error("Brain migration failed"); });
      await expect(completeGooglePurgeWithBrain(harness.db, purgeCommand(otherConsent), existing, unavailable, AbortSignal.timeout(10_000)))
        .resolves.toMatchObject({ complete: true });
      await expect(completeGooglePurgeWithBrain(harness.db, purgeCommand(consentId), existing, unavailable, AbortSignal.timeout(10_000)))
        .rejects.toMatchObject({ code: "unavailable" });
      expect(existing).toHaveBeenCalledTimes(2);
      await harness.brain.runtime!.sources!.purgeDelivery(purgeCommand(otherConsent), AbortSignal.timeout(10_000));
      expect(await entities.list(OWNER, { kind: "person" })).toHaveLength(1);
      expect((await vault.read(path)).content).toContain("matrix:derived");
    }
    const livePath = location === "moved" ? "People/Mia.md" : path;
    if (location === "moved") await vault.move(path, livePath, (await vault.read(path)).etag);
    const trashed = location === "trash" ? await vault.remove(path) : null;
    const trashedFolder = location === "trashed folder"
      ? await fileDelete(harness.home, "brain/People", { withUndo: true }) : null;
    await harness.brain.runtime!.sources!.purgeDelivery(purgeCommand(consentId), AbortSignal.timeout(10_000));
    expect(await harness.db.selectFrom("brain_items").select("id").where("google_origin", "=", true).execute()).toEqual([]);
    expect(await entities.list(OWNER, { kind: "person" })).toEqual([]);
    expect((await sql`SELECT name FROM "brain-people".people`.execute(harness.db)).rows).toEqual([]);
    if (trashed) {
      expect(await readFile(join(harness.home, trashed.trashPath), "utf8")).not.toContain("matrix:derived");
      await vault.restore(trashed);
    }
    if (trashedFolder) {
      expect(trashedFolder.ok).toBe(true);
      expect(await readFile(join(harness.home, trashedFolder.trashPath!, "Mia Park.md"), "utf8")).not.toContain("matrix:derived");
      expect((await trashRestore(harness.home, trashedFolder.trashPath!, trashedFolder.entryId)).ok).toBe(true);
    }
    const remaining = await vault.read(livePath);
    expect(remaining.content).toContain("I wrote this line.");
    expect(remaining.content).not.toContain("matrix:derived");
    expect(await store.inspect(OWNER, "derived", `brain-item-${item!.id}`)).toMatchObject({ state: "deleted" });
  });
});
