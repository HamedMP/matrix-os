import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createBrainFileMoves } from "../../../packages/gateway/src/brain/file-moves.js";
import { indexFromDisk } from "../../../packages/gateway/src/brain/indexer/reconcile.js";
import { VaultIndex } from "../../../packages/gateway/src/brain/indexer/vault-index.js";
import { brainCopyHash } from "../../../packages/gateway/src/brain/sources/provenance.js";
import { createGoogleProvenanceStore } from "../../../packages/gateway/src/google-data/provenance/index.js";
import { googleContextOriginId } from "../../../packages/gateway/src/google-data/runtime/contexts.js";
import { createBrainHarness, OWNER, type BrainHarness } from "./brain-test-support.js";

const source = "People/Ada.md";
const destination = "Archive/Ada.md";
const move = { from: "brain/People", to: "brain/Archive" };
const content = "Owner line\nLearned detail without the opening marker\n";
let h: BrainHarness;
let index: VaultIndex;
const path = (name: string) => join(h.home, "brain", name);
const port = () => createBrainFileMoves(h.db, OWNER, h.home);
const item = (name: string, owner = OWNER) => h.db.selectFrom("brain_items").select(["body", "google_origin"])
  .where("scope_id", "=", owner).where("path", "=", name).where("deleted_at", "is", null).executeTakeFirst();

beforeEach(async () => {
  h = await createBrainHarness({ watchVault: false });
  await h.brain.idle();
  index = new VaultIndex(h.db, OWNER);
  const learned = await h.db.insertInto("brain_sources").values({ scope_id: OWNER, scope_kind: "personal", kind: "gmail" })
    .returning("id").executeTakeFirstOrThrow();
  await h.db.insertInto("brain_source_artifacts").values({ source_id: learned.id, kind: "note", ref: source }).execute();
  await mkdir(dirname(path(source)), { recursive: true });
  await writeFile(path(source), content);
});
afterEach(async () => { await h.close(); });

it("fences both watcher endpoints while a learned folder move is pending", async () => {
  expect((await port().prepare(OWNER, [move])).kind).toBe("tracked");
  await rename(path("People"), path("Archive"));
  expect(await indexFromDisk(h.home, index, destination)).toBe("fenced");
  expect(await item(destination)).toBeUndefined();
  await rename(path("Archive"), path("People"));
  expect(await indexFromDisk(h.home, index, source)).toBe("fenced");
  await mkdir(path("Archive history"));
  await writeFile(path("Archive history/Ada.md"), "A separate note");
  expect(await indexFromDisk(h.home, index, "Archive history/Ada.md")).toBe("indexed");
});

it.each(["published", "rolled back", "already settled before upgrade"])("retires a pre-existing, untainted destination search copy when the move is %s", async outcome => {
  const account = randomUUID();
  const consent = randomUUID();
  const originId = googleContextOriginId(OWNER, account, consent);
  const artifact = await h.db.selectFrom("brain_source_artifacts").select(["id", "source_id"]).where("ref", "=", source).executeTakeFirstOrThrow();
  await h.db.updateTable("brain_sources").set({ connection_id: account, google_consent_id: consent, google_origin_id: originId, status: "complete" })
    .where("id", "=", artifact.source_id).execute();
  const block = `<!-- matrix:derived source=${artifact.source_id} -->\nLearned detail without the opening marker\n<!-- /matrix:derived -->\n`;
  await createGoogleProvenanceStore(h.db).record({ ownerId: OWNER, kind: "derived", entityRef: `brain-note-${artifact.id}`,
    contentHash: brainCopyHash(block), origins: [{ connectionId: originId, profileId: "brain-fixture", profileRevision: 1, purpose: "brain_personal_index" }],
    retention: { choice: "until", deadline: new Date(Date.now() + 600_000).toISOString(), decisionId: consent } });
  // Persist the row as an older watcher did during the publication gap.
  await index.indexNote(destination, content, randomUUID(), new Date());
  expect(await item(destination)).toEqual({ body: content, google_origin: false });
  const other = new VaultIndex(h.db, "another-owner");
  await other.indexNote(destination, "Another owner's text", randomUUID(), new Date());
  const legacy = outcome === "already settled before upgrade";
  if (!legacy) expect((await port().prepare(OWNER, [move])).kind).toBe("tracked");
  await rename(path("People"), path("Archive"));
  if (outcome === "rolled back") await rename(path("Archive"), path("People"));
  if (legacy) {
    // Older settlement remapped the artifact and dropped its intent, leaving the search row behind.
    await h.db.updateTable("brain_source_artifacts").set({ ref: destination }).where("id", "=", artifact.id).execute();
  }
  expect(await port().recover(OWNER)).toEqual({ pending: 0 });
  if (legacy) expect(await item(destination)).toEqual({ body: content, google_origin: false });
  else expect(await item(destination)).toBeUndefined();
  expect((await item(destination, "another-owner"))?.body).toBe("Another owner's text");
  const note = path(outcome === "rolled back" ? source : destination);
  expect(await readFile(note, "utf8")).toBe(content);
  const calendar = await h.db.insertInto("brain_sources").values({ scope_id: OWNER, scope_kind: "personal", kind: "calendar" })
    .returning("id").executeTakeFirstOrThrow();
  const event = await h.db.insertInto("brain_items").values({ scope_id: OWNER, source_id: calendar.id, path: destination, external_id: destination,
    kind: "calendar", title: "Independent calendar entry", body: "Other source", occurred_at: new Date(), content_hash: randomUUID(), google_origin: true })
    .returning("id").executeTakeFirstOrThrow();
  const settings = h.brain.runtime!.settings!;
  await settings.setPaused(true, (await settings.get()).revision);
  await writeFile(note, `Owner line\n${block}`);
  await h.brain.runtime!.sources!.purgeDelivery({ ownerId: OWNER, googleAccountId: account, consentId: consent, originId,
    commandId: randomUUID(), revision: 1 }, AbortSignal.timeout(10_000));
  expect(await readFile(note, "utf8")).toContain("Owner line");
  expect(await readFile(note, "utf8")).not.toContain("Learned detail");
  expect(await h.db.selectFrom("brain_items").select("id").where("source_id", "=", await index.sourceId())
    .where("path", "=", destination).execute()).toEqual([]);
  expect((await item(destination, "another-owner"))?.body).toBe("Another owner's text");
  expect(await h.db.selectFrom("brain_items").select("id").where("id", "=", event.id).executeTakeFirst()).toEqual(event);
});

it("discards a watcher sample of the old source that resumes after the whole move", async () => {
  const write = index.indexNote.bind(index);
  vi.spyOn(index, "indexNote").mockImplementationOnce(async (...args) => {
    expect((await port().prepare(OWNER, [move])).kind).toBe("tracked");
    await rename(path("People"), path("Archive"));
    expect(await port().recover(OWNER)).toEqual({ pending: 0 });
    // The old path now names an unrelated replacement.
    await mkdir(path("People"));
    await writeFile(path(source), "Replacement");
    return write(...args);
  });
  expect(await indexFromDisk(h.home, index, source)).toBe("fenced");
  expect(await item(source)).toBeUndefined();
  expect(await indexFromDisk(h.home, index, source)).toBe("indexed");
  expect((await item(source))?.body).toBe("Replacement");
});
