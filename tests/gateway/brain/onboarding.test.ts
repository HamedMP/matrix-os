import { afterEach, describe, expect, it } from "vitest";
import fc from "fast-check";
import { BrainOnboardingStateSchema } from "@matrix-os/contracts/brain";
import { extractNotedLocally, mergeNoted, nextQuestion } from "../../../packages/gateway/src/brain/onboarding/noted-extractor.js";
import type { BrainAnswerPort } from "../../../packages/gateway/src/brain/ask/service.js";
import { testAllowance, createBrainHarness, type BrainHarness } from "./brain-test-support.js";

const json = (body: unknown) => JSON.stringify(body);
const session = async (res: Response) => BrainOnboardingStateSchema.parse((await res.json()).session);
async function confirmAfterTalk(h: BrainHarness, from: { id: string; revision: number }) {
  const learned = await session(await h.request("/onboarding/stage", { method: "POST", body: json({ sessionId: from.id, baseRevision: from.revision, stage: "learned" }) }));
  return session(await h.request("/onboarding/learned/confirm", { method: "POST", body: json({ sessionId: learned.id, baseRevision: learned.revision }) }));
}

/** Walks a new session to its end the way the screens do: talk, Looks right, finish. */
async function finish(h: BrainHarness, from: { id: string; revision: number }) {
  let at = from;
  for (const stage of ["life", "learned"]) at = await session(await h.request("/onboarding/stage", { method: "POST", body: json({ sessionId: at.id, baseRevision: at.revision, stage }) }));
  at = await session(await h.request("/onboarding/learned/confirm", { method: "POST", body: json({ sessionId: at.id, baseRevision: at.revision }) }));
  return session(await h.request("/onboarding/complete", { method: "POST", body: json({ sessionId: at.id, baseRevision: at.revision }) }));
}

