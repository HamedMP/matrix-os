import { randomUUID } from "node:crypto";
import { sql } from "kysely";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { noteEtag } from "../../../../packages/gateway/src/brain/vault-service.js";
import { createGoogleProvenanceStore } from "../../../../packages/gateway/src/google-data/provenance/index.js";
import { googleContextOriginId } from "../../../../packages/gateway/src/google-data/runtime/contexts.js";
import { createBrainHarness, OWNER, type BrainHarness } from "../brain-test-support.js";
import { recordLearnedNote } from "./learned-note-receipt.js";

let h: BrainHarness;
beforeEach(async () => { h = await createBrainHarness({ installApps: false, watchVault: false }); });
afterEach(async () => { await h.close(); });

it.each(["mixed Google and owner text", "missing original receipt", "mixed text after a receipt write failure"] as const)(
  "keeps %s pending while erasing independently proven Google blocks", async reason => {
    const account = randomUUID(), consent = randomUUID();
    const origin = googleContextOriginId(OWNER, account, consent);
    const source = await h.db.insertInto("brain_sources").values({
      scope_kind: "personal", scope_id: OWNER, kind: "gmail", status: "complete",
      connection_id: account, google_origin_id: origin, google_consent_id: consent,
    }).returning("id").executeTakeFirstOrThrow();
    const runtime = h.brain.runtime!;
    const path = "People/Edited.md";
    const original = `<!-- matrix:derived source=${source.id} -->\nOriginal learned text\n<!-- /matrix:derived -->\n`;
    const outside = "Outside owner line\n";
    const saved = await runtime.vault.write({ path, baseEtag: null, content: outside + original });
    let entityRef: string | undefined;
    let expected = outside + original;
    if (reason !== "missing original receipt") {
      entityRef = await recordLearnedNote(h.db, OWNER, source.id, origin, consent, path, original);
      expected = outside + original.replace("Original learned text", "Original learned text\nOwner in-block correction");
      await runtime.vault.write({ path, baseEtag: saved.etag, content: expected });
    } else {
      await h.db.insertInto("brain_source_artifacts").values({ source_id: source.id, kind: "note", ref: path }).execute();
    }

    const clean = "People/Unchanged.md";
    const cleanRef = await recordLearnedNote(h.db, OWNER, source.id, origin, consent, clean, original);
    await runtime.vault.write({ path: clean, baseEtag: null, content: outside + original });
    const command = { ownerId: OWNER, googleAccountId: account, originId: origin, consentId: consent, revision: 1, commandId: randomUUID() };
    const purge = () => runtime.sources!.purgeDelivery(command, AbortSignal.timeout(10_000));
    if (reason === "mixed text after a receipt write failure") {
      // Only this disposable owner's DB is used. Fail the acknowledgement after the file rewrite.
      await sql`CREATE FUNCTION refuse_deleted_receipt() RETURNS trigger LANGUAGE plpgsql AS
        $$ BEGIN RAISE EXCEPTION 'fixture receipt write failed'; END; $$`.execute(h.db);
      await sql`CREATE TRIGGER refuse_deleted_receipt BEFORE UPDATE ON google_copy_registry
        FOR EACH ROW WHEN (NEW.state = 'deleted') EXECUTE FUNCTION refuse_deleted_receipt()`.execute(h.db);
      await expect(purge()).rejects.toThrow();
      expect((await runtime.vault.read(clean)).content).not.toContain("Original learned text");
      await sql`DROP TRIGGER refuse_deleted_receipt ON google_copy_registry`.execute(h.db);
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      await expect(purge()).rejects.toMatchObject({ code: "unavailable" });
      expect((await runtime.vault.read(path)).content).toBe(expected);
      const cleaned = (await runtime.vault.read(clean)).content;
      expect(cleaned).toContain(outside);
      expect(cleaned).not.toContain("Original learned text");
      expect(await runtime.sources!.status(OWNER, source.id)).toMatchObject({ status: "forgetting", error: "note_unverified" });
      const readback = await h.request(`/sources/${source.id}/status`);
      expect(readback.status).toBe(200);
      expect(readback.headers.get("Brain-Forget-Reason")).toBe("note_unverified");
      expect(await readback.json()).toMatchObject({ status: "forgetting", error: "unavailable" });
      expect(await h.db.selectFrom("brain_source_artifacts").select("ref").where("source_id", "=", source.id).execute()).toEqual([{ ref: path }]);
      expect((await createGoogleProvenanceStore(h.db).inspect(OWNER, "derived", cleanRef))?.state).toBe("deleted");
      if (entityRef) expect((await createGoogleProvenanceStore(h.db).inspect(OWNER, "derived", entityRef))?.state).toBe("purging");
    }
    if (entityRef) {
      // The owner separates their correction from the original captured block.
      const current = await runtime.vault.read(path);
      await runtime.vault.write({ path, baseEtag: current.etag, content: outside + original + "Owner in-block correction\n" });
      await purge();
      const remaining = (await runtime.vault.read(path)).content;
      expect(remaining).toContain(outside);
      expect(remaining).toContain("Owner in-block correction");
      expect(remaining).not.toContain("Original learned text");
      expect((await createGoogleProvenanceStore(h.db).inspect(OWNER, "derived", entityRef))?.state).toBe("deleted");
    }
  },
);

