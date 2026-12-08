import { randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { createGoogleProvenanceStore } from "../../../../packages/gateway/src/google-data/provenance/index.js";
import { googleContextOriginId } from "../../../../packages/gateway/src/google-data/runtime/contexts.js";
import { brainCopyHash, brainCopyRef, completeGooglePurgeWithBrain } from "../../../../packages/gateway/src/brain/sources/provenance.js";
import { createBrainHarness, OWNER, type BrainHarness } from "../brain-test-support.js";

const account = "44db5700-d7b0-49d5-9541-dd4bfaa96e50";
const consent = "17bf5ee3-21b8-4ac2-8c89-e18b770feba6";
const commandFor = (googleAccountId = account, consentId = consent) => ({
  commandId: randomUUID(), revision: 1, ownerId: OWNER, googleAccountId, consentId,
  originId: googleContextOriginId(OWNER, googleAccountId, consentId),
});
let h: BrainHarness;
afterEach(async () => { await h?.close(); });

async function seedItem(connectionId: string | null, originId: string | null, consentId: string | null = null, kind = "gmail") {
  const source = await h.db.insertInto("brain_sources").values({
    scope_kind: "personal", scope_id: OWNER, kind, connection_id: account,
    google_origin_id: originId, google_consent_id: consentId, status: "complete",
  }).returning("id").executeTakeFirstOrThrow();
  const hash = brainCopyHash("fixture");
  const item = await h.db.insertInto("brain_items").values({
    source_id: source.id, scope_id: OWNER, external_id: "fixture", kind: kind === "gmail" ? "email" : "calendar", title: "fixture",
    body: "owner's old mail", content_hash: hash, google_origin: true, occurred_at: new Date(),
  }).returning("id").executeTakeFirstOrThrow();
  const store = createGoogleProvenanceStore(h.db);
  const ref = brainCopyRef("item", item.id);
  if (connectionId) await store.record({
    ownerId: OWNER, kind: "derived", entityRef: ref, contentHash: hash,
    origins: [{ connectionId, profileId: "personal", profileRevision: 1, purpose: "brain_personal_index" }],
    retention: { choice: "until", deadline: new Date(Date.now() + 60_000).toISOString(), decisionId: "old-policy" },
  });
  return { ref, store };
}

it.each(["running", "unavailable"] as const)("keeps an account-only Brain copy unresolved when Brain is %s", async (state) => {
  h = await createBrainHarness({ installApps: false, watchVault: false });
  const { ref, store } = await seedItem(account, null);
  const existing = vi.fn(async () => ({ coverage: "registered-copies-only" as const, complete: true, pending: 0, unresolved: 0, requestIds: [] }));
  const deliver = (target: ReturnType<typeof commandFor>, signal: AbortSignal) =>
    h.brain.runtime!.sources!.purgeDelivery(target, signal);
  const signal = AbortSignal.timeout(10_000);
  const purge = (target: ReturnType<typeof commandFor>) =>
    completeGooglePurgeWithBrain(h.db, target, existing, state === "running" ? deliver : undefined, signal);
  await expect(purge(commandFor(randomUUID()))).resolves.toMatchObject({ complete: true });
  if (state === "running") await expect(deliver(commandFor(), signal)).rejects.toMatchObject({ code: "unavailable" });
  await expect(purge(commandFor())).rejects.toMatchObject({ code: "unavailable" });
  expect(existing).toHaveBeenCalledTimes(2);
  expect(await store.inspect(OWNER, "derived", ref)).toMatchObject({ state: "active" });
  expect(await h.db.selectFrom("brain_items").select("body").execute()).toEqual([{ body: "owner's old mail" }]);
});

it.each(["registered", "unregistered"] as const)("erases a proven consent while a separate %s legacy source keeps the delivery pending", async (registration) => {
  h = await createBrainHarness({ installApps: false, watchVault: false });
  const { ref: oldRef, store } = await seedItem(registration === "registered" ? account : null, null);
  const target = commandFor();
  const { ref: currentRef } = await seedItem(target.originId, target.originId, consent, "calendar");
  const existing = vi.fn(async () => ({ coverage: "registered-copies-only" as const, complete: true, pending: 0, unresolved: 0, requestIds: [] }));
  const signal = AbortSignal.timeout(10_000);
  const deliver = (command: ReturnType<typeof commandFor>, lifetime: AbortSignal) => h.brain.runtime!.sources!.purgeDelivery(command, lifetime);
  await expect(completeGooglePurgeWithBrain(h.db, target, existing, deliver, signal)).rejects.toMatchObject({ code: "unavailable" });
  expect(await store.inspect(OWNER, "derived", currentRef)).toMatchObject({ state: "deleted" });
  if (registration === "registered") expect(await store.inspect(OWNER, "derived", oldRef)).toMatchObject({ state: "active" });
  expect(await h.db.selectFrom("brain_sources").select("kind").where("connection_id", "=", account).execute()).toEqual([{ kind: "gmail" }]);
  expect(await h.db.selectFrom("brain_items").select("body").execute()).toEqual([{ body: "owner's old mail" }]);
  await expect(completeGooglePurgeWithBrain(h.db, target, existing, undefined, signal)).rejects.toMatchObject({ code: "unavailable" });
});

it("preserves an account-only item if its source was subsequently rebound to the requested consent", async () => {
  h = await createBrainHarness({ installApps: false, watchVault: false });
  const target = commandFor();
  const { ref, store } = await seedItem(account, target.originId, consent);
  await expect(h.brain.runtime!.sources!.purgeDelivery(target, AbortSignal.timeout(10_000)))
    .rejects.toMatchObject({ code: "unavailable" });
  expect(await store.inspect(OWNER, "derived", ref)).toMatchObject({ state: "active" });
  expect(await h.db.selectFrom("brain_items").select("body").execute()).toEqual([{ body: "owner's old mail" }]);
});

it("settles a shared copy when its own receipt also proves the requested consent", async () => {
  h = await createBrainHarness({ installApps: false, watchVault: false });
  const target = commandFor();
  const { ref, store } = await seedItem(account, target.originId, consent);
  const old = (await store.inspect(OWNER, "derived", ref))!;
  await store.record({
    ownerId: OWNER, kind: "derived", entityRef: ref, contentHash: old.contentHash, baseRevision: old.revision,
    origins: [{ ...old.origins[0]!, connectionId: target.originId }],
    retention: { choice: "until", deadline: old.retentionDeadline, decisionId: old.retentionDecisionId },
  });
  await h.brain.runtime!.sources!.purgeDelivery(target, AbortSignal.timeout(10_000));
  expect(await store.inspect(OWNER, "derived", ref)).toMatchObject({ state: "deleted" });
});

it.each(["origin", "consent UUID"] as const)("cleans up a source using its recorded %s", async (proof) => {
  h = await createBrainHarness({ installApps: false, watchVault: false });
  const target = commandFor();
  const { ref, store } = await seedItem(target.originId, proof === "origin" ? target.originId : null, proof === "consent UUID" ? consent : null);
  const signal = AbortSignal.timeout(10_000);
  await h.brain.runtime!.sources!.purgeDelivery(commandFor(account, randomUUID()), signal);
  expect(await store.inspect(OWNER, "derived", ref)).toMatchObject({ state: "active" });
  await h.brain.runtime!.sources!.purgeDelivery(target, signal);
  expect(await store.inspect(OWNER, "derived", ref)).toMatchObject({ state: "deleted" });
  expect(await h.db.selectFrom("brain_items").select("id").execute()).toEqual([]);
});

it("keeps a legacy cleanup pending without queuing a different purpose on the same account", async () => {
  h = await createBrainHarness({ installApps: false, watchVault: false });
  const { ref, store } = await seedItem(account, null);
  const ordinaryRef = "independent-chat-copy";
  await store.record({
    ownerId: OWNER, kind: "chat", entityRef: ordinaryRef, contentHash: brainCopyHash("chat"),
    origins: [{ connectionId: account, profileId: "chat-profile", profileRevision: 1, purpose: "chat" }],
    retention: { choice: "until", deadline: new Date(Date.now() + 60_000).toISOString(), decisionId: "chat-retention" },
  });
  await h.db.updateTable("brain_sources").set({
    status: "forgetting", forget_after: new Date(0), forget_revoke: false,
  }).where("connection_id", "=", account).execute();
  await vi.waitFor(async () => {
    const source = await h.db.selectFrom("brain_sources").select(["status", "error_code"])
      .where("connection_id", "=", account).executeTakeFirst();
    expect(source).toMatchObject({ status: "forgetting", error_code: "unavailable" });
  }, { timeout: 5000 });
  expect(await h.db.selectFrom("brain_items").select("body").execute()).toEqual([{ body: "owner's old mail" }]);
  expect(await store.inspect(OWNER, "derived", ref)).toMatchObject({ state: "active" });
  expect(await store.inspect(OWNER, "chat", ordinaryRef)).toMatchObject({ state: "active" });
});