describe("Her onboarding sessions", () => {
  let h: BrainHarness;
  afterEach(async () => { await h.close(); });

  it("starts once, notes chips from a typed turn on this computer, and resumes at its stage", async () => {
    h = await createBrainHarness({ answer: null });
    expect((await (await h.request("/onboarding")).json()).session).toBeNull();
    const [a, b] = await Promise.all([h.request("/onboarding/start", { method: "POST" }), h.request("/onboarding/start", { method: "POST" })]);
    const first = await session(a);
    expect((await session(b)).id).toBe(first.id);
    expect(first).toMatchObject({ stage: "hello", notedBy: { kind: "local_rules", label: "On this computer" } });
    const answered = await session(await h.request("/onboarding/answers", { method: "POST", body: json({ sessionId: first.id, baseRevision: first.revision, text: "My wife Sara and I live in Lisbon. I work at Finna. I love climbing." }) }));
    expect(answered.stage).toBe("life");
    expect(answered.noted.map((chip) => [chip.kind, chip.label]).sort()).toEqual([["interest", "climbing"], ["person", "Sara"], ["place", "Lisbon"], ["work", "Finna"]]);
    expect(answered.transcript.at(-1)).toMatchObject({ role: "matrix" });
    const resumed = await session(await h.request("/onboarding"));
    expect(resumed).toMatchObject({ id: first.id, stage: "life", revision: answered.revision });
  });

  it("rejects a stale revision with the current session, and caps turn size", async () => {
    h = await createBrainHarness({ answer: null });
    const started = await session(await h.request("/onboarding/start", { method: "POST" }));
    await h.request("/onboarding/stage", { method: "POST", body: json({ sessionId: started.id, baseRevision: started.revision, stage: "life" }) });
    const stale = await h.request("/onboarding/stage", { method: "POST", body: json({ sessionId: started.id, baseRevision: started.revision, stage: "sources" }) });
    expect(stale.status).toBe(409);
    expect((await stale.json()).session.stage).toBe("life");
    expect((await h.request("/onboarding/answers", { method: "POST", body: json({ sessionId: started.id, baseRevision: started.revision + 1, text: "x".repeat(4097) }) })).status).toBe(400);
    expect((await h.request("/onboarding/stage", { method: "POST", body: json({ sessionId: started.id, baseRevision: started.revision + 1, stage: "done" }) })).status).toBe(400);
  });

  it("lets the person correct chips and completes once", async () => {
    h = await createBrainHarness({ answer: null });
    const started = await session(await h.request("/onboarding/start", { method: "POST" }));
    const corrected = await session(await h.request("/onboarding/noted", { method: "POST", body: json({ sessionId: started.id, baseRevision: started.revision, noted: [{ id: "person-1", kind: "person", label: "Sara Kim", detail: "partner" }] }) }));
    expect(corrected.noted).toEqual([{ id: "person-1", kind: "person", label: "Sara Kim", detail: "partner" }]);
    const done = await finish(h, corrected);
    expect(done.stage).toBe("done");
    expect(await session(await h.request("/onboarding"))).toEqual(done);
  });

  it("uses the model route for chips when one exists, sending only the utterance, and falls back on bad output", async () => {
    const prompts: string[] = [];
    let reply = '{"noted":[{"kind":"pet","label":"Miso","detail":"cat"}]}';
    const answer: BrainAnswerPort = { describe: async () => ({ available: true, label: "Matrix AI", allowsGoogleData: false }), complete: async (prompt) => { prompts.push(prompt); return reply; } };
    h = await createBrainHarness({ answer, ports: { "lifecycle.freeOnboardingAllowance": testAllowance } });
    const started = await session(await h.request("/onboarding/start", { method: "POST" }));
    expect(started.notedBy).toEqual({ kind: "model", label: "Matrix AI" });
    const one = await session(await h.request("/onboarding/answers", { method: "POST", body: json({ sessionId: started.id, baseRevision: started.revision, text: "We have a cat." }) }));
    expect(one.noted.map((chip) => chip.label)).toEqual(["Miso"]);
    expect(prompts[0]).toContain("<utterance>We have a cat.</utterance>");
    reply = "not json";
    const two = await session(await h.request("/onboarding/answers", { method: "POST", body: json({ sessionId: one.id, baseRevision: one.revision, text: "I live in Porto." }) }));
    expect(two.noted.map((chip) => chip.label)).toEqual(["Miso", "Porto"]);
  });

  it("answers 503 when brain_her is off", async () => {
    h = await createBrainHarness({ answer: null });
    h.flags.set(false);
    expect((await h.request("/onboarding")).status).toBe(503);
  });
});

describe("Noted extractor", () => {
  it("finds people with relations, pets, places, work and routines", () => {
    const chips = extractNotedLocally("Leo Park is my best friend. Our dog Pixel loves the park. I'm a designer at Figma. Every Sunday I call my mum Rosa.");
    const pairs = chips.map((chip) => `${chip.kind}:${chip.label}:${chip.detail ?? ""}`).sort();
    expect(pairs).toEqual(expect.arrayContaining(["person:Leo Park:best friend", "pet:Pixel:dog", "work:designer:role", "person:Rosa:mum"]));
    expect(pairs.some((pair) => pair.startsWith("routine:Every Sunday"))).toBe(true);
  });
  it("de-duplicates and caps at 50", () => {
    const many = Array.from({ length: 60 }, (_, i) => ({ id: `interest-${i}`, kind: "interest" as const, label: `thing ${i}`, detail: null }));
    expect(mergeNoted([], many)).toHaveLength(50);
    expect(mergeNoted(many.slice(0, 1), [{ ...many[0]!, id: "other", label: "THING 0" }])).toHaveLength(1);
  });
  it("never throws, stays bounded and keeps chip ids unique for any input (property)", () => {
    fc.assert(fc.property(fc.string({ maxLength: 4096 }), (text) => {
      const chips = extractNotedLocally(text);
      expect(chips.length).toBeLessThanOrEqual(50);
      expect(new Set(chips.map((chip) => chip.id)).size).toBe(chips.length);
      for (const chip of chips) expect(chip.label.length).toBeGreaterThan(0), expect(chip.label.length).toBeLessThanOrEqual(80);
    }), { numRuns: 300 });
  });
  it("asks for what is still missing", () => {
    expect(nextQuestion([])).toBe("Who are the people closest to you?");
  });
});

