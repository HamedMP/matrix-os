import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BrainPrivacyFactsSchema, BrainSettingsSchema } from "@matrix-os/contracts/brain";
import { createBrainHarness, OWNER, type BrainHarness } from "./brain-test-support.js";

const json = (body: unknown) => JSON.stringify(body);

describe("Brain pause and privacy facts", () => {
  let h: BrainHarness;
  beforeEach(async () => {
    h = await createBrainHarness({ answer: { describe: async () => ({ available: true, label: "Matrix AI", allowsGoogleData: false }), complete: async () => "x [1]" } });
  });
  afterEach(async () => { await h.close(); });

  const search = async (q: string) => (await (await h.request(`/search?q=${q}`)).json()).groups[0]?.total ?? 0;
  async function until(check: () => Promise<boolean>, ms: number) {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) { if (await check()) return true; await new Promise((done) => setTimeout(done, 100)); }
    return check();
  }

  it("pauses with a revision check, stops learning from outside edits, and catches up on resume", async () => {
    await h.request("/notes", { method: "PUT", body: json({ path: "Inbox/Seed.md", content: "seed", baseEtag: null }) });
    const initial = BrainSettingsSchema.parse(await (await h.request("/settings")).json());
    expect(initial).toMatchObject({ paused: false, pausedAt: null });
    const paused = BrainSettingsSchema.parse(await (await h.request("/pause", { method: "POST", body: json({ baseRevision: initial.revision }) })).json());
    expect(paused.paused).toBe(true);
    const stale = await h.request("/resume", { method: "POST", body: json({ baseRevision: initial.revision }) });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ code: "conflict", current: { paused: true, revision: paused.revision } });

    await writeFile(join(h.home, "brain/Inbox/Outside.md"), "learned while paused: platypus");
    await new Promise((done) => setTimeout(done, 1_200));
    expect(await search("platypus")).toBe(0);

    await h.request("/resume", { method: "POST", body: json({ baseRevision: paused.revision }) });
    expect(await until(async () => (await search("platypus")) === 1, 3_000)).toBe(true);
    const pausedEvents = () => h.db.selectFrom("brain_events").select("payload").where("owner_id", "=", OWNER).where("type", "=", "brain.paused").orderBy("seq").execute();
    expect(await until(async () => (await pausedEvents()).length === 2, 2_000)).toBe(true);
    expect((await pausedEvents()).map((row) => (row.payload as { paused: boolean }).paused)).toEqual([true, false]);
  });

  it("renders privacy facts from runtime state", async () => {
    const facts = BrainPrivacyFactsSchema.parse(await (await h.request("/privacy")).json());
    expect(facts).toEqual({
      computerName: "Test Mac", vaultPath: "~/brain", indexLocation: "owner_database",
      askRoute: { label: "Matrix AI", maxSnippets: 8, snippetChars: 1200 }, googleDataToAskRoute: false,
      onboardingSendsSourceContent: false, paused: false,
    });
  });
});

describe("privacy facts without an AI route", () => {
  it("says there is no Ask route", async () => {
    const h = await createBrainHarness({ answer: null });
    try {
      expect(BrainPrivacyFactsSchema.parse(await (await h.request("/privacy")).json()).askRoute).toBeNull();
    } finally {
      await h.close();
    }
  });
});