it("keeps a scheduled Forget receipt pending when its only Google note contains an owner edit", async () => {
  const account = randomUUID(), consent = randomUUID();
  const origin = googleContextOriginId(OWNER, account, consent);
  const source = await h.db.insertInto("brain_sources").values({
    scope_kind: "personal", scope_id: OWNER, kind: "calendar", status: "complete",
    connection_id: account, google_origin_id: origin, google_consent_id: consent,
  }).returning("id").executeTakeFirstOrThrow();
  const path = "People/Calendar.md";
  const original = `<!-- matrix:derived source=${source.id} -->\nCalendar reminder\n<!-- /matrix:derived -->\n`;
  const entityRef = await recordLearnedNote(h.db, OWNER, source.id, origin, consent, path, original);
  const mixed = original.replace("Calendar reminder", "Calendar reminder\nMy correction");
  await h.brain.runtime!.vault.write({ path, content: mixed, baseEtag: null });
  await h.db.updateTable("brain_sources").set({ status: "forget_pending", forget_after: new Date(), forget_revoke: false })
    .where("id", "=", source.id).execute();
  await vi.waitFor(async () => {
    expect(await h.brain.runtime!.sources!.status(OWNER, source.id)).toMatchObject({ status: "forgetting", error: "note_unverified" });
    expect((await createGoogleProvenanceStore(h.db).inspect(OWNER, "derived", entityRef))?.state).toBe("purging");
  }, { timeout: 5000 });
  expect((await h.brain.runtime!.vault.read(path)).content).toBe(mixed);
});

it.each([
  { outcome: "removes the old search copy", replaced: false },
  { outcome: "preserves a replacement with a different hash", replaced: true },
])("$outcome while the owner's edited Google note is pending", async ({ replaced }) => {
  const account = randomUUID(), consent = randomUUID();
  const origin = googleContextOriginId(OWNER, account, consent);
  const source = await h.db.insertInto("brain_sources").values({
    scope_kind: "personal", scope_id: OWNER, kind: "gmail", status: "complete",
    connection_id: account, google_origin_id: origin, google_consent_id: consent,
  }).returning("id").executeTakeFirstOrThrow();
  const runtime = h.brain.runtime!;
  const path = "People/Edited.md";
  const block = `<!-- matrix:derived source=${source.id} -->\nOriginal orchard detail\n<!-- /matrix:derived -->\n`;
  const ref = await recordLearnedNote(h.db, OWNER, source.id, origin, consent, path, block);
  const note = await runtime.vault.write({ path, content: block, baseEtag: null });
  const search = async () => {
    const response = await h.request("/search?q=orchard");
    expect(response.status).toBe(200);
    return (await response.json()).groups;
  };
  expect(await search()).toMatchObject([{ results: [{ path }] }]);
  const item = await h.db.selectFrom("brain_items").select("id").where("scope_id", "=", OWNER)
    .where("path", "=", path).where("google_origin", "=", true).executeTakeFirstOrThrow();
  const store = createGoogleProvenanceStore(h.db);
  const itemRef = `brain-item-${item.id}`;
  expect((await store.inspect(OWNER, "derived", itemRef))?.state).toBe("active");
  await runtime.settings!.setPaused(true, (await runtime.settings!.get()).revision);
  const edited = block.replace("orchard detail", "orchard detail with my correction");
  await runtime.vault.write({ path, content: edited, baseEtag: note.etag });
  if (replaced) {
    // Simulate an index repaired independently of its historical Google receipt.
    const body = "Independent replacement";
    await h.db.updateTable("brain_items").set({ body, content_hash: noteEtag(body) })
      .where("id", "=", item.id).executeTakeFirstOrThrow();
  }
  const command = { ownerId: OWNER, googleAccountId: account, originId: origin, consentId: consent, revision: 1, commandId: randomUUID() };
  for (let delivery = 0; delivery < 2; delivery++) {
    await expect(runtime.sources!.purgeDelivery(command, AbortSignal.timeout(10_000))).rejects.toMatchObject({ code: "unavailable" });
    expect((await runtime.vault.read(path)).content).toBe(edited);
    expect((await store.inspect(OWNER, "derived", ref))?.state).toBe("purging");
    expect(await search()).toEqual([]);
    expect((await store.inspect(OWNER, "derived", itemRef))?.state).toBe(replaced ? "purging" : "deleted");
    if (replaced) {
      expect(await h.db.selectFrom("brain_items").select("body").where("id", "=", item.id).executeTakeFirst())
        .toEqual({ body: "Independent replacement" });
    }
  }
});