describe("Her onboarding suggestions (C6/C8)", () => {
  it("suggests apps from Noted chips, persists decisions with Undo, counts exactly and summarises only accepted apps", async () => {
    const placed: string[] = [];
    const { createBrainHarness: make } = await import("./brain-test-support.js");
    const h = await make({ answer: null, appPlacer: { placeNew: async (slug: string) => { placed.push(slug); return "added" as const; } } });
    try {
      const started = BrainOnboardingStateSchema.parse((await (await h.request("/onboarding/start", { method: "POST" })).json()).session);
      const answered = await session(await h.request("/onboarding/answers", { method: "POST", body: json({ sessionId: started.id, baseRevision: started.revision, text: "My daughter Mia and I live in Porto." }) }));
      await confirmAfterTalk(h, answered);
      const list = await (await h.request("/onboarding/suggestions")).json();
      const apps = list.suggestions.map((s: { app: string }) => s.app);
      expect(apps).toEqual(expect.arrayContaining(["brain-people", "birthdays", "chores", "events", "brain-subscriptions"]));
      expect((await (await h.request("/onboarding/suggestions")).json()).suggestions).toHaveLength(list.suggestions.length);
      const people = list.suggestions.find((s: { app: string }) => s.app === "brain-people");
      const chores = list.suggestions.find((s: { app: string }) => s.app === "chores");
      const accepted = await (await h.request(`/onboarding/suggestions/${people.id}/decision`, { method: "POST", body: json({ decision: "accept", baseRevision: people.revision }) })).json();
      expect(accepted).toMatchObject({ status: "accepted", undoUntil: expect.any(String) });
      expect(placed).toEqual(["brain-people"]);
      const stale = await h.request(`/onboarding/suggestions/${people.id}/decision`, { method: "POST", body: json({ decision: "not_now", baseRevision: people.revision }) });
      expect(stale.status).toBe(409);
      const declined = await (await h.request(`/onboarding/suggestions/${chores.id}/decision`, { method: "POST", body: json({ decision: "not_now", baseRevision: chores.revision }) })).json();
      const undone = await (await h.request(`/onboarding/suggestions/${chores.id}/decision`, { method: "POST", body: json({ decision: "undo", baseRevision: declined.revision }) })).json();
      expect(undone.status).toBe("pending");
      const counts = (await (await h.request("/onboarding/suggestions")).json()).counts;
      expect(counts).toEqual({ accepted: 1, declined: 0, pending: list.suggestions.length - 1 });
      const summary = await (await h.request("/onboarding/summary")).json();
      expect(summary).toEqual({ apps: [{ app: "brain-people", title: "People", path: "apps/brain-people/index.html" }], notes: 3, noted: 2, people: 1 });
    } finally {
      await h.close();
    }
  });
});

