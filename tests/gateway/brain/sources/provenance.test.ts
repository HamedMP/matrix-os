import { afterEach, describe, expect, it } from "vitest";
import { sql } from "kysely";
import { createGoogleProvenanceStore } from "../../../../packages/gateway/src/google-data/provenance/index.js";
import { createBrainHarness, OWNER, type BrainHarness } from "../brain-test-support.js";
import type { BrainGoogleSourcesPort } from "../../../../packages/gateway/src/brain/sources/google.js";

const connectionId = "44db5700-d7b0-49d5-9541-dd4bfaa96e50";
const origin = { connectionId, profileId: "brain-local", profileRevision: 1, purpose: "brain_personal_index" };

describe("Google provenance for Brain copies", () => {
  let harness: BrainHarness;
  afterEach(async () => { await harness?.close(); });

  it("registers item, entity, app, and note copies and removes them on purge delivery", async () => {
    const google: BrainGoogleSourcesPort = {
      resolve: async () => ({
        connectionId, ownAddresses: ["me@example.org"], accessGranted: true, origin,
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
      revoke: async () => undefined,
    };
    const complete = async () => { throw new Error("Unapproved Google snippets reached a model"); };
    harness = await createBrainHarness({ googleSources: google, watchVault: false, answer: {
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
    await harness.brain.runtime!.sources!.purgeDelivery(OWNER, connectionId, AbortSignal.timeout(10_000));
    expect(await harness.db.selectFrom("brain_items").select("id").where("google_origin", "=", true).execute()).toEqual([]);
    expect(await entities.list(OWNER, { kind: "person" })).toEqual([]);
    expect((await sql`SELECT name FROM "brain-people".people`.execute(harness.db)).rows).toEqual([]);
    const remaining = await harness.brain.runtime!.vault.read(path);
    expect(remaining.content).toContain("I wrote this line.");
    expect(remaining.content).not.toContain("matrix:derived");
    expect(await store.inspect(OWNER, "derived", `brain-item-${item!.id}`)).toMatchObject({ state: "deleted" });
  });
});
