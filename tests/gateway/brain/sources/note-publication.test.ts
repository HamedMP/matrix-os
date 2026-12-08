import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { writeGooglePersonNote } from "../../../../packages/gateway/src/brain/sources/derived-note.js";
import { brainCopyHash, registerBrainCopy } from "../../../../packages/gateway/src/brain/sources/provenance.js";
import { googleContextOriginId } from "../../../../packages/gateway/src/google-data/runtime/contexts.js";
import { createGoogleProvenanceStore } from "../../../../packages/gateway/src/google-data/provenance/index.js";
import { createBrainHarness, OWNER, type BrainHarness } from "../brain-test-support.js";

let h: BrainHarness;
afterEach(async () => { await h?.close(); });
const path = "People/Ari Lee.md";
const ownerText = "Owner journal entry";

async function setup() {
  const account = randomUUID();
  const consent = randomUUID();
  const originId = googleContextOriginId(OWNER, account, consent);
  const revoke = vi.fn(async () => undefined);
  h = await createBrainHarness({ installApps: false, watchVault: false,
    googleSources: { resolve: async () => null, grant: async () => false, revoke } });
  const { db } = h;
  const source = await db.insertInto("brain_sources").values({ scope_id: OWNER, scope_kind: "personal",
    kind: "gmail", status: "complete", connection_id: account, google_origin_id: originId, google_consent_id: consent,
  }).returning("id").executeTakeFirstOrThrow();
  const item = await db.insertInto("brain_items").values({ source_id: source.id, scope_id: OWNER, external_id: "mail",
    kind: "email", title: "Test mail", body: "Test mail", occurred_at: new Date(), content_hash: brainCopyHash("mail"),
    google_origin: true }).returning("id").executeTakeFirstOrThrow();
  const entityId = randomUUID();
  await registerBrainCopy(db, OWNER, "entity", entityId, brainCopyHash("Ari"), [{
    origin: { connectionId: originId, purpose: "brain_personal_index", profileId: "test-profile", profileRevision: 1 },
    retention: { choice: "until", deadline: new Date(Date.now() + 120_000).toISOString(), decisionId: "approved" },
  }]);
  const vault = h.brain.runtime!.vault;
  await vault.write({ path, baseEtag: null, content: ownerText });
  const publish = (name = "Ari Lee", relation = "colleague") => writeGooglePersonNote(db, vault, OWNER, source.id, entityId, name, relation);
  const forget = async () => {
    const sources = h.brain.runtime!.sources!;
    const current = await sources.status(OWNER, "gmail");
    await sources.beginForget(OWNER, "gmail", current.revision!);
    await db.updateTable("brain_sources").set({ forget_after: new Date(0) }).where("id", "=", source.id).execute();
    await vi.waitFor(() => expect(revoke).toHaveBeenCalledExactlyOnceWith(
      { ownerId: OWNER, connectionId: account, consentId: consent, purpose: "brain_personal_index", kind: "gmail" },
      expect.any(AbortSignal)), { timeout: 5000 });
    expect(await db.selectFrom("brain_items").select("id").where("id", "=", item.id).execute()).toEqual([]);
  };
  return { vault, publish, forget, revoke, sourceId: source.id };
}

it.each(["disk failure", "failure after preflight", "etag conflict"] as const)("finishes Forget after %s before the first publication", async (failure) => {
  const { vault, publish, forget } = await setup();
  const write = vault.write.bind(vault);
  vi.spyOn(vault, "write").mockImplementationOnce(async (input, check) => {
    if (failure !== "etag conflict") {
      if (failure === "failure after preflight") expect(await check?.()).toBe(true);
      throw new Error("storage unavailable");
    }
    await write({ ...input, content: ownerText + " edited" });
    return write(input, check);
  });
  if (failure !== "etag conflict") await expect(publish()).rejects.toThrow("storage unavailable");
  else await expect(publish()).resolves.toBeNull();
  const { id } = await h.db.selectFrom("brain_source_artifacts").select("id").executeTakeFirstOrThrow();
  await forget();
  await vi.waitFor(async () => expect(await h.brain.runtime!.sources!.status(OWNER, "gmail"))
    .toMatchObject({ status: "not_connected" }));
  expect((await vault.read(path)).content).toBe(failure === "etag conflict" ? ownerText + " edited" : ownerText);
  expect(await createGoogleProvenanceStore(h.db).inspect(OWNER, "derived", `brain-note-${id}`)).toMatchObject({ state: "deleted" });
});