describe("Her onboarding writes person notes (O-4)", () => {
  it("creates People/<Name>.md once per Noted person on completion and never overwrites one", async () => {
    const { readFile, mkdir, writeFile } = await import("node:fs/promises");
    const { join } = await import("node:path");
    const { createBrainHarness: make } = await import("./brain-test-support.js");
    const h = await make({ answer: null });
    try {
      await h.request("/notes", { method: "PUT", body: json({ path: "Inbox/Seed.md", content: "seed", baseEtag: null }) });
      await mkdir(join(h.home, "brain/People"), { recursive: true });
      await writeFile(join(h.home, "brain/People/Sam.md"), "# Sam\nMy own words.\n");
      const started = BrainOnboardingStateSchema.parse((await (await h.request("/onboarding/start", { method: "POST" })).json()).session);
      const answered = BrainOnboardingStateSchema.parse((await (await h.request("/onboarding/answers", { method: "POST", body: json({ sessionId: started.id, baseRevision: started.revision, text: "My daughter Mia and my flatmate Sam ../../etc." }) })).json()).session);
      expect(answered.noted.filter((chip) => chip.kind === "person").map((chip) => chip.label).sort()).toEqual(["Mia", "Sam"]);
      // The real path: done talking (learned), Looks right (suggestions), then finish.
      const learned = BrainOnboardingStateSchema.parse((await (await h.request("/onboarding/stage", { method: "POST", body: json({ sessionId: answered.id, baseRevision: answered.revision, stage: "learned" }) })).json()).session);
      const confirmed = BrainOnboardingStateSchema.parse((await (await h.request("/onboarding/learned/confirm", { method: "POST", body: json({ sessionId: learned.id, baseRevision: learned.revision, reviewed: [] }) })).json()).session);
      expect((await h.request("/onboarding/complete", { method: "POST", body: json({ sessionId: confirmed.id, baseRevision: confirmed.revision }) })).status).toBe(200);
      const mia = await readFile(join(h.home, "brain/People/Mia.md"), "utf8");
      expect(mia).toContain("# Mia");
      expect(mia).toContain("- Relation: daughter");
      expect(mia).toContain("<!-- matrix:derived source=onboarding -->");
      expect(await readFile(join(h.home, "brain/People/Sam.md"), "utf8")).toBe("# Sam\nMy own words.\n");
      const summary = await (await h.request("/onboarding/summary")).json();
      expect(summary).toMatchObject({ people: 2, noted: 2 });
    } finally {
      await h.close();
    }
  });
});

describe("Accepting People seeds the People app (C6 → D2)", () => {
  it("uses the reviewed people from the accepted suggestion if another interview opens during placement", async () => {
    const { sql } = await import("kysely");
    let openNextInterview: () => Promise<void>;
    const h = await createBrainHarness({ appPlacer: {
      placeNew: async () => { await openNextInterview(); return "added"; },
    } });
    try {
      await sql`CREATE SCHEMA "brain-people"`.execute(h.db);
      await sql`CREATE TABLE "brain-people".people (name text, relation text)`.execute(h.db);
      const start = () => h.request("/onboarding/start", { method: "POST" }).then(session);
      const first = await start();
      const withMia = await session(await h.request("/onboarding/answers", { method: "POST", body: json({
        sessionId: first.id, baseRevision: first.revision, text: "My daughter Mia.",
      }) }));
      const reviewed = await confirmAfterTalk(h, withMia);
      let nextId: string | undefined;
      openNextInterview = async () => {
        await session(await h.request("/onboarding/complete", { method: "POST", body: json({
          sessionId: reviewed.id, baseRevision: reviewed.revision,
        }) }));
        nextId = (await start()).id;
      };
      const { suggestions } = await (await h.request("/onboarding/suggestions")).json();
      const people = suggestions.find((s: { app: string }) => s.app === "brain-people");
      const response = await h.request(`/onboarding/suggestions/${people.id}/decision`, {
        method: "POST", body: json({ decision: "accept", baseRevision: people.revision }),
      });
      expect(response.status).toBe(200);
      expect(nextId).toBeDefined();
      expect(nextId).not.toBe(first.id);
      expect((await sql`SELECT name, relation FROM "brain-people".people`.execute(h.db)).rows)
        .toEqual([{ name: "Mia", relation: "daughter" }]);
    } finally { await h.close(); }
  });
  it("adds each Noted person once, with relation, and skips people already there", async () => {
    const { sql } = await import("kysely");
    const { mkdir, writeFile } = await import("node:fs/promises");
    const { join } = await import("node:path");
    const { createBrainHarness: make } = await import("./brain-test-support.js");
    const h = await make({ answer: null });
    try {
      await mkdir(join(h.home, "apps/brain-people"), { recursive: true });
      await writeFile(join(h.home, "apps/brain-people/matrix.json"), JSON.stringify({ author: "system", listingTrust: "first_party" }));
      await sql.raw(`CREATE SCHEMA IF NOT EXISTS "brain-people"`).execute(h.db);
      await sql.raw(`CREATE TABLE "brain-people".people (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text, relation text, notes text, created_at timestamptz DEFAULT now(), updated_at timestamptz DEFAULT now())`).execute(h.db);
      await sql`INSERT INTO "brain-people".people (name, relation) VALUES ('Sam', 'old friend')`.execute(h.db);
      const started = BrainOnboardingStateSchema.parse((await (await h.request("/onboarding/start", { method: "POST" })).json()).session);
      const answered = await session(await h.request("/onboarding/answers", { method: "POST", body: json({ sessionId: started.id, baseRevision: started.revision, text: "My daughter Mia and my flatmate Sam." }) }));
      await confirmAfterTalk(h, answered);
      const list = await (await h.request("/onboarding/suggestions")).json();
      const people = list.suggestions.find((s: { app: string }) => s.app === "brain-people");
      const accepted = await (await h.request(`/onboarding/suggestions/${people.id}/decision`, { method: "POST", body: json({ decision: "accept", baseRevision: people.revision }) })).json();
      const undone = await (await h.request(`/onboarding/suggestions/${people.id}/decision`, { method: "POST", body: json({ decision: "undo", baseRevision: accepted.revision }) })).json();
      await h.request(`/onboarding/suggestions/${people.id}/decision`, { method: "POST", body: json({ decision: "accept", baseRevision: undone.revision }) });
      const rows = await sql<{ name: string; relation: string }>`SELECT name, relation FROM "brain-people".people ORDER BY name`.execute(h.db);
      expect(rows.rows).toEqual([{ name: "Mia", relation: "daughter" }, { name: "Sam", relation: "old friend" }]);
    } finally {
      await h.close();
    }
  });
});

