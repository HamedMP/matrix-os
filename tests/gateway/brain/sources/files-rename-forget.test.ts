import { randomUUID } from "node:crypto";
import type { Context } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { requireRequestPrincipal } from "../../../../packages/gateway/src/request-principal.js";
import { registerFileRoutes } from "../../../../packages/gateway/src/server/file-routes.js";
import { googleContextOriginId } from "../../../../packages/gateway/src/google-data/runtime/contexts.js";
import { createGoogleProvenanceStore } from "../../../../packages/gateway/src/google-data/provenance/index.js";
import { brainCopyHash } from "../../../../packages/gateway/src/brain/sources/provenance.js";
import type { BrainGoogleSourcesPort } from "../../../../packages/gateway/src/brain/sources/google.js";
import { createBrainHarness, OWNER, type BrainHarness } from "../brain-test-support.js";

function registerBrainFiles({ app, brain, home }: BrainHarness) {
  expect(brain.fileMovesPort).not.toBeNull();
  const deps = {
    homePath: home,
    getOwnerId: (c: Context) => requireRequestPrincipal(c).userId,
    brainFileMoves: () => brain.fileMovesPort,
  };
  registerFileRoutes(app, deps);
}

describe("Files rename and Brain Forget", () => {
  let harness: BrainHarness | undefined;
  afterEach(async () => { await harness?.close(); });

  it("forgets learned text in a nested moved directory and retains the owner's text and capture", async () => {
    let now = Date.now();
    const connectionId = randomUUID();
    const consentId = randomUUID();
    const origin = { connectionId: googleContextOriginId(OWNER, connectionId, consentId), profileId: "brain-fixture", profileRevision: 1, purpose: "brain_personal_index" };
    const retention = { choice: "until" as const, deadline: new Date(now + 60_000).toISOString(), decisionId: consentId };
    const revoke = vi.fn<BrainGoogleSourcesPort["revoke"]>(async () => undefined);
    harness = await createBrainHarness({
      watchVault: false,
      sourceNow: () => new Date(now),
      googleSources: {
        resolve: async () => ({
          connectionId, consentId, ownAddresses: [], accessGranted: true, origin, retention,
          read: async () => ({ messages: [] }),
        }),
        grant: async () => true,
        revoke,
      },
    });
    const { app, brain, db, request } = harness;
    registerBrainFiles(harness);
    const connected = await request("/sources/gmail/connect", { method: "POST" });
    expect(connected.status).toBe(200);
    const source = await connected.json();
    const consent = await request("/sources/gmail/consent", {
      method: "PUT",
      body: JSON.stringify({ baseRevision: source.revision, scopes: { kind: "gmail", headers: true, receiptBodies: false, frequentContactBodies: false } }),
    });
    expect(consent.status).toBe(200);
    await brain.idle();

    const from = "People/Family";
    const to = "People/Archive";
    const original = `${from}/Relatives/Ada.md`;
    const moved = `${to}/Relatives/Ada.md`;
    const sibling = "People/Family friends/Grace.md";
    const { vault } = brain.runtime!;
    const store = createGoogleProvenanceStore(db);
    const block = `<!-- matrix:derived source=${source.id} -->\nLearned detail.\n<!-- /matrix:derived -->\n`;
    const copyRefs = [];
    for (const path of [original, sibling]) {
      const { id } = await db.insertInto("brain_source_artifacts").values({ source_id: source.id, kind: "note", ref: path })
        .returning("id").executeTakeFirstOrThrow();
      const entityRef = `brain-note-${id}`;
      await store.record({ ownerId: OWNER, kind: "derived", entityRef, contentHash: brainCopyHash(block), origins: [origin], retention });
      copyRefs.push(entityRef);
      await vault.write({ path, baseEtag: null, content: `My own text for ${path}.\n\n${block}` });
    }
    const capture = { clientCaptureId: randomUUID(), text: "My own capture", target: { kind: "note", path: original } };
    const saveCapture = () => request("/captures", { method: "POST", body: JSON.stringify(capture) });
    expect((await saveCapture()).status).toBe(200);
    expect(await brain.fileMovesPort!.hasTrackedPaths(OWNER, [`brain/${from}`])).toBe(true);
    expect(await brain.fileMovesPort!.hasTrackedPaths(OWNER, [`brain/${from} cropped`])).toBe(false);
    expect(await brain.fileMovesPort!.hasTrackedPaths(OWNER, ["notes"])).toBe(false);

    const rename = await app.request("/api/files/rename", {
      method: "POST",
      headers: { "content-type": "application/json", "x-test-principal": OWNER },
      body: JSON.stringify({ from: `brain/${from}`, to: `brain/${to}` }),
    });
    expect(rename.status).toBe(200);
    expect(await db.selectFrom("brain_source_artifacts").select("ref").where("source_id", "=", source.id).orderBy("ref").execute())
      .toEqual([{ ref: moved }, { ref: sibling }]);
    expect(await (await saveCapture()).json()).toMatchObject({ replayed: true, targetPath: moved });

    const preview = await (await request(`/sources/${source.id}/forget-preview`)).json();
    const forget = await request(`/sources/${source.id}/forget`, { method: "POST", body: JSON.stringify({ baseRevision: preview.revision }) });
    expect(forget.status).toBe(200);
    now = Date.parse((await forget.json()).undoUntil) + 1;

    await vi.waitFor(async () => {
      expect(await db.selectFrom("brain_source_artifacts").select("ref").where("source_id", "=", source.id).execute()).toEqual([]);
      expect(revoke).toHaveBeenCalledOnce();
      expect(revoke).toHaveBeenCalledWith(expect.objectContaining({ connectionId, consentId }), expect.any(AbortSignal));
      for (const ref of copyRefs) expect(await store.inspect(OWNER, "derived", ref)).toMatchObject({ state: "deleted" });
    }, { timeout: 4_000 });
    const note = await vault.read(moved);
    expect(note.content).toContain(`My own text for ${original}.`);
    expect(note.content).toContain("My own capture");
    expect(note.content).not.toContain("Learned detail.");
    const unmoved = await vault.read(sibling);
    expect(unmoved.content).toContain(`My own text for ${sibling}.`);
    expect(unmoved.content).not.toContain("Learned detail.");
    await expect(vault.read(original)).rejects.toMatchObject({ code: "not_found" });
  });

  it("keeps a learned note in place while its writer has an active lease", async () => {
    harness = await createBrainHarness({ watchVault: false });
    const { app, brain, db, request } = harness;
    registerBrainFiles(harness);
    const { vault } = brain.runtime!;
    const source = await db.insertInto("brain_sources").values({ scope_id: OWNER, scope_kind: "personal", kind: "gmail" })
      .returning("id").executeTakeFirstOrThrow();
    const from = "People/Ada.md";
    const to = "People/Ada King.md";
    await vault.write({ path: from, content: "Keep me here while Brain writes.", baseEtag: null });
    const artifact = await db.insertInto("brain_source_artifacts").values({
      source_id: source.id, kind: "note", ref: from, write_until: new Date(Date.now() + 60_000),
    }).returning("id").executeTakeFirstOrThrow();
    const rename = (destination = `brain/${to}`) => app.request("/api/files/rename", {
      method: "POST",
      headers: { "content-type": "application/json", "x-test-principal": OWNER },
      body: JSON.stringify({ from: `brain/${from}`, to: destination }),
    });

    harness.flags.set(false);
    expect((await request("/sources")).status).toBe(503);

    expect((await rename()).status).toBe(409);
    expect((await vault.read(from)).content).toBe("Keep me here while Brain writes.");
    await expect(vault.read(to)).rejects.toMatchObject({ code: "not_found" });
    await db.updateTable("brain_source_artifacts").set({ write_until: null }).where("id", "=", artifact.id).execute();
    expect((await rename("Ada.md")).status).toBe(409);
    expect((await rename()).status).toBe(200);
    expect(await db.selectFrom("brain_source_artifacts").select("ref").where("id", "=", artifact.id).executeTakeFirstOrThrow())
      .toEqual({ ref: to });
  });
});