it("erases a published block in Trash while leaving a reused live path alone", async () => {
  const { vault, publish, forget } = await setup();
  expect(await publish()).toBe(path);
  const trashed = await vault.remove(path);
  await vault.write({ path, baseEtag: null, content: "replacement" });
  await forget();
  await vi.waitFor(async () => expect(await h.brain.runtime!.sources!.status(OWNER, "gmail"))
    .toMatchObject({ status: "not_connected" }));
  expect((await vault.read(path)).content).toBe("replacement");
  const prior = await readFile(join(h.home, trashed.trashPath), "utf8");
  expect(prior).toContain(ownerText);
  expect(prior).not.toContain("colleague");
});

it("keeps an edited learned block pending while other source data and the exact grant are removed", async () => {
  const { vault, publish, forget, revoke, sourceId } = await setup();
  expect(await publish()).toBe(path);
  const note = await vault.read(path);
  const otherPath = await publish("Bo Lee");
  const edited = note.content.replace("- Relation: colleague", "- Relation: colleague\nMy own comment");
  await vault.write({ path, baseEtag: note.etag, content: edited });
  await forget();
  expect((await vault.read(path)).content).toBe(edited);
  expect((await vault.read(otherPath!)).content).not.toContain("colleague");
  expect(await h.brain.runtime!.sources!.status(OWNER, "gmail")).toMatchObject({ status: "forgetting" });
  expect(await h.db.selectFrom("brain_source_artifacts").select("id").execute()).toHaveLength(1);
  // The owner restores the original block and keeps their addition outside its fence.
  await vault.write({ path, baseEtag: (await vault.read(path)).etag, content: note.content + "\nMy own comment" });
  await h.db.updateTable("brain_sources").set({ forget_after: new Date(0) }).where("id", "=", sourceId).execute();
  await vi.waitFor(async () => expect(await h.brain.runtime!.sources!.status(OWNER, "gmail"))
    .toMatchObject({ status: "not_connected" }), { timeout: 5000 });
  expect((await vault.read(path)).content).toContain("My own comment");
  expect(revoke).toHaveBeenCalledOnce();
});

it("recovers a published block after its writer lost confirmation", async () => {
  const { vault, publish, forget } = await setup();
  const write = vault.write.bind(vault);
  vi.spyOn(vault, "write").mockImplementationOnce(async (input, check) => {
    await write(input, check);
    throw new Error("publication acknowledgement lost");
  });
  await expect(publish()).rejects.toThrow("acknowledgement lost");
  expect((await vault.read(path)).content).toContain("colleague");
  await forget();
  await vi.waitFor(async () => expect(await h.brain.runtime!.sources!.status(OWNER, "gmail"))
    .toMatchObject({ status: "not_connected" }));
  expect((await vault.read(path)).content).not.toContain("colleague");
});

it("keeps the original block receipt on a conflicting repeat publication", async () => {
  const { vault, publish, forget } = await setup();
  expect(await publish()).toBe(path);
  const { id } = await h.db.selectFrom("brain_source_artifacts").select("id").executeTakeFirstOrThrow();
  const receipt = () => createGoogleProvenanceStore(h.db).inspect(OWNER, "derived", `brain-note-${id}`);
  const original = await receipt();
  await expect(publish("Ari Lee", "different relation")).rejects.toMatchObject({ code: "conflict" });
  expect((await receipt())?.contentHash).toBe(original?.contentHash);
  await forget();
  expect((await vault.read(path)).content).not.toContain("colleague");
});


it("disconnects a newly connected account before its first Brain consent", async () => {
  const revoke = vi.fn(async () => undefined);
  h = await createBrainHarness({ watchVault: false, googleSources: {
    resolve: async () => ({ connectionId: "44db5700-d7b0-49d5-9541-dd4bfaa96e50", accessGranted: false,
      ownAddresses: [], read: async () => { throw new Error("No grant"); } }),
    grant: async () => false, revoke,
  } });
  const connected = await (await h.request("/sources/gmail/connect", { method: "POST" })).json();
  const preview = await (await h.request("/sources/gmail/forget-preview")).json();
  expect(preview).toMatchObject({ counts: { accessGrant: 0 }, nothingLearned: true });
  await h.brain.runtime!.sources!.beginForget(OWNER, "gmail", connected.revision);
  await h.db.updateTable("brain_sources").set({ forget_after: new Date(0) }).where("id", "=", connected.id).execute();
  await vi.waitFor(async () => expect(await h.brain.runtime!.sources!.status(OWNER, "gmail"))
    .toMatchObject({ status: "not_connected", id: null }), { timeout: 5000 });
  expect(revoke).not.toHaveBeenCalled();
});