describe("Greptile #4167 fixes", () => {
  it("refuses a write aimed at an earlier session even when the revision matches", async () => {
    const { createBrainHarness: make } = await import("./brain-test-support.js");
    const h = await make({ answer: null });
    try {
      const first = BrainOnboardingStateSchema.parse((await (await h.request("/onboarding/start", { method: "POST" })).json()).session);
      await finish(h, first);
      const second = BrainOnboardingStateSchema.parse((await (await h.request("/onboarding/start", { method: "POST" })).json()).session);
      expect(second.id).not.toBe(first.id);
      expect(second.revision).toBe(first.revision);
      // A move the new session would accept, aimed at the earlier one.
      const stale = await h.request("/onboarding/stage", { method: "POST", body: json({ sessionId: first.id, baseRevision: second.revision, stage: "life" }) });
      expect(stale.status).toBe(409);
      expect(BrainOnboardingStateSchema.parse((await (await h.request("/onboarding")).json()).session).stage).toBe("hello");
    } finally {
      await h.close();
    }
  });

  it("keeps every suggestion explanation within the contract for 80-character names", async () => {
    const { suggestApps } = await import("../../../packages/gateway/src/brain/onboarding/suggestions.js");
    const { BrainSuggestionSchema } = await import("@matrix-os/contracts/brain");
    const long = "A".repeat(80);
    const out = suggestApps([{ id: "person-1", kind: "person", label: long, detail: "sister" }, { id: "person-2", kind: "person", label: `${long}B`.slice(0, 80), detail: null }, { id: "person-3", kind: "person", label: "Leo", detail: null }]);
    for (const entry of out) {
      expect(() => BrainSuggestionSchema.parse({ id: "11111111-1111-4111-8111-111111111111", kind: "app", app: entry.app, title: "x", why: entry.why, status: "pending", revision: 1, undoUntil: null })).not.toThrow();
    }
  });
});

