import { mkdir, writeFile } from "node:fs/promises";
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

  it("resumes learning from a vault created by external sync after startup", async () => {
    expect(h.brain.runtime?.vault).toBeDefined();
    expect(await h.brain.runtime!.vault.isInitialized()).toBe(false);
    const current = BrainSettingsSchema.parse(await (await h.request("/settings")).json());
    const paused = BrainSettingsSchema.parse(await (await h.request("/pause", {
      method: "POST", body: json({ baseRevision: current.revision }),
    })).json());
    await mkdir(join(h.home, "brain/Inbox"), { recursive: true });
    await writeFile(join(h.home, "brain/Inbox/External.md"), "external sync copy: hummingbird");
    expect(await search("hummingbird")).toBe(0);
    const response = await h.request("/resume", { method: "POST", body: json({ baseRevision: paused.revision }) });
    expect(response.status).toBe(200);
    expect(await until(async () => (await search("hummingbird")) === 1, 2_500)).toBe(true);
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

describe("Greptile #4166 fixes", () => {
  it("stops a reconcile between files once paused, removing nothing", async () => {
    const { reconcileVault } = await import("../../../packages/gateway/src/brain/indexer/reconcile.js");
    const { createBrainHarness: make } = await import("./brain-test-support.js");
    const { writeFile: write, mkdir } = await import("node:fs/promises");
    const { join: joinPath } = await import("node:path");
    const h = await make({ watchVault: false });
    try {
      await h.request("/notes", { method: "PUT", body: JSON.stringify({ path: "Inbox/Seed.md", content: "seed", baseEtag: null }), headers: { "content-type": "application/json" } });
      await mkdir(joinPath(h.home, "brain/Bulk"), { recursive: true });
      for (let i = 0; i < 30; i++) await write(joinPath(h.home, `brain/Bulk/n${i}.md`), `note ${i}`);
      const runtime = h.brain.runtime!;
      let checks = 0;
      const index = (runtime.index!.search as unknown as { options: { index: Parameters<typeof reconcileVault>[2] } }).options.index;
      const result = await reconcileVault(h.home, runtime.vault, index, () => ++checks > 5);
      expect(result.stopped).toBe(true);
      expect(result.indexed).toBeLessThanOrEqual(5);
      expect(result.removed).toBe(0);
    } finally {
      await h.close();
    }
  });

  it("emits pause events with the committed revision, in commit order", async () => {
    const { createBrainHarness: make } = await import("./brain-test-support.js");
    const h = await make();
    try {
      const s1 = (await (await h.request("/settings")).json()).revision;
      const p = await (await h.request("/pause", { method: "POST", body: JSON.stringify({ baseRevision: s1 }), headers: { "content-type": "application/json" } })).json();
      const r = await (await h.request("/resume", { method: "POST", body: JSON.stringify({ baseRevision: p.revision }), headers: { "content-type": "application/json" } })).json();
      const rows = async () => (await h.db.selectFrom("brain_events").select("payload").where("type", "=", "brain.paused").orderBy("seq").execute()).map((row) => row.payload);
      const deadline = Date.now() + 2_000;
      while ((await rows()).length < 2 && Date.now() < deadline) await new Promise((done) => setTimeout(done, 25));
      expect(await rows()).toEqual([{ paused: true, revision: p.revision }, { paused: false, revision: r.revision }]);
    } finally {
      await h.close();
    }
  });
});