describe("C5 Looks right (O-4)", () => {
  it("writes no person note before Looks right, then writes them and moves to suggestions", async () => {
    const { lstat } = await import("node:fs/promises");
    const { join } = await import("node:path");
    const { createBrainHarness: make } = await import("./brain-test-support.js");
    const h = await make({ answer: null });
    try {
      await h.request("/notes", { method: "PUT", body: json({ path: "Inbox/Seed.md", content: "seed", baseEtag: null }) });
      const started = BrainOnboardingStateSchema.parse((await (await h.request("/onboarding/start", { method: "POST" })).json()).session);
      const answered = BrainOnboardingStateSchema.parse((await (await h.request("/onboarding/answers", { method: "POST", body: json({ sessionId: started.id, baseRevision: started.revision, text: "My son Theo is seven." }) })).json()).session);
      const learned = BrainOnboardingStateSchema.parse((await (await h.request("/onboarding/stage", { method: "POST", body: json({ sessionId: answered.id, baseRevision: answered.revision, stage: "learned" }) })).json()).session);
      await expect(lstat(join(h.home, "brain/People/Theo.md"))).rejects.toThrow();
      const confirmed = await (await h.request("/onboarding/learned/confirm", { method: "POST", body: json({ sessionId: learned.id, baseRevision: learned.revision }) })).json();
      expect(confirmed.people).toBe(1);
      expect(BrainOnboardingStateSchema.parse(confirmed.session).stage).toBe("suggestions");
      expect((await lstat(join(h.home, "brain/People/Theo.md"))).isFile()).toBe(true);
    } finally {
      await h.close();
    }
  });
});

describe("Suggestions only for installed apps (Greptile #4167)", () => {
  it("offers no app that is missing from ~/apps, and refuses to accept one removed since", async () => {
    const { rm } = await import("node:fs/promises");
    const { join } = await import("node:path");
    const { createBrainHarness: make } = await import("./brain-test-support.js");
    const h = await make({ answer: null });
    try {
      await rm(join(h.home, "apps/chores"), { recursive: true });
      const started = BrainOnboardingStateSchema.parse((await (await h.request("/onboarding/start", { method: "POST" })).json()).session);
      const answered = await session(await h.request("/onboarding/answers", { method: "POST", body: json({ sessionId: started.id, baseRevision: started.revision, text: "My daughter Mia and I live in Porto." }) }));
      await confirmAfterTalk(h, answered);
      const list = await (await h.request("/onboarding/suggestions")).json();
      const apps = list.suggestions.map((s: { app: string }) => s.app);
      expect(apps).toContain("brain-people");
      expect(apps).not.toContain("chores");
      await rm(join(h.home, "apps/brain-people"), { recursive: true });
      const people = list.suggestions.find((s: { app: string }) => s.app === "brain-people");
      const res = await h.request(`/onboarding/suggestions/${people.id}/decision`, { method: "POST", body: json({ decision: "accept", baseRevision: people.revision }) });
      expect(res.status).toBe(404);
      expect((await (await h.request("/onboarding/summary")).json()).apps).toEqual([]);
    } finally {
      await h.close();
    }
  });
});

describe("Session expiry is enforced in the write (Greptile #4167)", () => {
  it("refuses to save or complete a session past its expiry, even without a read first", async () => {
    const { createBrainHarness: make } = await import("./brain-test-support.js");
    const h = await make({ answer: null });
    try {
      const started = BrainOnboardingStateSchema.parse((await (await h.request("/onboarding/start", { method: "POST" })).json()).session);
      await h.db.updateTable("brain_onboarding_sessions").set({ expires_at: new Date(Date.now() - 60_000) }).where("id", "=", started.id).execute();
      const res = await h.request("/onboarding/complete", { method: "POST", body: json({ sessionId: started.id, baseRevision: started.revision }) });
      expect(res.status).toBe(409);
      const row = await h.db.selectFrom("brain_onboarding_sessions").select("status").where("id", "=", started.id).executeTakeFirstOrThrow();
      expect(row.status).not.toBe("completed");
    } finally {
      await h.close();
    }
  });
});
